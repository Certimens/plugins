// Engine client of the JetBrains plugin (src/core/…/Engine.kt): the body that leaves, the
// queue, what a refusal does to it, and the few rules about where a token may travel.

package fr.certimens.jetbrains.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException

class EngineTest {
    // --- the body ---
    @Test
    fun `a window leaves in the body of the contract, key for key, unindented`() {
        val bench = Bench()
        bench.type("a")
        bench.type("b")
        val client = Client()
        client.engine.enqueue(bench.flush()!!)

        val creation = client.network.requests[0]
        assertEquals("POST", creation.method)
        assertEquals("https://monespace.certimens.fr/api/documents", creation.url)
        assertEquals("{\"name\":\"tp-go/src/main.go\"}", creation.body)

        val push = client.network.requests[1]
        assertEquals("https://monespace.certimens.fr/api/documents/doc-1/metrics", push.url)
        assertEquals(
            "{\"session\":\"session-00000000000001\",\"sent\":2000000,\"windows\":[{\"seq\":0,\"at\":1000100," +
                "\"mono\":0,\"ms\":1000,\"why\":\"idle\",\"active\":100,\"runs\":[[\"type\",2,100]]," +
                "\"counts\":{\"corrections\":0,\"reformulations\":0,\"revisions\":0,\"jumps\":0,\"exits\":0," +
                "\"back_keys\":0,\"back_chars\":0,\"rewrites\":0},\"text\":{\"len\":9}," +
                "\"sum\":{\"keys\":2,\"chars\":0,\"pastes\":0}}]}",
            push.body,
        )
        assertEquals(0, client.engine.pending())
        assertEquals("synced", client.engine.status().state)
    }

    @Test
    fun `every call says which agent it is, and carries the token as a bearer`() {
        val client = Client("1.2.3")
        client.engine.enqueue(sealedWindow(0))
        for (request in client.network.requests) {
            assertEquals("jetbrains/1.2.3", request.headers[AGENT_HEADER])
            assertEquals("Certimens-JetBrains/1.2.3 (test)", request.headers["User-Agent"])
            assertEquals("Bearer tok_secret", request.headers["Authorization"])
            assertEquals("application/json", request.headers["Content-Type"])
        }
        assertEquals("jetbrains", Client("").engine.agentDeclaration())
        assertEquals("jetbrains/1.0.0-rc.1", Client("1.0.0-rc.1 ()").engine.agentDeclaration(), "only the charset of a build label")
    }

    @Test
    fun `a flight block keeps its numbers as the other agents write them`() {
        val bench = Bench()
        bench.write("abcd")
        val client = Client()
        client.engine.enqueue(bench.flush()!!)
        val body = client.network.metrics()[0].body!!
        assertTrue(body.contains("\"flight\":{\"med\":100,\"mad\":0,\"bins\":[0,0,0,0,0,3]}"), body)
    }

    // --- the queue ---
    @Test
    fun `nothing is queued for an exempt account, nor without a session`() {
        val exempt = Client()
        exempt.store.set("config", mapOf("exempt" to true))
        exempt.engine.enqueue(sealedWindow(0))
        assertEquals(0, exempt.network.requests.size)
        assertEquals(0, exempt.queue.items.size)

        val signedOut = Client()
        signedOut.store.set("signedIn", false)
        signedOut.engine.enqueue(sealedWindow(0))
        assertEquals(0, signedOut.queue.items.size)
    }

    @Test
    fun `an engine that does not answer keeps the window, and the next ones are marked offline`() {
        val client = Client()
        client.network.answer = { throw IOException("no route") }
        client.engine.enqueue(sealedWindow(0))
        assertEquals(1, client.engine.pending())
        val status = client.engine.status()
        assertEquals("offline", status.state)
        assertFalse(status.reached)

        // Sealed while unreachable: queued, marked, and not sent before the loop's next turn.
        val attempts = client.network.requests.size
        client.engine.enqueue(sealedWindow(1))
        client.engine.enqueue(sealedWindow(2))
        assertEquals(attempts, client.network.requests.size)
        assertEquals(listOf(null, true, true), client.queue.items.map { it["offline"] })

        // The engine is back: the first leaves alone, the two offline ones in one request.
        client.network.answer = FakeEngine().answer
        client.network.requests.clear()
        client.engine.drain()
        val pushes = client.network.metrics()
        assertEquals(2, pushes.size)
        assertFalse(pushes[0].body!!.contains("\"offline\""))
        assertTrue(pushes[1].body!!.contains("\"seq\":1,") && pushes[1].body!!.contains("\"seq\":2,"))
        assertTrue(pushes[1].body!!.contains("\"why\":\"idle\",\"offline\":true,\"active\""), "offline sits between why and active")
        assertEquals(0, client.engine.pending())
        assertEquals(0, client.queue.items.size)
    }

    @Test
    fun `a batch never crosses a session or a file, and holds 64 windows at most`() {
        val client = Client()
        client.network.answer = { throw IOException("no route") }
        client.engine.enqueue(sealedWindow(0))
        for (seq in 1..70) client.engine.enqueue(sealedWindow(seq))
        client.engine.enqueue(sealedWindow(0, session = "session-00000000000002"))
        client.engine.enqueue(sealedWindow(1, session = "session-00000000000002", documentId = "jetbrains:abcd1234:b.py"))
        client.network.answer = FakeEngine().answer
        client.network.requests.clear()
        client.engine.drain()
        val sizes = client.network.metrics().map { Regex("\"seq\":").findAll(it.body!!).count() }
        assertEquals(listOf(1, BATCH_MAX_WINDOWS, 6, 1, 1), sizes)
    }

    @Test
    fun `a 400 or a 409 gives the window up, anything else keeps the queue`() {
        for (status in listOf(400, 409)) {
            val client = Client()
            client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-9"))
            client.network.answer = { FakeEngine.json(status, "{\"code\":\"window_refused\",\"error\":\"refused\"}") }
            client.engine.enqueue(sealedWindow(0))
            assertEquals(0, client.engine.pending(), "HTTP $status")
            assertEquals("synced", client.engine.status().state)
        }
        for (status in listOf(500, 503, 429, 403)) {
            val client = Client()
            client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-9"))
            client.network.answer = { FakeEngine.json(status, "{\"error\":\"later\"}") }
            client.engine.enqueue(sealedWindow(0))
            assertEquals(1, client.engine.pending(), "HTTP $status")
            assertTrue(client.engine.status().reached)
        }
    }

    @Test
    fun `a 401 stops the sending until the student signs in again`() {
        val client = Client()
        client.network.answer = { FakeEngine.json(401, "{\"error\":\"unauthorized\"}") }
        client.engine.enqueue(sealedWindow(0))
        assertEquals("auth_error", client.engine.status().state)
        val attempts = client.network.requests.size
        client.engine.enqueue(sealedWindow(1))
        assertEquals(attempts, client.network.requests.size)
        assertEquals(2, client.engine.pending())
    }

    @Test
    fun `a refused creation gives no window up`() {
        val client = Client()
        client.network.answer = { FakeEngine.json(400, "{\"code\":\"quota\",\"error\":\"no more documents\"}") }
        client.engine.enqueue(sealedWindow(0))
        assertEquals(1, client.engine.pending())
    }

    @Test
    fun `a name the account already holds is replaced by a free one, once`() {
        val client = Client()
        client.now = 1_765_000_000_000L
        client.network.answer = { request ->
            if (request.url.endsWith("/api/documents") && !request.body!!.contains("(")) {
                FakeEngine.json(409, "{\"code\":\"document_name_taken\",\"error\":\"taken\"}")
            } else if (request.url.endsWith("/api/documents")) {
                FakeEngine.json(201, "{\"id\":\"doc-7\"}")
            } else {
                FakeEngine.created201()
            }
        }
        client.engine.enqueue(sealedWindow(0))
        val second = client.network.requests[1].body!!
        assertTrue(Regex("^\\{\"name\":\"tp/a\\.py \\(\\d{4}-\\d\\d-\\d\\d \\d\\d\\.\\d\\d\\.\\d\\d\\)\"}$").matches(second), second)
        assertEquals("doc-7", client.engine.engineIdOf("jetbrains:abcd1234:a.py"))
        assertEquals(0, client.engine.pending())
        assertEquals(DOCUMENT_NAME_MAX, freeName("n".repeat(400), 0).length)
    }

    @Test
    fun `a document the engine no longer has is created again, once`() {
        val client = Client()
        client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "gone"))
        client.network.answer = { request ->
            if (request.url.contains("/gone/")) FakeEngine.json(404, "{\"error\":\"not found\"}")
            else if (request.url.endsWith("/api/documents")) FakeEngine.json(201, "{\"id\":\"doc-2\"}")
            else FakeEngine.created201()
        }
        client.engine.enqueue(sealedWindow(0))
        assertEquals("doc-2", client.engine.engineIdOf("jetbrains:abcd1234:a.py"))
        assertEquals(0, client.engine.pending())
    }

    @Test
    fun `a Retry-After is obeyed, within its clamp, until the student asks to send now`() {
        val client = Client()
        client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-9"))
        client.network.answer = { FakeEngine.json(429, "{\"error\":\"slow down\"}", "120") }
        client.engine.enqueue(sealedWindow(0))
        assertEquals(client.now + 120_000, client.engine.retryAt())
        val attempts = client.network.requests.size
        client.engine.drain()
        assertEquals(attempts, client.network.requests.size)
        client.engine.drain(force = true)
        assertEquals(attempts + 1, client.network.requests.size)

        assertEquals(1000L, retryAfterMs("0", 0))
        assertEquals(15 * 60 * 1000L, retryAfterMs("86400", 0))
        assertEquals(30_000L, retryAfterMs("Thu, 01 Jan 1970 00:00:30 GMT", 0))
        assertNull(retryAfterMs("1.5", 0))
        assertNull(retryAfterMs("soon", 0))
        assertNull(retryAfterMs(null, 0))
    }

    @Test
    fun `an entry that is not a window is dropped, never sent`() {
        val client = Client()
        client.queue.items.add(mapOf("documentId" to "x", "session" to "short", "window" to mapOf("seq" to 0)))
        client.engine.drain()
        assertEquals(0, client.network.requests.size)
        assertEquals(0, client.queue.items.size)
    }

    @Test
    fun `signing out revokes the token and leaves nothing of the account behind`() {
        val client = Client()
        client.store.set("config", mapOf("engineUrl" to "https://moteur.example", "email" to "a@b.fr", "tokenId" to "tok-1", "language" to "en"))
        client.store.set("engineIds", mapOf("a" to "b"))
        client.queue.items.add(mapOf("documentId" to "x"))
        client.network.answer = { HttpAnswer(204, "", null, "") }
        assertTrue(client.engine.logout())
        assertEquals("DELETE", client.network.requests[0].method)
        assertEquals("https://moteur.example/api/auth/tokens/tok-1", client.network.requests[0].url)
        assertNull(client.secrets.token)
        assertFalse(client.engine.signedIn())
        assertNull(client.store.get("engineIds"))
        assertEquals(0, client.queue.items.size)
        val kept = client.engine.config()
        assertEquals(listOf("https://moteur.example", "", "", "en"), listOf(kept.engineUrl, kept.email, kept.tokenId, kept.language))
    }

    @Test
    fun `a token the engine could not be asked to revoke is said to be still alive`() {
        val client = Client()
        client.store.set("config", mapOf("tokenId" to "tok-1"))
        client.network.answer = { throw IOException("no route") }
        assertFalse(client.engine.logout())
        assertNull(client.secrets.token, "the local wipe happens either way")
    }

    // --- pairing ---
    @Test
    fun `pairing shows a code, polls, and keeps the token it is given`() {
        val client = Client()
        client.secrets.token = null
        client.store.set("signedIn", false)
        var polls = 0
        client.network.answer = { request ->
            when {
                request.url.endsWith("/api/auth/device") -> FakeEngine.json(
                    200,
                    "{\"device_code\":\"long\",\"user_code\":\"ABCD-1234\",\"verification_uri\":\"javascript:alert(1)\"," +
                        "\"expires_in\":999999,\"interval\":0}",
                )
                request.url.endsWith("/api/auth/device/token") ->
                    if (++polls == 1) FakeEngine.json(400, "{\"code\":\"device_authorization_pending\",\"error\":\"wait\"}")
                    else if (polls == 2) FakeEngine.json(400, "{\"code\":\"device_slow_down\",\"error\":\"wait\"}")
                    else FakeEngine.json(200, "{\"token\":\"tok_new\"}")
                request.url.endsWith("/api/auth/me") ->
                    FakeEngine.json(200, "{\"email\":\"e@x.fr\",\"display_name\":\"E\",\"language\":\"en\",\"measurement_exempt\":false}")
                request.url.endsWith("/api/auth/tokens") ->
                    FakeEngine.json(200, "[{\"id\":\"tok-9\",\"expires_at\":\"2027-01-01T00:00:00Z\"}]")
                else -> FakeEngine.created201()
            }
        }
        val pairing = client.engine.startPairing("")
        assertEquals("ABCD-1234", pairing.userCode)
        assertEquals("https://monespace.certimens.fr/device", pairing.verificationUri, "an address no browser should follow is not kept")
        assertEquals(client.now + 1800 * 1000, pairing.expiresAt, "clamped")
        assertEquals(5000L, pairing.intervalMs)
        assertNull(client.engine.pollPairing(pairing))
        assertNull(client.engine.pollPairing(pairing))
        assertEquals(5000L + SLOW_DOWN_MS, pairing.intervalMs)
        val token = client.engine.pollPairing(pairing)!!
        val account = client.engine.adoptToken(pairing.engineUrl, token)
        assertEquals("tok_new", client.secrets.token)
        assertTrue(client.engine.signedIn())
        assertEquals(listOf("e@x.fr", "tok-9", "en"), listOf(account.email, account.tokenId, account.language))
        assertEquals("en", Messages.currentLanguage())
        Messages.setLanguage("fr", "fr")
        // The pending answers of a pairing are not refusals: nothing was counted for them.
        assertNull(client.store.get("telemetry"))
    }

    // --- where the token may travel ---
    @Test
    fun `http is accepted only where the request cannot leave the building`() {
        for (url in listOf(
            "https://monespace.certimens.fr", "https://moteur.univ.example:8443/", "http://localhost:8080",
            "http://moteur", "http://127.0.0.1:3000", "http://[::1]:3000", "http://certimens.local",
            "http://10.1.2.3", "http://172.16.0.9", "http://192.168.1.20:8080", "http://[fd12:3456::1]",
        )) assertTrue(engineUrlAllowed(url), url)
        for (url in listOf(
            "http://monespace.certimens.fr", "http://example.com", "http://172.32.0.1", "http://8.8.8.8",
            "http://12345", "ftp://localhost", "javascript:alert(1)", "", "localhost",
        )) assertFalse(engineUrlAllowed(url), url)
    }

    @Test
    fun `a refused address sends nothing anywhere`() {
        val client = Client()
        client.store.set("config", mapOf("engineUrl" to "http://example.com"))
        client.engine.enqueue(sealedWindow(0))
        assertEquals(0, client.network.requests.size)
        assertEquals(1, client.engine.pending())
    }

    // --- what the agent says of itself ---
    @Test
    fun `counters are a closed vocabulary, sent at most every fifteen minutes, and cleared once received`() {
        val client = Client()
        client.engine.count("started")
        client.engine.count("started")
        client.engine.count("a word of its own")
        client.engine.countRuntime(IllegalStateException("le texte de l'étudiant"))
        client.network.answer = { HttpAnswer(204, "", null, "") }
        client.now = TELEMETRY_FLUSH_MS + 1L
        client.engine.reportTelemetry()
        val report = client.network.requests.single()
        assertEquals("https://monespace.certimens.fr/api/plugins/telemetry", report.url)
        assertTrue(report.body!!.startsWith("{\"events\":{\"started\":2,\"error.runtime\":1},\"faults\":[{\"type\":\"IllegalStateException\",\"frames\":["), report.body)
        assertFalse(report.body!!.contains("étudiant"), "never the message")
        assertTrue(Regex("\"(?:[A-Za-z_$<>.]+@)?[A-Za-z]+\\.kt:\\d+\"").containsMatchIn(report.body!!), report.body)
        assertEquals(emptyMap<String, Any?>(), client.store.get("telemetry"))

        client.engine.count("started")
        client.engine.reportTelemetry()
        assertEquals(1, client.network.requests.size, "too soon for another report")
    }

    @Test
    fun `the first start of a build is an installation, or an update`() {
        val fresh = Client()
        fresh.store.set("signedIn", false)
        assertEquals("", fresh.engine.noteStart())
        assertEquals(mapOf<String, Any?>("installed" to 1L, "started" to 1L), fresh.store.get("telemetry"))
        assertEquals("", fresh.engine.noteStart())

        val older = Client("2.0.0")
        older.store.set("telemetryVersion", "1.9.0")
        assertEquals("1.9.0", older.engine.noteStart())
        assertEquals(1L, (older.store.get("telemetry") as Map<*, *>)["updated"])
    }

    // --- reporting a problem ---
    @Test
    fun `the report link carries states and counters, in the fragment, and nothing else`() {
        val client = Client()
        client.store.set("config", mapOf("email" to "etudiante@univ.example", "tokenId" to "tok-1"))
        client.engine.count("started")
        val url = client.engine.reportUrl("IntelliJ IDEA 2024.2", "Linux 6.1", paused = true)
        assertTrue(url.startsWith("https://monespace.certimens.fr/#report?kind=problem&details="), url)
        val block = java.net.URLDecoder.decode(url.substringAfter("details="), "UTF-8")
        assertEquals(REPORT_KEYS, block.lines().map { it.substringBefore(": ") })
        assertTrue(block.contains("agent: jetbrains/1.2.3\nhost: IntelliJ IDEA 2024.2\nos: Linux 6.1\nlanguage: fr\n"), block)
        assertTrue(block.contains("signed_in: yes\npaused: yes\nstatus: idle\nqueued: 0\ncounters: started=1\nat: 1970-01-01T00:33:20Z"), block)
        assertFalse(url.contains("etudiante") || url.contains("tok"), "neither the account nor the token")
        assertEquals("agent: unknown", reportBlock(emptyMap()).lines()[0])
        assertEquals("a b", reportBlock(mapOf("agent" to "a\n\tb")).lines()[0].substringAfter(": "))
    }

    // --- the token's expiry ---
    @Test
    fun `a token is announced as expiring fourteen days ahead, never once dead`() {
        val day = 24 * 60 * 60 * 1000L
        val client = Client()
        client.now = 1_765_000_000_000L
        fun expiresIn(days: Long): Int? {
            val at = java.time.Instant.ofEpochMilli(client.now + days * day).toString()
            client.store.set("config", mapOf("tokenId" to "t", "tokenExpiresAt" to at))
            return client.engine.tokenExpiryDays()
        }
        assertEquals(3, expiresIn(3))
        assertEquals(TOKEN_EXPIRY_WARN_DAYS, expiresIn(14))
        assertNull(expiresIn(15))
        assertNull(expiresIn(-1))
        client.store.set("config", mapOf("tokenId" to "t", "tokenExpiresAt" to ""))
        assertNull(client.engine.tokenExpiryDays())
    }
}
