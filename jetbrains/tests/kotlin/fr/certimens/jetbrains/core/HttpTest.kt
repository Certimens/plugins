// The way out to the network (src/core/…/Http.kt), against a real socket on this machine: what
// the JDK's client does with a server that stops talking is what no double can say.

package fr.certimens.jetbrains.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.util.concurrent.CountDownLatch

class HttpTest {
    // A server for one connection: it reads the request's head, then `answer` has the socket.
    private fun <T> serving(answer: (Socket) -> Unit, call: (String) -> T): T {
        ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { server ->
            val thread = Thread {
                try {
                    server.accept().use { socket ->
                        val reader = socket.getInputStream().bufferedReader(StandardCharsets.ISO_8859_1)
                        while (!reader.readLine().isNullOrEmpty()) continue
                        answer(socket)
                    }
                } catch (ignored: IOException) {
                    // the client left, which is what is tested
                }
            }
            thread.isDaemon = true
            thread.start()
            return call("http://127.0.0.1:" + server.localPort + "/api/auth/me")
        }
    }

    private fun Socket.say(text: String) {
        getOutputStream().write(text.toByteArray(StandardCharsets.ISO_8859_1))
        getOutputStream().flush()
    }

    @Test
    fun `an answer is read whole, with the headers the client needs`() {
        val answer = serving({
            it.say("HTTP/1.1 429 Too Many\r\nContent-Type: application/json\r\nRetry-After: 7\r\nContent-Length: 2\r\n\r\n{}")
        }) { url -> HttpTransport().send("GET", url, mapOf("X-Test" to "1"), null, 5000) }
        assertEquals(listOf(429, "application/json", "7", "{}"), listOf(answer.status, answer.contentType, answer.retryAfter, answer.body))
    }

    @Test
    fun `a server that stops in the middle of its answer does not hold the call`() {
        val done = CountDownLatch(1)
        try {
            serving({
                it.say("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 10\r\n\r\n{")
                done.await()
            }) { url ->
                val started = System.nanoTime()
                val failure = assertThrows(IOException::class.java) { HttpTransport().send("GET", url, emptyMap(), null, 1000) }
                assertTrue(System.nanoTime() - started < 8_000_000_000L, "the deadline covers the body")
                assertEquals("network.timeout", networkFailureEvent(failure))
            }
        } finally {
            done.countDown()
        }
    }

    @Test
    fun `closing the transport gives up the call in flight, and makes no other`() {
        val done = CountDownLatch(1)
        try {
            serving({ done.await() }) { url ->
                val transport = HttpTransport()
                val closer = Thread {
                    Thread.sleep(300)
                    transport.close()
                }
                closer.isDaemon = true
                closer.start()
                val started = System.nanoTime()
                assertThrows(IOException::class.java) { transport.send("GET", url, emptyMap(), null, 30_000) }
                assertTrue(System.nanoTime() - started < 10_000_000_000L, "not left to its thirty seconds")
                assertThrows(IOException::class.java) { transport.send("GET", url, emptyMap(), null, 30_000) }
            }
        } finally {
            done.countDown()
        }
    }

    @Test
    fun `an answer without end is refused`() {
        serving({
            it.say("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n")
            while (true) it.say(" ".repeat(64 * 1024))
        }) { url ->
            assertThrows(IOException::class.java) { HttpTransport().send("GET", url, emptyMap(), null, 10_000) }
        }
    }
}
