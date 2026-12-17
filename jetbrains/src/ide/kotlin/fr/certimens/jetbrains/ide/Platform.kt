// Certimens — JetBrains plugin: what the IDE lends to the engine client (src/core) — the
// password store — and the paste gate. The way out to the network is the JDK's (core/Http.kt).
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
import fr.certimens.jetbrains.core.Secrets

/**
 * The API token, in the IDE's password store — the system keychain, or the IDE's own encrypted
 * file, whichever the student chose in the IDE's settings. Never a settings file, never a log.
 * The store may ask the system for it: it is only ever read from the background thread.
 *
 * The system keychain is one for every IDE of the machine, where the account is each IDE's own:
 * the entry's name is the client's to give, one per token.
 */
class PasswordSecrets : Secrets {
    private fun attributes(name: String) = CredentialAttributes(generateServiceName("Certimens", "api-token-$name"))

    override fun get(name: String): String? = PasswordSafe.instance.getPassword(attributes(name))

    override fun set(name: String, token: String) {
        PasswordSafe.instance.set(attributes(name), Credentials("certimens", token))
    }

    override fun delete(name: String) {
        PasswordSafe.instance.set(attributes(name), null)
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
