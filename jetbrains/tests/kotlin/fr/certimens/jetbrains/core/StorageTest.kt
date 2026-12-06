// What the plugin keeps on disk (src/core/…/Storage.kt), the JSON it writes (Json.kt), the
// two dictionaries (Messages.kt) and the exclusion patterns (Files.kt).

package fr.certimens.jetbrains.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path

class StorageTest {
    private fun item(seq: Int): Map<String, Any?> = mapOf("documentId" to "a", "window" to mapOf("seq" to seq))

    private fun seqs(items: List<Map<String, Any?>>): List<Long> = items.map { num(block(it, "window")["seq"]) }

    // --- the queue file ---
    @Test
    fun `a window appended is a line, and a window sent is a cursor`(@TempDir dir: Path) {
        val queue = FileQueue(dir)
        assertEquals(emptyList<Map<String, Any?>>(), queue.load())
        for (seq in 0..3) queue.append(item(seq))
        queue.advance(2)
        assertEquals(4, Files.readAllLines(dir.resolve(QUEUE_FILE)).size, "the file is not rewritten for a window sent")
        assertEquals("2", String(Files.readAllBytes(dir.resolve(CURSOR_FILE)), StandardCharsets.UTF_8))
        assertEquals(listOf(2L, 3L), seqs(FileQueue(dir).load()))
    }

    @Test
    fun `a line torn by a crash is cut, and the ones before it are kept`(@TempDir dir: Path) {
        val queue = FileQueue(dir)
        queue.load()
        queue.append(item(0))
        queue.append(item(1))
        Files.write(dir.resolve(QUEUE_FILE), "{\"documentId\":\"a\",\"wind".toByteArray(), java.nio.file.StandardOpenOption.APPEND)
        val again = FileQueue(dir)
        assertEquals(listOf(0L, 1L), seqs(again.load()))
        again.append(item(2))
        assertEquals(listOf(0L, 1L, 2L), seqs(FileQueue(dir).load()))
    }

    @Test
    fun `a cursor that describes another file sends everything again, never skips`(@TempDir dir: Path) {
        val queue = FileQueue(dir)
        queue.load()
        queue.append(item(0))
        Files.write(dir.resolve(CURSOR_FILE), "7".toByteArray())
        assertEquals(listOf(0L), seqs(FileQueue(dir).load()))
        assertEquals(0, cursorOf(""))
        assertEquals(12, cursorOf("12\n"))
        assertEquals(0, cursorOf("douze"))
    }

    @Test
    fun `a rewrite puts the cursor back to zero, and a clear leaves nothing`(@TempDir dir: Path) {
        val queue = FileQueue(dir)
        queue.load()
        for (seq in 0..2) queue.append(item(seq))
        queue.advance(2)
        queue.rewrite(listOf(item(2), item(3)))
        assertEquals(listOf(2L, 3L), seqs(FileQueue(dir).load()))
        queue.clear()
        assertEquals(emptyList<Map<String, Any?>>(), FileQueue(dir).load())
    }

    @Test
    fun `a damaged line is dropped and the file compacted`(@TempDir dir: Path) {
        Files.write(dir.resolve(QUEUE_FILE), ("not json\n" + Json.write(item(5)) + "\n").toByteArray())
        assertEquals(listOf(5L), seqs(FileQueue(dir).load()))
        assertEquals(1, Files.readAllLines(dir.resolve(QUEUE_FILE)).size)
    }

    // --- the state file ---
    @Test
    fun `the state survives a restart, and a file that is not JSON starts from nothing`(@TempDir dir: Path) {
        val store = JsonFileStore(dir)
        store.set("paused", true)
        store.set("config", mapOf("engineUrl" to "https://moteur.example"))
        store.set("paused", null)
        val again = JsonFileStore(dir)
        assertNull(again.get("paused"))
        assertEquals("https://moteur.example", again.get("config").asObject()!!["engineUrl"])
        Files.write(dir.resolve(STATE_FILE), "{\"conf".toByteArray())
        assertNull(JsonFileStore(dir).get("config"))
    }

    // --- JSON ---
    @Test
    fun `what is written keeps its order, is never indented, and reads back`() {
        val value = linkedMapOf<String, Any?>(
            "z" to 1, "a" to listOf(1L, 2.5, 3.0, "é\"\n", null, true), "n" to intArrayOf(4, 5),
        )
        val written = Json.write(value)
        assertEquals("{\"z\":1,\"a\":[1,2.5,3,\"é\\\"\\n\",null,true],\"n\":[4,5]}", written)
        val read = Json.parse(written).asObject()!!
        assertEquals(listOf("z", "a", "n"), read.keys.toList())
        assertEquals(listOf<Any?>(1L, 2.5, 3L, "é\"\n", null, true), read["a"])
        assertEquals("\uD83D\uDE00", Json.parse("\"\\ud83d\\ude00\""))
    }

    @Test
    fun `anything that is not JSON throws, and so does a document nested without end`() {
        for (text in listOf("", "{", "[1,]", "{\"a\" 1}", "nul", "\"open", "1 2", "{\"a\":1}}")) {
            assertThrows(JsonException::class.java, { Json.parse(text) }, text)
        }
        assertThrows(JsonException::class.java) { Json.parse("[".repeat(100_000)) }
        assertNull(Json.parse("{\"a\":-1}").asObject()!!["a"].asWhole(), "a negative number is no count")
    }

    // --- the two dictionaries ---
    @Test
    fun `French and English hold the same keys, and the same placeholders`() {
        val french = Messages.dictionary("fr")
        val english = Messages.dictionary("en")
        assertTrue(french.size > 40, "the French file was read")
        assertEquals(french.keys.sorted(), english.keys.sorted())
        val placeholder = Regex("\\{(\\w+)}")
        for ((key, text) in french) {
            val expected = placeholder.findAll(text).map { it.value }.toSortedSet()
            assertEquals(expected, placeholder.findAll(english.getValue(key)).map { it.value }.toSortedSet(), key)
            assertTrue(text.isNotBlank() && english.getValue(key).isNotBlank(), key)
        }
    }

    @Test
    fun `the language is the account's, then the IDE's, then French`() {
        assertEquals("en", Messages.setLanguage("en-GB", "fr"))
        assertEquals("Log out", Messages.t("account.logout"))
        assertEquals("fr", Messages.setLanguage("", "de"))
        assertEquals("en", Messages.setLanguage(null, "en"))
        assertEquals("fr", Messages.setLanguage(null, null))
        assertEquals("Se déconnecter", Messages.t("account.logout"))
        assertEquals("3 mesures en attente d’envoi.", Messages.plural("panel.queued", 3))
        assertEquals("1 mesure en attente d’envoi.", Messages.plural("panel.queued", 1))
        assertEquals("a.key.nobody.wrote", Messages.t("a.key.nobody.wrote"))
        assertEquals("Certimens : {message}", Messages.t("error.prefix", "other" to 1))
    }

    // --- which files are measured ---
    @Test
    fun `the default patterns leave out what the student did not write`() {
        for (path in listOf(
            "node_modules/left-pad/index.js", "web/node_modules/a/b.js", "build/classes/Main.class", "target/app.jar",
            ".idea/workspace.xml", "static/app.min.js", "poetry.lock", "package-lock.json", "src/__pycache__/a.pyc",
        )) assertTrue(excludedBy(DEFAULT_EXCLUDE, path) != null, path)
        for (path in listOf("src/main.py", "Main.java", "docs/build.md", "src/builder/tool.kt", "lock.py")) {
            assertNull(excludedBy(DEFAULT_EXCLUDE, path), path)
        }
    }

    @Test
    fun `a pattern is matched segment by segment, and a hostile one costs nothing`() {
        assertTrue(matchesPattern("src/*.py", "src/a.py"))
        assertFalse(matchesPattern("src/*.py", "src/sub/a.py"), "a star does not cross a folder")
        assertTrue(matchesPattern("src/**/a.py", "src/a.py"), "two stars match no folder at all")
        assertTrue(matchesPattern("src/**/a.py", "src/x/y/a.py"))
        assertTrue(matchesPattern("?.txt", "a.txt"))
        assertFalse(matchesPattern("?.txt", "ab.txt"))
        assertTrue(matchesPattern("exact/path.kt", "exact\\path.kt"))
        val started = System.nanoTime()
        assertFalse(matchesPattern("**/" + "*a".repeat(40) + "b", "x/" + "a".repeat(4000)))
        assertTrue(System.nanoTime() - started < 2_000_000_000L)
    }

    @Test
    fun `the end of the text is what a writer means by it`() {
        val text = "ligne une\nligne deux\n\n"
        assertTrue(atEndOfText(text, 20, 1, 4), "only line breaks follow")
        assertFalse(atEndOfText(text, 5, 0, 4), "text follows")
        assertFalse(atEndOfText("a\n".repeat(50), 1, 0, 51), "too far from the bottom to be asked")
    }
}
