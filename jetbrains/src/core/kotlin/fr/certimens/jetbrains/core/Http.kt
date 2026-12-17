// Certimens — JetBrains plugin: the way out to the network, on the JDK's own HTTP client.
//
// Pure Kotlin, like the rest of this package: nothing here needs the IDE, and its deadline is
// therefore tested against a real socket (tests/kotlin/…/HttpTest.kt).

package fr.certimens.jetbrains.core

import java.io.IOException
import java.io.InputStream
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.net.http.HttpTimeoutException
import java.nio.charset.StandardCharsets
import java.time.Duration
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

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
 *
 * **`timeoutMs` covers the whole call**, the body included. The client's own timeout may stop at
 * the headers, and one thread makes every call of the plugin: a server that sent headers and
 * then nothing would hold the queue and the sign-out with it.
 */
class HttpTransport : Transport {
    private val client: HttpClient = HttpClient.newBuilder()
        .version(HttpClient.Version.HTTP_1_1)
        .followRedirects(HttpClient.Redirect.NEVER)
        .connectTimeout(Duration.ofSeconds(15))
        .build()

    @Volatile
    private var closed = false

    /**
     * The IDE is closing: the call in flight is given up and no other is made. One thread
     * makes every call and writes the queue, so a call left to its deadline would keep the
     * windows sealed behind it from reaching the disk before the process ends.
     */
    fun close() {
        closed = true
        client.shutdownNow()
    }

    @Throws(IOException::class)
    override fun send(method: String, url: String, headers: Map<String, String>, body: String?, timeoutMs: Int): HttpAnswer {
        val started = System.nanoTime()
        if (closed) throw IOException("closed")
        try {
            val request = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofMillis(timeoutMs.toLong()))
            for ((name, value) in headers) request.header(name, value)
            val publisher = if (body == null) HttpRequest.BodyPublishers.noBody()
            else HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8)
            request.method(method, publisher)
            val response = client.send(request.build(), HttpResponse.BodyHandlers.ofInputStream())
            val spentMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started)
            val bytes = readWithin(response.body(), Math.max(timeoutMs - spentMs, 1L))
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

    // The body, or a timeout. Read on a thread of its own, which the caller can stop waiting for:
    // closing the stream is what ends the connection, and does not promise to wake a reader.
    private fun readWithin(stream: InputStream, limitMs: Long): ByteArray {
        val read = FutureTask(Callable { stream.readNBytes(MAX_ANSWER_BYTES + 1) })
        Thread(read, "Certimens answer").apply { isDaemon = true }.start()
        try {
            return read.get(limitMs, TimeUnit.MILLISECONDS)
        } catch (late: TimeoutException) {
            throw HttpTimeoutException("answer not read in time")
        } catch (failed: ExecutionException) {
            throw IOException("answer not read", failed.cause)
        } finally {
            try {
                stream.close()
            } catch (ignored: IOException) {
                // the connection is gone either way
            }
        }
    }
}
