// The statement of the assignment a file answers (src/core/…/Statement.kt, and the reads of
// src/core/…/Engine.kt that fetch it): the description a teacher wrote, read as text.
//
// **The cases of `CASES` are the same in the five agents** — `browser/tests/rules.test.mjs`
// (which the Word add-in shares), `vscode/tests/statement.test.mjs` and
// `libreoffice/tests/test_statement.py` hold them too: a description must read the same in each.
//
// That the tool window shows the page, and that the command finds the file in front, is the
// sandbox IDE's to say (TESTING.md).

package fr.certimens.jetbrains.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.text.DateFormat
import java.util.Date
import java.util.Locale

class StatementTest {
    private val cases = listOf(
        "<p>Rédigez une <strong>dissertation</strong>.</p><p>Deux parties&nbsp;: A &amp; B.</p>" to
            "Rédigez une dissertation.\n\nDeux parties\u00a0: A & B.",
        "<ul><li><p>Un</p></li><li>Deux<br>suite</li></ul><ol><li>Trois</li></ol>" to "- Un\n- Deux\nsuite\n\n- Trois",
        "<p>Voir <a href=\"https://exemple.fr/a?b=1&amp;c=2\">le corpus</a> et <a href=\"https://x.fr\">https://x.fr</a>" +
            " et <a href=\"javascript:alert(1)\">ici</a></p>" to
            "Voir le corpus (https://exemple.fr/a?b=1&c=2) et https://x.fr et ici",
        "<script>alert(1)</script><p>ok</p><style>p{}</style><img src=x onerror=alert(1)>fin" to "ok\n\nfin",
        "&lt;b&gt;gras&lt;/b&gt; &amp;lt; &#233; &#xE9; &#0; &#xD800; &bogus;" to "<b>gras</b> &lt; é é &#0; &#xD800; &bogus;",
        "a < b et c > d <" to "a < b et c > d <",
        "<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>" to "A\tB\n1\t2",
        "<h2>Titre</h2>\n\n<p>Texte\n  sur deux lignes</p><!-- note --><div>bloc</div>" to "Titre\n\nTexte sur deux lignes\n\nbloc",
        "<p>un</p><p></p><p><br></p><p>deux</p><br><br><br><br>trois" to "un\n\ndeux\n\ntrois",
        "avant\u202eaprès\u0007 fin" to "avantaprès fin",
        "<p>&nbsp;</p><p>Sujet\u00a0: <b>A</b>\u00a0</p>" to "Sujet\u00a0: A",
        "   <p> </p> " to "",
        "" to "",
    )

    private val assignment = "{\"id\":\"assign-1\",\"title\":\"Dissertation\",\"deadline\":\"2026-12-18T17:00:00Z\"," +
        "\"description\":\"<p>Rédigez <em>deux</em> parties.</p><ul><li>Un</li></ul>\"}"
    private val handouts = "[{\"id\":\"att-1\",\"name\":\"sujet.pdf\",\"content_type\":\"application/pdf\",\"size\":2048}," +
        "{\"id\":\"att-2\",\"name\":\"outil.exe\",\"size\":10}]"

    // --- a description becomes text ---
    @Test
    fun `blocks are line breaks, items are lines, the rest is dropped, entities are decoded once`() {
        for ((html, text) in cases) assertEquals(text, statementText(html), html)
    }

    @Test
    fun `what is not a string is no statement`() {
        for (value in listOf(null, 12, emptyMap<String, Any?>(), listOf("<p>x</p>"))) assertEquals("", statementText(value))
    }

    @Test
    fun `nothing a server sends makes it rescan, and what is read of it is bounded`() {
        val started = System.nanoTime()
        assertEquals("<a".repeat(100_000), statementText("<a".repeat(100_000)))
        statementText("<".repeat(STATEMENT_MAX_HTML) + ">")
        statementText("<script>".repeat(30_000))
        statementText("<a href=\"https://x\">".repeat(10_000) + "</a>".repeat(10_000))
        statementText("&".repeat(STATEMENT_MAX_HTML))
        assertTrue((System.nanoTime() - started) / 1_000_000 < 5_000)
        assertEquals(STATEMENT_MAX_HTML, statementText("x".repeat(STATEMENT_MAX_HTML + 10)).length)
    }

    // --- the shape the panel is handed ---
    @Test
    fun `nothing of an answer is trusted for its shape`() {
        val statement = statementOf(
            Json.parse("{\"title\":42,\"deadline\":\"demain\",\"exam_minutes\":\"120\",\"exam_waiting\":\"yes\",\"description\":{\"html\":\"x\"}}"),
            Json.parse(
                "[null,\"att\",{\"id\":\"../auth/me\",\"name\":\"x.pdf\"},{\"id\":\"att-2\",\"name\":\"\"}," +
                    "{\"id\":\"att-3\",\"name\":\"a\\nb.pdf\",\"size\":-1}]",
            ),
        )
        assertEquals("", statement.title)
        assertNull(statement.deadline)
        assertNull(statement.examMinutes)
        assertFalse(statement.waiting)
        assertEquals("", statement.text)
        assertEquals(listOf("att-3"), statement.attachments.map { it.id })
        assertEquals("a b.pdf", statement.attachments[0].name)
        assertNull(statement.attachments[0].size)
        assertTrue(statementOf(null, "x").attachments.isEmpty())
        val many = (1..50).map { mapOf("id" to "a$it", "name" to "n$it.pdf") }
        assertEquals(STATEMENT_MAX_ATTACHMENTS, statementOf(emptyMap<String, Any?>(), many).attachments.size)
    }

    // --- the page ---
    @Test
    fun `the page is the title, the deadline, the text, then the handouts by name and size`() {
        Messages.setLanguage("fr", null)
        val statement = statementOf(Json.parse(assignment), Json.parse(handouts))
        val due = DateFormat.getDateTimeInstance(DateFormat.LONG, DateFormat.SHORT, Locale.forLanguageTag("fr")).format(Date(statement.deadline!!))
        assertEquals(
            "Dissertation\nÀ rendre avant le $due\n\nRédigez deux parties.\n\n- Un\n\nPièces jointes\n- sujet.pdf (2 Kio)\n- outil.exe (10 o)",
            statementPage(statement),
        )
    }

    @Test
    fun `an exam not started, and an assignment with nothing written, say so instead of an empty page`() {
        Messages.setLanguage("fr", null)
        val waiting = statementOf(Json.parse("{\"title\":\"Partiel\",\"description\":\"\",\"exam_minutes\":90,\"exam_waiting\":true}"), null)
        assertEquals(
            "Partiel\nÉpreuve de 90 min\n\nCette épreuve s’écrit dans l’éditeur Certimens. Écrire ici sera signalé à votre enseignant." +
                "\n\nL’épreuve n’a pas encore commencé.",
            statementPage(waiting),
        )
        assertEquals("TP\n\nCe devoir n’a pas d’énoncé rédigé.", statementPage(statementOf(Json.parse("{\"title\":\"TP\"}"), null)))
        // Handouts alone are a statement, and one without a title is still headed.
        assertEquals(
            "TP\n\nPièces jointes\n- sujet.pdf",
            statementPage(statementOf(Json.parse("{\"title\":\"TP\"}"), Json.parse("[{\"id\":\"att-1\",\"name\":\"sujet.pdf\"}]"))),
        )
        assertTrue(statementPage(statementOf(null, null)).startsWith("Énoncé\n"))
    }

    // The second paragraph of an exam's page: where it may be written.
    private fun examLine(exam: String): String {
        val assignment = "{\"title\":\"Partiel\",\"description\":\"<p>Sujet.</p>\",\"exam_minutes\":90,\"exam\":$exam}"
        return statementPage(statementOf(Json.parse(assignment), null)).split("\n\n")[1]
    }

    @Test
    fun `an exam says whether it may be written in the IDE`() {
        Messages.setLanguage("fr", null)
        val editor = "Cette épreuve s’écrit dans l’éditeur Certimens. Écrire ici sera signalé à votre enseignant."
        assertEquals(
            "Cette épreuve peut s’écrire ici. Quitter le document et coller un texte sont mesurés, et montrés à votre enseignant.",
            examLine("{\"agents\":[\"webapp\",\"jetbrains\"]}"),
        )
        // The default the engine reads when the rules were never set, and whatever is no list.
        for (exam in listOf(
            "{\"agents\":[\"webapp\"]}", "null", "{}", "{\"agents\":\"jetbrains\"}", "{\"agents\":[]}",
            "{\"agents\":[\"excel\",12,null,[\"webapp\"]]}", "\"jetbrains\"",
        )) {
            assertEquals(editor, examLine(exam), exam)
        }
        // Other tools allowed: named as the Certimens space names them, in a fixed order.
        assertEquals(
            "Cette épreuve s’écrit avec : Éditeur Certimens, Complément Word, Extension VS Code. Écrire ici sera signalé à votre enseignant.",
            examLine("{\"agents\":[\"vscode\",\"word\",\"webapp\",\"<b>x</b>\"]}"),
        )
        assertEquals(
            "Cette épreuve s’écrit avec : Extension de navigateur, Extension LibreOffice Writer. Écrire ici sera signalé à votre enseignant.",
            examLine("{\"agents\":[\"browser\",\"libreoffice\"]}"),
        )
        assertEquals(listOf("webapp", "jetbrains"), examTools(Json.parse("{\"exam\":{\"agents\":[\"jetbrains\",\"webapp\",\"jetbrains\"]}}")))
        assertTrue(examHere(listOf("jetbrains")))
        assertFalse(examHere(examTools(null)))
        // Work that is not an exam says nothing of one, whatever list it carries.
        val plain = statementOf(Json.parse("{\"title\":\"TP\",\"description\":\"<p>Sujet.</p>\",\"exam\":{\"agents\":[\"jetbrains\"]}}"), null)
        assertEquals("TP\n\nSujet.", statementPage(plain))
        try {
            Messages.setLanguage("en", null)
            assertEquals(
                "This exam can be written here. Leaving the document and pasting are measured, and shown to your teacher.",
                examLine("{\"agents\":[\"jetbrains\"]}"),
            )
            assertEquals("This exam must be written in the Certimens editor. Writing here will be flagged to your teacher.", examLine("null"))
            assertEquals(
                "This exam must be written with: Certimens editor, Word add-in. Writing here will be flagged to your teacher.",
                examLine("{\"agents\":[\"word\",\"webapp\"]}"),
            )
        } finally {
            Messages.setLanguage("fr", null)
        }
    }

    @Test
    fun `the page and the sizes are in the language of the interface`() {
        try {
            Messages.setLanguage("en", null)
            val waiting = statementOf(Json.parse("{\"title\":\"Midterm\",\"exam_minutes\":60,\"exam_waiting\":true}"), null)
            assertEquals(
                "Midterm\n60-minute exam\n\nThis exam must be written in the Certimens editor. Writing here will be flagged to your teacher." +
                    "\n\nThe exam has not started yet.",
                statementPage(waiting),
            )
            assertEquals("1.5 MiB", formatSize(1_572_864))
            Messages.setLanguage("fr", null)
            assertEquals(
                listOf("0 o", "1023 o", "2 Kio", "2 Kio", "1,3 Mio", "15 Mio"),
                listOf(0L, 1023L, 1536L, 2048L, 1_310_720L, 15L * 1024 * 1024).map { formatSize(it) },
            )
        } finally {
            Messages.setLanguage("fr", null)
        }
    }

    // --- the engine client reads it ---
    private fun client(answers: Map<String, HttpAnswer>): Client {
        val client = Client()
        client.store.set("engineIds", mapOf("jetbrains:abcd1234:a.py" to "doc-1"))
        client.network.answer = { request ->
            answers[request.url.removePrefix("https://monespace.certimens.fr")] ?: FakeEngine.json(404, "{\"error\":\"not found\"}")
        }
        return client
    }

    private val file = "jetbrains:abcd1234:a.py"
    private val handedIn = "/api/documents/doc-1" to FakeEngine.json(200, "{\"id\":\"doc-1\",\"assignment_id\":\"assign-1\"}")

    private fun rejected(client: Client): Any? = client.store.get("telemetry").asObject()?.get("error.rejected")

    @Test
    fun `the statement of the assignment a file answers is read in three calls, under the token`() {
        val client = client(
            mapOf(
                handedIn,
                "/api/assignments/assign-1" to FakeEngine.json(200, assignment),
                "/api/assignments/assign-1/attachments" to FakeEngine.json(200, handouts),
            ),
        )
        val read = client.engine.readStatement(file)!!
        assertEquals("assign-1", read.assignmentId)
        assertEquals("Rédigez deux parties.\n\n- Un", read.statement.text)
        assertEquals(listOf("sujet.pdf", "outil.exe"), read.statement.attachments.map { it.name })
        assertEquals(
            listOf("/api/documents/doc-1", "/api/assignments/assign-1", "/api/assignments/assign-1/attachments"),
            client.network.requests.map { it.url.removePrefix("https://monespace.certimens.fr") },
        )
        for (request in client.network.requests) {
            assertEquals("GET", request.method)
            assertNull(request.body)
            assertEquals("Bearer tok_secret", request.headers["Authorization"])
        }
        assertEquals("https://monespace.certimens.fr/assignments/assign-1", client.engine.assignmentUrl(read.assignmentId))
    }

    @Test
    fun `a file that answers no assignment has no statement, and nothing more is asked`() {
        // No engine document yet: not one call.
        val unlinked = client(emptyMap())
        assertNull(unlinked.engine.readStatement("jetbrains:abcd1234:other.py"))
        assertTrue(unlinked.network.requests.isEmpty())
        // A document handed in to nothing, one whose assignment is not an identifier, and one
        // that is gone: the document is read, and nothing after it.
        for (document in listOf(
            FakeEngine.json(200, "{\"id\":\"doc-1\"}"),
            FakeEngine.json(200, "{\"id\":\"doc-1\",\"assignment_id\":\"../auth/tokens\"}"),
            FakeEngine.json(200, "{\"id\":\"doc-1\",\"assignment_id\":12}"),
            FakeEngine.json(404, "{\"error\":\"not found\"}"),
        )) {
            val client = client(mapOf("/api/documents/doc-1" to document))
            assertNull(client.engine.readStatement(file))
            assertEquals(1, client.network.requests.size)
            assertNull(rejected(client))
        }
    }

    @Test
    fun `an exam the teacher has not started is waiting, and its handouts are not asked for`() {
        val client = client(
            mapOf(
                handedIn,
                "/api/assignments/assign-1" to
                    FakeEngine.json(200, "{\"id\":\"assign-1\",\"title\":\"Partiel\",\"description\":\"\",\"exam_minutes\":90,\"exam_waiting\":true}"),
                "/api/assignments/assign-1/attachments" to FakeEngine.json(200, handouts),
            ),
        )
        val statement = client.engine.readStatement(file)!!.statement
        assertTrue(statement.waiting)
        assertEquals(90L, statement.examMinutes)
        assertTrue(statement.text.isEmpty() && statement.attachments.isEmpty())
        assertEquals(2, client.network.requests.size)
    }

    @Test
    fun `a statement that is not there is an answer, raised as it comes and not counted`() {
        // Not started yet, or gone.
        val gone = client(mapOf(handedIn))
        assertEquals(404, assertThrows(HttpError::class.java) { gone.engine.readStatement(file) }.status)
        assertNull(rejected(gone))
        // An engine that does not let an agent read it.
        val refused = client(
            mapOf(handedIn, "/api/assignments/assign-1" to FakeEngine.json(403, "{\"error\":\"forbidden\",\"code\":\"agent_scope_forbidden\"}")),
        )
        val refusal = assertThrows(HttpError::class.java) { refused.engine.readStatement(file) }
        assertEquals(403, refusal.status)
        assertEquals("agent_scope_forbidden", refusal.code)
        assertNull(rejected(refused))
        // A failure stays one, and is counted.
        val failing = client(mapOf(handedIn, "/api/assignments/assign-1" to FakeEngine.json(500, "{\"error\":\"boom\"}")))
        assertEquals(500, assertThrows(HttpError::class.java) { failing.engine.readStatement(file) }.status)
        assertEquals(1L, num(failing.store.get("telemetry").asObject()!!["error.engine"]))
        // A page in the engine's place is no answer at all.
        val portal = client(mapOf(handedIn, "/api/assignments/assign-1" to HttpAnswer(200, "text/html", null, "<html>portail</html>")))
        assertEquals(0, assertThrows(HttpError::class.java) { portal.engine.readStatement(file) }.status)
    }

    @Test
    fun `handouts refused or missing leave a statement without them`() {
        for (refusal in listOf(
            FakeEngine.json(403, "{\"error\":\"no\",\"code\":\"exam_not_started\"}"),
            FakeEngine.json(404, "{\"error\":\"not found\"}"),
        )) {
            val client = client(
                mapOf(
                    handedIn,
                    "/api/assignments/assign-1" to FakeEngine.json(200, assignment),
                    "/api/assignments/assign-1/attachments" to refusal,
                ),
            )
            val statement = client.engine.readStatement(file)!!.statement
            assertEquals("Rédigez deux parties.\n\n- Un", statement.text)
            assertTrue(statement.attachments.isEmpty())
            assertNull(rejected(client))
        }
        val failing = client(
            mapOf(
                handedIn,
                "/api/assignments/assign-1" to FakeEngine.json(200, assignment),
                "/api/assignments/assign-1/attachments" to FakeEngine.json(500, "{\"error\":\"boom\"}"),
            ),
        )
        assertEquals(500, assertThrows(HttpError::class.java) { failing.engine.readStatement(file) }.status)
    }

    @Test
    fun `the page of an assignment is built from checked parts, or not at all`() {
        val client = client(emptyMap())
        assertEquals("https://monespace.certimens.fr/assignments/a_b-1", client.engine.assignmentUrl("a_b-1"))
        for (id in listOf("../auth/tokens", "a/b", "", "a?b", "x".repeat(65))) assertNull(client.engine.assignmentUrl(id), id)
    }
}
