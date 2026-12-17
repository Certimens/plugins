// Certimens — JetBrains plugin: what the IDE lends to the engine client (src/core) — the way
// out to the network, the password store, and the paste gate.
//
// Everything in src/ide is the thin layer between the IntelliJ Platform and the pure-Kotlin
// core: no measurement rule lives here.

package fr.certimens.jetbrains.ide

import com.intellij.credentialStore.CredentialAttributes
import com.intellij.credentialStore.Credentials
import com.intellij.credentialStore.generateServiceName
import com.intellij.ide.passwordSafe.PasswordSafe
import com.intellij.openapi.actionSystem.DataContext
import com.intellij.openapi.editor.Caret
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.editor.actionSystem.EditorActionHandler
import fr.certimens.jetbrains.core.HttpAnswer
import fr.certimens.jetbrains.core.Secrets
import fr.certimens.jetbrains.core.Transport
import java.io.IOException
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.charset.StandardCharsets
import java.time.Duration

// The most an answer of the engine's may weigh. Its largest is a list of tokens; the address
// it comes from is the student's to change, and an answer without end must not fill the IDE's
// memory.
private const val MAX_ANSWER_BYTES = 1024 * 1024

/**
 * The JDK's own HTTP client: no dependency, and none of a browser's by-products — no cookie
 * jar, no Origin, no Referer. It goes through the proxy the IDE is configured with (the IDE
 * installs its own default ProxySelector, which a client built without one uses).
 *
 * **A redirect is never followed**: the request carries the API token, and following one would
 * hand it to whatever address the answer names.
 */
class HttpTransport : Transport {
    private val client: HttpClient = HttpClient.newBuilder()
        .version(HttpClient.Version.HTTP_1_1)
        .followRedirects(HttpClient.Redirect.NEVER)
        .connectTimeout(Duration.ofSeconds(15))
        .build()

    @Throws(IOException::class)
    override fun send(method: String, url: String, headers: Map<String, String>, body: String?, timeoutMs: Int): HttpAnswer {
        try {
            val request = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofMillis(timeoutMs.toLong()))
            for ((name, value) in headers) request.header(name, value)
            val publisher = if (body == null) HttpRequest.BodyPublishers.noBody()
            else HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8)
            request.method(method, publisher)
            val response = client.send(request.build(), HttpResponse.BodyHandlers.ofInputStream())
            val bytes = response.body().use { it.readNBytes(MAX_ANSWER_BYTES + 1) }
            if (bytes.size > MAX_ANSWER_BYTES) throw IOException("answer too large")
            return HttpAnswer(
                response.statusCode(),
                response.headers().firstValue("Content-Type").orElse(""),
                response.headers().firstValue("Retry-After").orElse(null),
                String(bytes, StandardCharsets.UTF_8),
                // Read for the clock's offset to the engine's (telemetry `clock.*`), nothing else.
                response.headers().firstValue("Date").orElse(null),
            )
        } catch (interrupted: InterruptedException) {
            Thread.currentThread().interrupt()
            throw IOException("interrupted")
        } catch (refused: IllegalArgumentException) {
            // An address or a header the client will not send, or a name that did not resolve
            // (UnresolvedAddressException is one): kept as the cause, which telemetry reads.
            throw IOException("request refused", refused)
        }
    }
}

/**
 * The API token, in the IDE's password store — the system keychain, or the IDE's own encrypted
 * file, whichever the student chose in the IDE's settings. Never a settings file, never a log.
 * The store may ask the system for it: it is only ever read from the background thread.
 */
class PasswordSecrets : Secrets {
    private fun attributes() = CredentialAttributes(generateServiceName("Certimens", "api-token"))

    override fun get(): String? = PasswordSafe.instance.getPassword(attributes())

    override fun set(token: String) {
        PasswordSafe.instance.set(attributes(), Credentials("certimens", token))
    }

    override fun delete() {
        PasswordSafe.instance.set(attributes(), null)
    }
}

/**
 * How many paste handlers are running, on the event thread. A document change that happens
 * while one is — the editor's own paste, the simple one, the X11 selection — is a paste the
 * IDE announced; the content of the clipboard is never read here, nor anywhere in this plugin.
 */
object PasteGate {
    var depth = 0
}

/**
 * Wraps the editor's paste handlers (plugin.xml registers it for `EditorPaste`,
 * `EditorPasteSimple` and `EditorPasteFromX11`, ahead of the others): it marks the time the
 * paste runs, and changes nothing of what the paste does. The platform hands the handler it
 * replaces to this constructor.
 */
class PasteHandler(private val original: EditorActionHandler) : EditorActionHandler() {
    override fun doExecute(editor: Editor, caret: Caret?, dataContext: DataContext?) {
        PasteGate.depth++
        try {
            original.execute(editor, caret, dataContext)
        } finally {
            PasteGate.depth--
        }
    }

    override fun isEnabledForCaret(editor: Editor, caret: Caret, dataContext: DataContext?): Boolean =
        original.isEnabled(editor, caret, dataContext)
}
