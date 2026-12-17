// Engine client of the JetBrains plugin (src/core/…/Engine.kt): the body that leaves, the
// queue, what a refusal does to it, and the few rules about where a token may travel.

package fr.certimens.jetbrains.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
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
    fun `a 400, a 409 or a 413 gives the window up, anything else keeps the queue`() {
        for (status in listOf(400, 409, 413)) {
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
    fun `a 400 or a 409 the engine did not write keeps the window, a 413 page still gives it up`() {
        for (status in listOf(400, 409)) {
            val client = Client()
            client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-9"))
            client.network.answer = { HttpAnswer(status, "text/html", null, "<html>proxy</html>") }
            client.engine.enqueue(sealedWindow(0))
            assertEquals(1, client.engine.pending(), "HTTP $status")
            assertEquals("offline", client.engine.status().state)
            assertEquals(mapOf<String, Any?>("error.not_json" to 1L), client.store.get("telemetry"), "HTTP $status")
        }
        val client = Client()
        client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-9"))
        client.network.answer = { HttpAnswer(413, "text/html", null, "<html>too large</html>") }
        client.engine.enqueue(sealedWindow(0))
        assertEquals(0, client.engine.pending())
        assertEquals(1L, (client.store.get("telemetry") as Map<*, *>)["window.rejected.too_large"])
    }

    @Test
    fun `a 2xx page is no answer, even where the body is not read`() {
        val client = Client()
        client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-9"))
        client.network.answer = { HttpAnswer(201, "text/html", null, "<html>Wi-Fi</html>") }
        client.engine.enqueue(sealedWindow(0))
        assertEquals(1, client.engine.pending())
        assertEquals(false, client.engine.status().reached)
        assertEquals(mapOf<String, Any?>("error.not_json" to 1L), client.store.get("telemetry"))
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
    fun `a 401 the engine did not write leaves the session alone`() {
        val client = Client()
        client.network.answer = { HttpAnswer(401, "text/html", null, "<html>proxy</html>") }
        client.engine.enqueue(sealedWindow(0))
        assertEquals("offline", client.engine.status().state)
        assertTrue(client.engine.status().reached)
        assertEquals(1, client.engine.pending())
    }

    @Test
    fun `a window measured under one account is not queued for the next`() {
        val client = Client()
        client.store.set("config", mapOf("userId" to "", "email" to "a@x.fr", "tokenId" to "tok-old"))
        client.network.answer = pairingEngine("b@x.fr")
        val account = client.engine.accountEpoch
        assertEquals("b@x.fr", client.engine.completePairing(handed(client))!!.email)
        client.engine.enqueue(sealedWindow(0), send = false, account = account)
        assertEquals(0, client.engine.pending())
        client.engine.enqueue(sealedWindow(0), send = false)
        assertEquals(1, client.engine.pending())
        val paired = client.engine.accountEpoch
        client.engine.logout()
        assertTrue(client.engine.accountEpoch != paired)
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
        client.store.set("paused", true)
        client.network.answer = { HttpAnswer(204, "", null, "") }
        assertTrue(client.engine.logout())
        val revocation = client.network.requests.single()
        assertEquals(listOf("POST", "https://moteur.example/api/auth/logout", null), listOf(revocation.method, revocation.url, revocation.body))
        assertEquals("Bearer tok_secret", revocation.headers["Authorization"])
        assertNull(client.secrets.token)
        assertFalse(client.engine.signedIn())
        assertNull(client.store.get("engineIds"))
        assertFalse(client.engine.paused(), "a suspension is one student's choice, not the next one's")
        assertNull(client.store.get("credential"))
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

    @Test
    fun `only the engine's 204 says the token is revoked`() {
        for ((name, answer, expected) in listOf(
            Triple("revoked", HttpAnswer(204, "", null, ""), true),
            Triple("a proxy's page", HttpAnswer(200, "text/html", null, "<html>proxy</html>"), false),
            Triple("a proxy's empty answer", HttpAnswer(200, "", null, ""), false),
            Triple("no bearer seen", FakeEngine.json(401, "{\"code\":\"unauthenticated\",\"error\":\"no\"}"), false),
            Triple("another refusal", FakeEngine.json(403, "{\"code\":\"forbidden\",\"error\":\"no\"}"), false),
            Triple("too many requests", FakeEngine.json(429, "{\"error\":\"later\"}"), false),
            Triple("an engine in trouble", FakeEngine.json(503, "{\"error\":\"later\"}"), false),
        )) {
            val client = Client()
            client.store.set("config", mapOf("tokenId" to "tok-1"))
            client.network.answer = { answer }
            assertEquals(expected, client.engine.logout(), name)
            assertEquals(1, client.network.requests.size, name)
            assertFalse(client.engine.signedIn(), name)
        }
    }

    @Test
    fun `an older engine is asked by the token's id, then whether it still takes the token`() {
        val page = "<html>proxy</html>"
        val refused = FakeEngine.json(401, "{\"error\":\"unauthorized\"}")
        val alive = FakeEngine.json(200, "{\"email\":\"a@b.fr\"}")
        val unknown = FakeEngine.json(404, "{\"code\":\"token_not_found\",\"error\":\"not found\"}")
        val gone = HttpAnswer(204, "", null, "")
        for ((name, revocation, me, expected) in listOf(
            Case("revoked, and refused since", gone, refused, true),
            Case("already dead", refused, refused, true),
            Case("no such token, and refused since", unknown, refused, true),
            Case("another agent's id, this token still taken", gone, alive, false),
            Case("no such token, this one still taken", unknown, alive, false),
            Case("a proxy's 401", HttpAnswer(401, "text/html", null, page), refused, false),
            Case("a proxy's 404", HttpAnswer(404, "text/html", null, page), refused, false),
            Case("a proxy's page for a success", HttpAnswer(200, "text/html", null, page), refused, false),
            Case("a proxy's 401 to the question", gone, HttpAnswer(401, "text/html", null, page), false),
            Case("an engine in trouble", FakeEngine.json(503, "{\"error\":\"later\"}"), refused, false),
        )) {
            val client = Client()
            client.store.set("config", mapOf("tokenId" to "tok-1"))
            client.network.answer = { request ->
                when {
                    request.url.endsWith("/api/auth/logout") -> FakeEngine.json(403, "{\"code\":\"agent_scope_forbidden\",\"error\":\"no\"}")
                    request.method == "DELETE" -> revocation
                    else -> me
                }
            }
            assertEquals(expected, client.engine.logout(), name)
            assertFalse(client.engine.signedIn(), name)
        }
    }

    @Test
    fun `a token gone from the password store is not said to be revoked`() {
        val client = Client()
        client.store.set("config", mapOf("tokenId" to "tok-1"))
        client.secrets.token = null
        assertFalse(client.engine.logout())
        assertEquals(0, client.network.requests.size)
    }

    // --- one account after another ---
    @Test
    fun `another account inherits neither the suspension, nor the queue, nor the documents`() {
        for ((before, after, cleared) in listOf(
            Triple("a@x.fr", "b@x.fr", true),
            Triple("a@x.fr", "a@x.fr", false),
            Triple("", "b@x.fr", true),
            Triple("", "", true),
        )) {
            val client = Client()
            client.store.set("config", mapOf("email" to before, "tokenId" to "tok-old"))
            client.store.set("engineIds", mapOf("a" to "b"))
            client.store.set("paused", true)
            client.queue.items.add(mapOf("documentId" to "x"))
            client.network.answer = pairingEngine(after)
            assertEquals(after, client.engine.completePairing(handed(client))!!.email)
            assertEquals(!cleared, client.engine.paused(), "$before, then $after")
            assertEquals(if (cleared) 0 else 1, client.queue.items.size, "$before, then $after")
            assertEquals(cleared, client.store.get("engineIds") == null, "$before, then $after")
            assertEquals("tok_new", client.secrets.token, "one entry, the new one")
        }
    }

    @Test
    fun `an account is its id, and its e-mail only where an id is missing`() {
        val same = Triple("u-1", "a@x.fr", "https://monespace.certimens.fr")
        for ((name, before, kept) in listOf(
            Triple("same id, new e-mail", same.copy(second = "old@x.fr"), true),
            Triple("same id, no e-mail", same.copy(second = ""), true),
            Triple("another id, same e-mail", same.copy(first = "u-2"), false),
            Triple("a session from before the ids", same.copy(first = ""), true),
            Triple("neither id nor e-mail", same.copy(first = "", second = ""), false),
            Triple("same id, another engine", same.copy(third = "https://moteur.example"), false),
        )) {
            val client = Client()
            client.store.set("config", mapOf("userId" to before.first, "email" to before.second, "engineUrl" to before.third, "tokenId" to "tok-old"))
            client.store.set("paused", true)
            val answers = pairingEngine("a@x.fr")
            client.network.answer = { request ->
                if (request.url.endsWith("/api/auth/device/token")) FakeEngine.json(200, "{\"token\":\"tok_new\",\"token_id\":\"tok-given\",\"user_id\":\"u-1\"}")
                else answers(request)
            }
            val account = client.engine.completePairing(handed(client))!!
            assertEquals(listOf("u-1", "tok-given"), listOf(account.userId, account.tokenId), "the ids given with the token, not the newest of the list")
            assertEquals("u-1", client.engine.config().userId)
            assertEquals(kept, client.engine.paused(), name)
            val revocation = client.network.requests.single { it.url.endsWith("/api/auth/logout") }
            assertEquals(before.third + "/api/auth/logout", revocation.url, "the replaced token, at its own engine")
            assertEquals("Bearer tok_secret", revocation.headers["Authorization"])
        }
    }

    @Test
    fun `two IDEs that share a password store never read each other's token`() {
        val first = Client()
        val second = Client()
        val shared = first.secrets
        val other = Engine(EngineHost(second.store, second.queue, shared, second.network, "ua", "1.2.3", "fr") { second.now })
        second.store.set("signedIn", false)
        second.store.set("credential", null)
        second.network.answer = pairingEngine("b@x.fr")
        assertTrue(other.completePairing(handed(second, other)) != null)
        first.engine.enqueue(sealedWindow(0))
        assertEquals("Bearer tok_secret", first.network.requests[0].headers["Authorization"])
        assertEquals(setOf("tok_secret", "tok_new"), shared.entries.values.toSet())
    }

    @Test
    fun `a pairing cancelled while the engine answers signs nobody in, and its token is revoked`() {
        val client = Client()
        client.secrets.token = null
        client.store.set("signedIn", false)
        val answers = pairingEngine("b@x.fr")
        client.network.answer = answers
        val pairing = handed(client)
        client.network.answer = { request ->
            if (request.url.endsWith("/api/auth/me")) pairing.cancelled = true
            answers(request)
        }
        assertNull(client.engine.completePairing(pairing))
        assertFalse(client.engine.signedIn())
        assertNull(client.secrets.token)
        assertNull(pairing.token)
        val revocation = client.network.requests.single { it.url.endsWith("/api/auth/logout") }
        assertEquals("Bearer tok_new", revocation.headers["Authorization"])
    }

    @Test
    fun `a token handed over is kept until its adoption is answered`() {
        val client = Client()
        client.secrets.token = null
        client.store.set("signedIn", false)
        val answers = pairingEngine("b@x.fr")
        client.network.answer = answers
        val pairing = handed(client)
        client.network.answer = { throw IOException("no route") }
        val failure = assertThrows(HttpError::class.java) { client.engine.completePairing(pairing) }
        assertTrue(client.engine.adoptionRetryable(failure))
        assertFalse(client.engine.signedIn())
        // Not asked of the engine again: it gives a token once.
        val asked = client.network.requests.size
        assertEquals("tok_new", client.engine.pollPairing(pairing))
        assertEquals(asked, client.network.requests.size)
        client.network.answer = answers
        assertEquals("b@x.fr", client.engine.completePairing(pairing)!!.email)
        assertEquals("tok_new", client.secrets.token)
        assertFalse(client.engine.adoptionRetryable(HttpError(401, "refused")))
    }

    @Test
    fun `a token the password store refuses is revoked, and the student told`() {
        val client = Client()
        client.store.set("config", mapOf("userId" to "", "email" to "a@x.fr", "tokenId" to "tok-old"))
        client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-9"))
        client.network.answer = pairingEngine("b@x.fr")
        val pairing = handed(client)
        client.secrets.refuses = true
        val failure = assertThrows(HttpError::class.java) { client.engine.completePairing(pairing) }
        assertEquals(Messages.t("error.tokenNotKept"), errorMessage(failure))
        assertFalse(client.engine.adoptionRetryable(failure))
        assertNull(pairing.token)
        val revocation = client.network.requests.single { it.url.endsWith("/api/auth/logout") }
        assertEquals("Bearer tok_new", revocation.headers["Authorization"])
        // The session under way is left as it was.
        assertEquals("a@x.fr", client.engine.config().email)
        assertEquals("tok_secret", client.secrets.token)
        assertEquals("doc-9", client.engine.engineIdOf("jetbrains:abcd1234:a.py"))
    }

    private data class Case(val name: String, val revocation: HttpAnswer, val me: HttpAnswer, val expected: Boolean)

    // An engine whose pairing is confirmed, for the account `email` ("" for one that has none).
    private fun pairingEngine(email: String): (Request) -> HttpAnswer = { request ->
        when {
            request.url.endsWith("/api/auth/logout") -> HttpAnswer(204, "", null, "")
            request.url.endsWith("/api/auth/device") ->
                FakeEngine.json(201, "{\"device_code\":\"long\",\"user_code\":\"ABCD-1234\",\"expires_in\":600,\"interval\":5}")
            request.url.endsWith("/api/auth/device/token") -> FakeEngine.json(200, "{\"token\":\"tok_new\"}")
            request.url.endsWith("/api/auth/me") ->
                FakeEngine.json(200, if (email.isEmpty()) "{\"language\":\"fr\"}" else "{\"email\":\"$email\",\"language\":\"fr\"}")
            else -> FakeEngine.json(200, "[{\"id\":\"tok-9\"}]")
        }
    }

    // A pairing whose token was handed over, and is not adopted yet.
    private fun handed(client: Client, engine: Engine = client.engine): Pairing {
        val pairing = engine.startPairing("")
        assertEquals("tok_new", engine.pollPairing(pairing))
        return pairing
    }

    // --- a document the engine refuses ---
    @Test
    fun `a document the engine will not create holds back its own windows only`() {
        val client = Client()
        val refused = "jetbrains:abcd1234:refused.py"
        val good = "jetbrains:abcd1234:good.py"
        client.store.set("engineIds", mapOf(good to "doc-9"))
        client.network.answer = { throw IOException("no route") }
        client.engine.enqueue(sealedWindow(0, documentId = refused))
        client.engine.enqueue(sealedWindow(0, session = "session-00000000000002", documentId = good))
        client.engine.enqueue(sealedWindow(1, documentId = refused))
        client.network.requests.clear()
        client.network.answer = { request ->
            if (request.url.endsWith("/api/documents")) FakeEngine.json(400, "{\"code\":\"quota\",\"error\":\"no more documents\"}")
            else FakeEngine.created201()
        }
        client.engine.drain()
        assertEquals(1, client.network.metrics().size, "the other file's window left")
        assertEquals(listOf(refused, refused), client.queue.items.map { it["documentId"] })
        assertEquals(listOf(0L, 1L), client.queue.items.map { num(block(it, "window")["seq"]) }, "in their order")
        assertEquals(2, client.engine.pending())
        assertEquals("offline", client.engine.status().state, "never said to be synchronised")
        assertEquals("no more documents", client.engine.status().message)

        // Left aside for a while, then asked for again — or at once when the student asks.
        fun creations() = client.network.requests.count { it.url.endsWith("/api/documents") }
        assertEquals(1, creations())
        client.engine.drain()
        assertEquals(1, creations())
        client.engine.drain(force = true)
        assertEquals(2, creations())
        client.now += REFUSED_RETRY_MS
        client.network.answer = FakeEngine().answer
        client.engine.drain()
        assertEquals(0, client.engine.pending())
        assertEquals("synced", client.engine.status().state)
    }

    @Test
    fun `an engine that stops answering behind a refused document loses nothing and sends nothing twice`() {
        val client = Client()
        val files = listOf("refused", "sent", "waiting").map { "jetbrains:abcd1234:$it.py" }
        client.store.set("engineIds", mapOf(files[1] to "doc-sent", files[2] to "doc-waiting"))
        client.network.answer = { throw IOException("no route") }
        for (file in files) client.engine.enqueue(sealedWindow(0, documentId = file))
        client.network.answer = { request ->
            if (request.url.endsWith("/api/documents")) FakeEngine.json(403, "{\"error\":\"no\"}")
            else if (request.url.contains("/doc-waiting/")) throw IOException("no route")
            else FakeEngine.created201()
        }
        client.engine.drain()
        assertEquals(listOf(files[0], files[2]), client.queue.items.map { it["documentId"] })
        assertEquals(2, client.engine.pending())
        assertFalse(client.engine.status().reached)
    }

    @Test
    fun `only what the engine says of a document sets it aside`() {
        fun refusal(status: Int, creation: Boolean, notJson: Boolean = false) =
            HttpError(status, "x").also { it.creation = creation; it.notJson = notJson }
        for (status in listOf(400, 403, 409, 422)) assertTrue(refusesDocument(refusal(status, creation = true)), "$status")
        for (status in listOf(0, 401, 408, 429, 500, 503)) assertFalse(refusesDocument(refusal(status, creation = true)), "$status")
        assertFalse(refusesDocument(refusal(403, creation = true, notJson = true)), "a proxy's page")
        assertTrue(refusesDocument(refusal(403, creation = false)))
        assertFalse(refusesDocument(refusal(404, creation = false)))
    }

    @Test
    fun `a 404 the engine did not write keeps the document's link`() {
        val client = Client()
        client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-9"))
        client.network.answer = { HttpAnswer(404, "text/html", null, "<html>portal</html>") }
        client.engine.enqueue(sealedWindow(0))
        assertEquals("doc-9", client.engine.engineIdOf("jetbrains:abcd1234:a.py"))
        assertEquals(1, client.engine.pending())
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
        assertEquals("https://monespace.certimens.fr/device", pairing.verificationUriComplete, "an address no browser should follow is not kept")
        assertEquals(client.now + 1800 * 1000, pairing.expiresAt, "clamped")
        assertEquals(5000L, pairing.intervalMs)
        assertNull(client.engine.pollPairing(pairing))
        assertNull(client.engine.pollPairing(pairing))
        assertEquals(5000L + SLOW_DOWN_MS, pairing.intervalMs)
        val token = client.engine.pollPairing(pairing)!!
        assertEquals("tok_new", token)
        val account = client.engine.completePairing(pairing)!!
        assertEquals("tok_new", client.secrets.token)
        assertTrue(client.engine.signedIn())
        assertEquals(listOf("e@x.fr", "tok-9", "en"), listOf(account.email, account.tokenId, account.language))
        assertEquals("en", Messages.currentLanguage())
        Messages.setLanguage("fr", "fr")
        // The pending answers of a pairing are not refusals: nothing was counted for them.
        assertNull(client.store.get("telemetry"))
    }

    @Test
    fun `the page a pairing opens is one of the engine it was asked at, or its device page`() {
        val own = "https://monespace.certimens.fr/device?code=ABCD-1234"
        val cases = listOf(
            own to own,
            "HTTPS://MonEspace.Certimens.fr:443/device?code=ABCD-1234" to "HTTPS://MonEspace.Certimens.fr:443/device?code=ABCD-1234",
            "https://ailleurs.example/device?code=ABCD-1234" to "https://monespace.certimens.fr/device",
            "http://monespace.certimens.fr/device" to "https://monespace.certimens.fr/device",
            "https://monespace.certimens.fr:8443/device" to "https://monespace.certimens.fr/device",
            "https://monespace.certimens.fr@ailleurs.example/device" to "https://monespace.certimens.fr/device",
            "https://quelquun@monespace.certimens.fr/device" to "https://monespace.certimens.fr/device",
            "https://monespace.certimens.fr.ailleurs.example/device" to "https://monespace.certimens.fr/device",
        )
        for ((given, opened) in cases) {
            val client = Client()
            client.network.answer = {
                FakeEngine.json(200, "{\"device_code\":\"long\",\"user_code\":\"ABCD-1234\",\"verification_uri_complete\":\"$given\"}")
            }
            assertEquals(opened, client.engine.startPairing("").verificationUriComplete, given)
        }
        // Without the complete address, the plain one, under the same rule.
        val client = Client()
        client.network.answer = {
            FakeEngine.json(200, "{\"device_code\":\"long\",\"user_code\":\"ABCD-1234\",\"verification_uri\":\"https://monespace.certimens.fr/device\"}")
        }
        assertEquals("https://monespace.certimens.fr/device", client.engine.startPairing("").verificationUriComplete)
    }

    // --- what the state file is not trusted for ---
    @Test
    fun `an identifier read back from the state file is checked before it goes into a path`() {
        val client = Client()
        client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "../auth/tokens"))
        client.store.set("config", mapOf("tokenId" to "tok/../x", "userId" to "u 1"))
        assertNull(client.engine.engineIdOf("jetbrains:abcd1234:a.py"))
        assertEquals(listOf("", ""), listOf(client.engine.config().tokenId, client.engine.config().userId))
        client.engine.enqueue(sealedWindow(0))
        assertTrue(client.network.requests.none { it.url.contains("..") }, "no call is made at a path the file wrote")
        assertEquals("doc-1", client.engine.engineIdOf("jetbrains:abcd1234:a.py"), "the document is created again")
        assertEquals(0, client.engine.pending())
    }

    @Test
    fun `a fault whose type is not one is not sent`() {
        val client = Client()
        client.store.set(
            "telemetryFaults",
            listOf(
                mapOf("type" to "<script>", "frames" to listOf("run@Engine.kt:5"), "count" to 1),
                mapOf("type" to "KeyError", "frames" to listOf("run@Engine.kt:5"), "count" to 1),
            ),
        )
        client.engine.count("started")
        client.engine.reportTelemetry()
        val report = client.network.requests.single { it.url.endsWith(TELEMETRY_PATH) }.body!!
        assertTrue(report.contains("\"type\":\"KeyError\""), report)
        assertFalse(report.contains("script"), report)
    }

    // --- what other threads read ---
    @Test
    fun `the map of documents the store is given is never the one the drain goes on writing in`() {
        val client = Client()
        client.network.answer = { throw IOException("no route") }
        client.engine.enqueue(sealedWindow(0))
        client.engine.enqueue(sealedWindow(0, documentId = "jetbrains:abcd1234:b.py"))
        client.network.answer = FakeEngine().answer
        client.store.written.clear()
        client.engine.drain()
        val given = client.store.written.filter { it.first == "engineIds" }.map { it.second.asObject()!! }
        assertEquals(2, given.size)
        assertTrue(given[0] !== given[1], "a copy each time")
        assertEquals(listOf(1, 2), given.map { it.size }, "and the first was not written in afterwards")
    }

    // --- the loop ---
    @Test
    fun `no exception of a turn of the loop leaves it, checked ones included`() {
        val client = Client()
        val waiting = sealedWindow(0)
        client.queue.items.add(
            mapOf("documentId" to waiting.documentId, "documentName" to waiting.documentName, "session" to waiting.session, "window" to waiting.window),
        )
        // Not an IOException, not a RuntimeException: what would have ended the host's schedule.
        client.network.answer = { throw Exception("checked") }
        client.engine.tick()
        assertEquals(1L, num(client.store.get("telemetry").asObject()!!["error.runtime"]))
        assertEquals(1, client.engine.pending(), "and the window still waits")
    }

    @Test
    fun `the listeners are told when something changed, not at every turn of the loop`() {
        val client = Client()
        var told = 0
        client.engine.onChange { told++ }
        client.engine.drain()
        val afterFirst = told
        client.engine.drain()
        client.engine.drain()
        assertEquals(afterFirst, told, "an empty queue that stays synced says nothing")

        val signedOut = Client()
        signedOut.secrets.token = null
        signedOut.store.set("signedIn", false)
        signedOut.engine.drain()
        var again = 0
        signedOut.engine.onChange { again++ }
        signedOut.engine.drain()
        assertEquals(0, again, "nor does an agent nobody is signed in to")

        client.engine.enqueue(sealedWindow(0))
        assertTrue(told > afterFirst, "a window queued and sent is said")
    }

    // --- a queue that could not be read ---
    @Test
    fun `a queue that could not be read is left as it is, and sent once it can be`() {
        val client = Client()
        val earlier = sealedWindow(0)
        client.queue.items.add(
            mapOf("documentId" to earlier.documentId, "documentName" to earlier.documentName, "session" to earlier.session, "window" to earlier.window),
        )
        client.queue.unreadable = true
        client.engine.enqueue(sealedWindow(5))
        // The window of this run left, from memory; the file was neither emptied nor moved in.
        assertEquals(1, client.network.metrics().size)
        assertEquals(0, client.engine.pending())
        assertEquals(1, client.queue.items.size, "what an earlier run left is still there")

        client.network.answer = { throw IOException("no route") }
        client.engine.enqueue(sealedWindow(6))
        assertEquals(1, client.queue.items.size, "nothing is written to a queue that was not read")

        client.queue.unreadable = false
        client.network.answer = FakeEngine().answer
        client.network.requests.clear()
        client.engine.drain()
        val sent = client.network.metrics().map { it.body!! }
        assertEquals(2, sent.size)
        assertTrue(sent[0].contains("\"seq\":0,"), "the earlier run's window first")
        assertTrue(sent[1].contains("\"seq\":6,"))
        assertEquals(0, client.engine.pending())
        assertEquals(0, client.queue.items.size)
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
    fun `counters are a closed vocabulary, sent with the token to the Faro receiver at most every fifteen minutes, and cleared once received`() {
        val client = Client()
        client.engine.count("started")
        client.engine.count("started")
        client.engine.count("a word of its own")
        client.engine.countRuntime(IllegalStateException("le texte de l'étudiant"))
        client.network.answer = { HttpAnswer(202, "", null, "") }
        client.now = TELEMETRY_FLUSH_MS + 1L
        client.engine.reportTelemetry()
        val report = client.network.requests.single()
        assertEquals("POST", report.method)
        assertEquals("https://monespace.certimens.fr/faro/agents", report.url)
        assertEquals(
            mapOf("Content-Type" to "application/json", "Authorization" to "Bearer tok_secret"),
            report.headers,
            "the token as a bearer, no agent header",
        )
        assertNull(report.headers[AGENT_HEADER])
        assertFalse(report.body!!.contains("tok_secret"), "the token is a header, never in the body")
        val body = Json.parse(report.body!!).asObject()!!
        assertEquals(
            mapOf(
                "sdk" to mapOf("name" to "certimens-agent", "version" to "1"),
                "app" to mapOf("name" to "jetbrains", "namespace" to "certimens-agents", "version" to "1.2.3"),
            ),
            body["meta"],
        )
        val measurement = body["measurements"].asList()!!.single().asObject()!!
        assertEquals("agent.counters", measurement["type"])
        assertEquals(mapOf("started" to 2L, "error.runtime" to 1L), measurement["values"])
        assertEquals(mapOf("host" to "IntelliJ IDEA", "host_version" to "2024.2.5", "os" to "linux"), measurement["context"])
        val exception = body["exceptions"].asList()!!.single().asObject()!!
        assertEquals("IllegalStateException", exception["type"])
        assertEquals("", exception["value"], "never the message")
        assertEquals(mapOf("count" to "1"), exception["context"])
        val frames = exception["stacktrace"].asObject()!!["frames"].asList()!!.map { it.asObject()!! }
        assertTrue(frames.isNotEmpty(), report.body)
        for (frame in frames) {
            assertTrue(Regex("^[A-Za-z0-9_-]+\\.kt$").matches(frame["filename"] as String), report.body)
            assertTrue((frame["lineno"].asWhole() ?: 0L) > 0L, report.body)
        }
        assertFalse(report.body!!.contains("étudiant"), "never the message")
        assertEquals(emptyMap<String, Any?>(), client.store.get("telemetry"))
        assertEquals(emptyList<Any?>(), client.store.get("telemetryFaults"))

        client.engine.count("started")
        client.engine.reportTelemetry()
        assertEquals(1, client.network.requests.size, "too soon for another report")
    }

    @Test
    fun `a kept frame becomes a Faro frame, and one of another shape is not sent`() {
        assertEquals(mapOf("function" to "drain", "filename" to "Engine.kt", "lineno" to 812), faroFrame("drain@Engine.kt:812"))
        assertEquals(mapOf("filename" to "Engine.kt", "lineno" to 9), faroFrame("Engine.kt:9"))
        assertEquals(mapOf("function" to "<init>", "filename" to "Sensor.kt", "lineno" to 3), faroFrame("<init>@Sensor.kt:3"))
        for (bad in listOf("", "Engine.kt", "Engine.kt:0", "Engine.kt:x", "/home/etudiante/Engine.kt:4", "a b@Engine.kt:4", "f@engine.js:4")) {
            assertNull(faroFrame(bad), bad)
        }

        val client = Client()
        client.engine.count("error.runtime")
        client.store.set(
            "telemetryFaults",
            listOf(mapOf("type" to "KeyError", "frames" to listOf("run@Engine.kt:5", "C:\\Users\\x\\Engine.kt:6", "Sensor.kt:7"), "count" to 3)),
        )
        client.network.answer = { HttpAnswer(202, "", null, "") }
        client.now = TELEMETRY_FLUSH_MS + 1L
        client.engine.reportTelemetry()
        val body = Json.parse(client.network.requests.single().body!!).asObject()!!
        val exception = body["exceptions"].asList()!!.single().asObject()!!
        assertEquals(
            mapOf(
                "type" to "KeyError",
                "value" to "",
                "stacktrace" to mapOf(
                    "frames" to listOf(
                        mapOf("function" to "run", "filename" to "Engine.kt", "lineno" to 5L),
                        mapOf("filename" to "Sensor.kt", "lineno" to 7L),
                    ),
                ),
                "context" to mapOf("count" to "3"),
            ),
            exception,
        )
    }

    @Test
    fun `the host context is cut down to a software name, and left out when empty`() {
        assertEquals("IntelliJ IDEA", hostContextValue(" IntelliJ IDEA\n"))
        assertEquals("2024.2.5 (Build 242.1)", hostContextValue("2024.2.5 (Build 242.1)"))
        assertEquals("homeetudiantex", hostContextValue("/home/etudiante/x"))
        assertEquals(64, hostContextValue("a".repeat(100)).length)
        assertEquals("", hostContextValue(null))
        assertEquals("windows", osFamily("Windows 11"))
        assertEquals("macos", osFamily("Mac OS X"))
        assertEquals("linux", osFamily("Linux"))
        assertEquals("", osFamily("FreeBSD"))
        assertEquals("", osFamily(null))

        val client = Client()
        val bare = Engine(EngineHost(client.store, client.queue, client.secrets, client.network, "ua", "1.2.3", "fr") { client.now })
        bare.count("started")
        client.network.answer = { HttpAnswer(202, "", null, "") }
        client.now = TELEMETRY_FLUSH_MS + 1L
        bare.reportTelemetry()
        val body = client.network.requests.single().body!!
        assertFalse(body.contains("\"context\""), body)
        assertFalse(body.contains("\"exceptions\""), body)
    }

    @Test
    fun `what the receiver did not take is kept, and what it refused for good is not`() {
        for ((status, kept) in listOf(200 to false, 204 to false, 400 to false, 413 to false, 401 to true, 404 to true, 429 to true, 500 to true, 503 to true)) {
            val client = Client()
            client.engine.count("started")
            client.network.answer = { HttpAnswer(status, "", null, "") }
            client.now = TELEMETRY_FLUSH_MS + 1L
            client.engine.reportTelemetry()
            assertEquals(1, client.network.requests.size)
            val expected = if (kept) mapOf<String, Any?>("started" to 1L) else emptyMap()
            assertEquals(expected, client.store.get("telemetry"), "HTTP $status")
            assertEquals(null, (client.store.get("telemetry") as Map<*, *>)["error.auth"], "the report itself is never counted")
        }

        val offline = Client()
        offline.engine.count("started")
        offline.network.answer = { throw java.io.IOException("unreachable") }
        offline.now = TELEMETRY_FLUSH_MS + 1L
        offline.engine.reportTelemetry()
        assertEquals(mapOf<String, Any?>("started" to 1L), offline.store.get("telemetry"), "no answer: kept, and not counted")
    }

    @Test
    fun `a 401 from the receiver keeps the counters and leaves the session alone`() {
        val client = Client()
        client.engine.count("started")
        client.network.answer = { HttpAnswer(401, "application/json", null, "{\"error\":\"unauthorized\"}") }
        client.now = TELEMETRY_FLUSH_MS + 1L
        client.engine.reportTelemetry()
        assertEquals(1, client.network.requests.size)
        assertEquals(mapOf<String, Any?>("started" to 1L), client.store.get("telemetry"), "kept for the next report, and not counted as error.auth")
        assertEquals("tok_secret", client.secrets.token, "not unpaired")
        assertEquals(true, client.store.get("signedIn"))
        assertEquals("idle", client.engine.status().state, "the next call of the agent's work finds out")

        client.secrets.token = "tok_renewed"
        client.network.answer = { HttpAnswer(202, "", null, "") }
        client.now = 2L * TELEMETRY_FLUSH_MS + 2L
        client.engine.reportTelemetry()
        assertEquals("Bearer tok_renewed", client.network.requests[1].headers["Authorization"], "the token held at the time of the send")
        assertEquals(emptyMap<String, Any?>(), client.store.get("telemetry"))
    }

    @Test
    fun `before a pairing, the anonymous door of the configured address, with no token`() {
        // An install that never pairs, or fails before it does, is heard of all the same — with
        // nothing that names it: no Authorization, no agent header, the same body.
        val client = Client()
        client.secrets.token = null
        client.engine.count("installed")
        client.network.answer = { HttpAnswer(202, "", null, "") }
        client.now = TELEMETRY_FLUSH_MS + 1L
        client.engine.reportTelemetry()
        val report = client.network.requests.single()
        assertEquals("https://monespace.certimens.fr/faro/agents/anonymous", report.url)
        assertEquals(mapOf("Content-Type" to "application/json"), report.headers)
        val body = Json.parse(report.body!!).asObject()!!
        assertEquals(setOf("sdk", "app"), body["meta"].asObject()!!.keys)
        assertEquals(emptyMap<String, Any?>(), client.store.get("telemetry"))
    }

    @Test
    fun `an address the agent refuses gets nothing, paired or not, and the counts wait`() {
        for (token in listOf(null, "tok_secret")) {
            val client = Client()
            client.secrets.token = token
            client.store.set("config", mapOf("engineUrl" to "http://example.com"))
            client.engine.count("installed")
            client.now = TELEMETRY_FLUSH_MS + 1L
            client.engine.reportTelemetry()
            assertEquals(0, client.network.requests.size, "$token")
            assertEquals(mapOf<String, Any?>("installed" to 1L), client.store.get("telemetry"))
        }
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

    // --- what is counted of the agent's work ---
    @Test
    fun `a refusal is counted by its status, a 429 as rate limited, and a body that is not JSON as such`() {
        assertEquals("error.rate_limited", refusalEvent(429, json = true))
        assertEquals("error.rate_limited", refusalEvent(429, json = false))
        assertEquals("error.not_json", refusalEvent(502, json = false))
        assertEquals("error.not_json", refusalEvent(302, json = false), "a captive portal redirecting")
        assertEquals("error.engine", refusalEvent(503, json = true))
        assertEquals("error.auth", refusalEvent(401, json = true))
        assertEquals("error.rejected", refusalEvent(403, json = true))
        assertNull(refusalEvent(304, json = true))

        for ((answer, expected) in listOf(
            FakeEngine.json(429, "{\"error\":\"slow down\"}") to "error.rate_limited",
            HttpAnswer(429, "text/plain", null, "Too Many Requests") to "error.rate_limited",
            HttpAnswer(502, "text/html", null, "<html>Bad Gateway</html>") to "error.not_json",
            FakeEngine.json(500, "<html>oops</html>") to "error.not_json",
            FakeEngine.json(500, "{\"error\":\"boom\"}") to "error.engine",
        )) {
            val client = Client()
            client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-9"))
            client.network.answer = { answer }
            client.engine.enqueue(sealedWindow(0))
            assertEquals(mapOf<String, Any?>(expected to 1L), client.store.get("telemetry"), "HTTP ${answer.status} ${answer.body}")
        }
    }

    @Test
    fun `an answer the caller reads is counted when it is not JSON, and the metrics 201 is not`() {
        val portal = Client()
        portal.network.answer = { HttpAnswer(200, "text/html", null, "<html>Wi-Fi</html>") }
        portal.engine.enqueue(sealedWindow(0))
        assertEquals(mapOf<String, Any?>("error.not_json" to 1L), portal.store.get("telemetry"), "the document's creation reads its body")
        assertEquals(1, portal.engine.pending())

        val engine = Client()
        engine.engine.enqueue(sealedWindow(0))
        assertEquals(0, engine.engine.pending())
        assertNull(engine.store.get("telemetry"), "\"Created\" is what the metrics 201 says")
    }

    @Test
    fun `a call left without answer says why when the JVM does`() {
        val cases = listOf(
            java.net.http.HttpTimeoutException("request timed out") to "network.timeout",
            java.net.http.HttpConnectTimeoutException("connect timed out") to "network.timeout",
            java.net.ConnectException("x").apply { initCause(java.nio.channels.UnresolvedAddressException()) } to "network.dns",
            IOException("request refused", java.nio.channels.UnresolvedAddressException()) to "network.dns",
            java.net.UnknownHostException("x") to "network.dns",
            javax.net.ssl.SSLHandshakeException("PKIX path building failed") to "network.tls",
            java.net.ConnectException("Connection refused") to "network.refused",
        )
        for ((err, expected) in cases) {
            assertEquals(expected, networkFailureEvent(err), err.toString())
            val client = Client()
            client.network.answer = { throw err }
            client.engine.enqueue(sealedWindow(0))
            assertEquals(mapOf<String, Any?>("network.failure" to 1L, expected to 1L), client.store.get("telemetry"), err.toString())
        }
        assertNull(networkFailureEvent(IOException("no route")))
        val unknown = Client()
        unknown.network.answer = { throw IOException("no route") }
        unknown.engine.enqueue(sealedWindow(0))
        assertEquals(mapOf<String, Any?>("network.failure" to 1L), unknown.store.get("telemetry"), "network.failure alone when nothing says why")
    }

    @Test
    fun `a window given up is counted once, by the closed table of its refusal`() {
        val cases = listOf(
            Triple(400, "metric_period_future", "window.rejected.future"),
            Triple(400, "metric_period_overlap", "window.rejected.overlap"),
            Triple(400, "metric_period_too_long", "window.rejected.too_long"),
            Triple(400, "field_unknown", "window.rejected.outdated"),
            Triple(400, "body_shape_unknown", "window.rejected.outdated"),
            Triple(400, "metric_type_unknown", "window.rejected.outdated"),
            Triple(400, "metric_period_invalid", "window.rejected.invalid"),
            Triple(400, "a_code_of_tomorrow", "window.rejected.invalid"),
            Triple(400, "", "window.rejected.invalid"),
            Triple(409, "", "window.rejected.seq_conflict"),
            Triple(413, "", "window.rejected.too_large"),
        )
        for ((status, code, expected) in cases) {
            assertEquals(expected, windowRejection(status, code))
            val client = Client()
            client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-9"))
            client.network.answer = { FakeEngine.json(status, "{\"code\":\"$code\",\"error\":\"refused\"}") }
            client.engine.enqueue(sealedWindow(0))
            val counted = client.store.get("telemetry") as Map<*, *>
            assertEquals(1L, counted[expected], "$status $code")
            assertEquals(0, client.engine.pending())
        }
        for (status in listOf(401, 403, 404, 429, 500)) assertNull(windowRejection(status, "metric_period_future"))

        // A batch refused whole goes again window by window: only the bad one is counted.
        val client = Client()
        client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-9"))
        client.network.answer = { throw IOException("no route") }
        client.engine.enqueue(sealedWindow(0))
        for (seq in 1..3) client.engine.enqueue(sealedWindow(seq))
        client.network.answer = { request ->
            if (request.body!!.contains("\"seq\":2,")) FakeEngine.json(400, "{\"code\":\"metric_period_future\",\"error\":\"x\"}")
            else FakeEngine.created201()
        }
        client.engine.drain()
        assertEquals(0, client.engine.pending())
        assertEquals(1L, (client.store.get("telemetry") as Map<*, *>)["window.rejected.future"])

        // The refusal of a document's creation gives no window up, and counts none.
        val creation = Client()
        creation.network.answer = { FakeEngine.json(400, "{\"code\":\"field_unknown\",\"error\":\"x\"}") }
        creation.engine.enqueue(sealedWindow(0))
        assertEquals(1, creation.engine.pending())
        assertNull((creation.store.get("telemetry") as Map<*, *>)["window.rejected.outdated"])
    }

    @Test
    fun `a document its author closed drops all that waits for it, and takes no more`() {
        val client = Client()
        val closed = "jetbrains:abcd1234:closed.py"
        val open = "jetbrains:abcd1234:open.py"
        client.store.set("engineIds", mapOf(closed to "doc-1", open to "doc-2"))
        client.network.answer = { throw IOException("no route") }
        client.engine.enqueue(sealedWindow(0, documentId = closed))
        client.engine.enqueue(sealedWindow(1, documentId = closed))
        client.engine.enqueue(sealedWindow(0, session = "session-00000000000002", documentId = open))
        client.engine.enqueue(sealedWindow(2, documentId = closed))
        client.store.set("telemetry", null)
        client.network.requests.clear()
        client.network.answer = { request ->
            if (request.url.endsWith("/doc-1/metrics")) {
                FakeEngine.json(409, "{\"code\":\"document_closed\",\"error\":\"the document is closed\"}")
            } else {
                FakeEngine.created201()
            }
        }
        client.engine.drain()
        assertEquals(2, client.network.metrics().size, "one refusal says it of every window")
        assertEquals(0, client.engine.pending())
        assertEquals("synced", client.engine.status().state)
        assertTrue(client.engine.closed(closed))
        assertFalse(client.engine.closed(open))
        assertEquals(mapOf<String, Any?>("error.rejected" to 1L), client.store.get("telemetry"), "no window is counted as rejected")

        // Nothing is queued for it again, nor retried — until another document replaces it.
        client.engine.enqueue(sealedWindow(3, documentId = closed))
        assertEquals(0, client.engine.pending())
        assertEquals(2, client.network.metrics().size)
        client.store.set("engineIds", mapOf(closed to "doc-3", open to "doc-2"))
        assertFalse(client.engine.closed(closed))
    }

    @Test
    fun `an exam whose time is over is said in the agent's words`() {
        val client = Client()
        client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-9"))
        client.network.answer = { FakeEngine.json(403, "{\"code\":\"exam_time_over\",\"error\":\"exam time is over\"}") }
        client.engine.enqueue(sealedWindow(0))
        assertEquals(Messages.t("error.examTimeOver"), client.engine.status().message)
        assertEquals(mapOf<String, Any?>("error.rejected" to 1L), client.store.get("telemetry"), "a refusal like deadline_passed")
    }

    // The three states of a sitting that hold an exam copy without closing it. This plugin makes
    // none of the writes the engine answers them on; were one to come back, it is said in the
    // agent's words and is not a refusal to count.
    @Test
    fun `an exam that holds a copy is said in a sentence, and is not counted`() {
        for ((code, sentence) in listOf(
            "exam_locked" to "votre copie est verrouillée : votre enseignant doit la débloquer",
            "exam_paused" to "l’épreuve est en pause",
            "exam_not_started" to "l’épreuve n’a pas encore commencé",
        )) {
            val client = Client()
            client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-9"))
            client.network.answer = { FakeEngine.json(403, "{\"code\":\"$code\",\"error\":\"refused in English\"}") }
            client.engine.enqueue(sealedWindow(0))
            assertEquals(sentence, client.engine.status().message, code)
            assertNull(client.store.get("telemetry"), code)
        }
    }

    // --- the states sampled when a report is due ---
    @Test
    fun `the queue is sampled once per report, its brackets exclusive`() {
        val hour = 60 * 60 * 1000L
        fun sampled(windows: Int, age: Long): Map<*, *> {
            val client = Client()
            client.network.answer = { throw IOException("no route") }
            for (seq in 0 until windows) client.engine.enqueue(sealedWindow(seq))
            client.network.answer = { HttpAnswer(202, "", null, "") }
            val oldest = client.engine.oldestWaiting()!!
            client.now = oldest + age
            client.engine.reportTelemetry()
            val body = Json.parse(client.network.requests.last().body!!).asObject()!!
            return body["measurements"].asList()!!.single().asObject()!!["values"] as Map<*, *>
        }
        val values = { windows: Int, age: Long ->
            sampled(windows, age).filterKeys { (it as String).startsWith("queue.") }
        }
        assertEquals(emptyMap<Any?, Any?>(), values(9, hour - 1))
        assertEquals(mapOf("queue.backlog_10" to 1L, "queue.stale_1h" to 1L), values(10, hour))
        assertEquals(mapOf("queue.backlog_10" to 1L, "queue.stale_1h" to 1L), values(99, 24 * hour - 1))
        assertEquals(mapOf("queue.backlog_100" to 1L, "queue.stale_1d" to 1L), values(100, 24 * hour))
    }

    @Test
    fun `a sample replaces the states a report that did not leave kept`() {
        val hour = 60 * 60 * 1000L
        val client = Client()
        client.network.answer = { throw IOException("no route") }
        for (seq in 0 until 12) client.engine.enqueue(sealedWindow(seq))
        client.store.set("telemetry", mapOf("started" to 1L, "queue.backlog_100" to 3L, "clock.ahead_5m" to 2L))
        client.network.answer = { HttpAnswer(503, "", null, "") }
        client.now = client.engine.oldestWaiting()!! + 2 * hour
        client.engine.reportTelemetry()
        val expected = mapOf<String, Any?>("started" to 1L, "queue.backlog_10" to 1L, "queue.stale_1h" to 1L)
        assertEquals(expected, client.store.get("telemetry"))
        client.now += TELEMETRY_FLUSH_MS
        client.engine.reportTelemetry()
        assertEquals(2, client.network.requests.count { it.url.endsWith("/faro/agents") })
        assertEquals(expected, client.store.get("telemetry"), "still 1, never 2")
    }

    @Test
    fun `before a pairing, the clock a pairing answer gave leaves anonymously`() {
        val client = Client()
        client.secrets.token = null
        val engineTime = java.time.ZonedDateTime.ofInstant(java.time.Instant.ofEpochMilli(client.now - 600_000L), java.time.ZoneOffset.UTC)
        val date = java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME.format(engineTime)
        client.network.answer = {
            HttpAnswer(
                200, "application/json", null,
                "{\"device_code\":\"d\",\"user_code\":\"CDFH-JKMN\",\"verification_uri\":\"https://monespace.certimens.fr/device\",\"expires_in\":600,\"interval\":5}",
                date,
            )
        }
        client.engine.startPairing("")
        client.store.set("telemetry", mapOf<String, Any?>())
        client.network.answer = { HttpAnswer(202, "", null, "") }
        client.now += TELEMETRY_FLUSH_MS
        client.engine.reportTelemetry()
        val report = client.network.requests.last()
        assertTrue(report.url.endsWith("/faro/agents/anonymous"), report.url)
        val values = Json.parse(report.body!!).asObject()!!["measurements"].asList()!!.single().asObject()!!["values"]
        assertEquals(mapOf("clock.ahead_5m" to 1L), values)
    }

    @Test
    fun `the clock is sampled from the last answer since the previous report, once`() {
        fun offset(seconds: Long): Map<*, *> {
            val client = Client()
            client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-9"))
            val engineTime = java.time.ZonedDateTime.ofInstant(java.time.Instant.ofEpochMilli(client.now - seconds * 1000), java.time.ZoneOffset.UTC)
            val date = java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME.format(engineTime)
            client.network.answer = { HttpAnswer(201, "text/plain", null, "Created", date) }
            client.engine.enqueue(sealedWindow(0))
            client.network.answer = { HttpAnswer(202, "", null, "") }
            client.engine.count("started")
            client.now += TELEMETRY_FLUSH_MS
            client.engine.reportTelemetry()
            val sent = Json.parse(client.network.requests.last().body!!).asObject()!!
            val values = sent["measurements"].asList()!!.single().asObject()!!["values"] as Map<*, *>

            // Sampled once: the next report, with no answer in between, says nothing of it.
            client.engine.count("started")
            client.now += TELEMETRY_FLUSH_MS
            client.engine.reportTelemetry()
            val next = Json.parse(client.network.requests.last().body!!).asObject()!!
            assertEquals(mapOf("started" to 1L), next["measurements"].asList()!!.single().asObject()!!["values"])
            return values.filterKeys { (it as String).startsWith("clock.") }
        }
        assertEquals(emptyMap<Any?, Any?>(), offset(59))
        assertEquals(mapOf("clock.ahead_1m" to 1L), offset(60))
        assertEquals(mapOf("clock.ahead_1m" to 1L), offset(299))
        assertEquals(mapOf("clock.ahead_5m" to 1L), offset(300))
        assertEquals(emptyMap<Any?, Any?>(), offset(-299))
        assertEquals(mapOf("clock.behind_5m" to 1L), offset(-300))
        assertNull(httpDateMs("demain"))
        assertEquals(784111777000L, httpDateMs("Sun, 06 Nov 1994 08:49:37 GMT"))
    }

    @Test
    fun `every event of the documented vocabulary is declared, sensor_unavailable included`() {
        assertEquals(30, TELEMETRY_EVENTS.size)
        assertEquals(TELEMETRY_EVENTS.toSet().size, TELEMETRY_EVENTS.size)
        assertTrue("sensor.unavailable" in TELEMETRY_EVENTS)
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
