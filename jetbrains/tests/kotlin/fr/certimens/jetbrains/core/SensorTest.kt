// Sensor of the JetBrains plugin (src/core/…/Sensor.kt).
//
// The IDE does not deliver keystrokes: it says what changed in the document and where the
// caret went. The cases below are deliberately those of the VS Code suite
// (vscode/tests/sensor.test.mjs), under the same names — a divergence between the two
// implementations shows up here first. What differs is said where it does: this sensor is
// handed the text a change removed, so `counts.rewrites` is in every window.

package fr.certimens.jetbrains.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

private const val LINE = "if err != nil { return fmt.Errorf(\"lecture du devoir: %w\", err) }"
private const val FOREIGN = "return errors.New(\"une réponse entièrement rédigée ailleurs\")"
private const val COMPLETION = "fmt.Println(\"résultat du calcul :\")"

private fun inserted(text: String) = listOf(Change(text, "", 0))

private fun run(kind: String, n: Int): List<Any> = listOf(kind, n)

private fun gap(ms: Long): List<Any> = listOf("gap", ms)

// Erase `removed` with Backspace from the end of a text that ends with it, then type `typed`.
private fun replaced(removed: String, typed: String): Bench {
    val bench = Bench("Avant. $removed")
    bench.backspace(removed.length)
    bench.write(typed)
    return bench
}

class SensorTest {
    // --- what counts as a keystroke ---
    @Test
    fun `an inserted character is a keystroke`() {
        val s = Bench()
        s.type("f")
        s.type("u")
        assertEquals(2, s.count("keys"))
    }

    @Test
    fun `a line break is a keystroke, but not a character`() {
        val s = Bench()
        s.type("\n")
        assertEquals(1, s.count("keys"))
        assertEquals(2, chars("a\nb"))
    }

    @Test
    fun `a deletion costs as many keystrokes as characters erased`() {
        val s = Bench()
        s.erase(3)
        assertEquals(3, s.count("keys"))
        assertEquals(3, s.count("corrections"))
    }

    @Test
    fun `a block erased in one go counts as a single keystroke`() {
        val s = Bench()
        s.erase(120)
        assertEquals(1, s.count("keys"))
        assertEquals(1, s.count("revisions"))
    }

    // --- an insertion made in one go is an injection ---
    @Test
    fun `past 15 characters an insertion is a block`() {
        val s = Bench()
        s.edit(inserted(FOREIGN))
        assertEquals(1, s.count("pastes"))
        assertEquals(chars(FOREIGN), s.count("chars"))
        assertEquals(0, s.count("keys"))
        assertEquals(listOf(run("paste", chars(FOREIGN))), s.runs)
    }

    @Test
    fun `below that they are keystrokes — a short completion stays typing`() {
        val s = Bench()
        s.type("fmt.Println")
        assertEquals(11, s.count("keys"))
        assertEquals(0, s.count("pastes"))
    }

    @Test
    fun `line breaks do not inflate the count`() {
        val s = Bench()
        s.type("a\n".repeat(10))
        assertEquals(0, s.count("pastes"))
    }

    // --- a block the document already held is a duplication, not an import ---
    @Test
    fun `the same line pasted again is a self run`() {
        val s = Bench("func read() error {\n\t$LINE\n\t$LINE\n}")
        s.edit(inserted(LINE))
        assertEquals(0, s.count("chars"))
        assertEquals(0, s.count("pastes"))
        assertEquals(listOf(run("other", 1), run("self", chars(LINE))), s.runs)
        assertEquals(1, s.count("keys"), "the gesture that laid the block down")
    }

    @Test
    fun `a line the document never held is still an injection`() {
        val s = Bench("func read() error {\n\t$LINE\n\t$FOREIGN\n}")
        s.edit(inserted(FOREIGN))
        assertEquals(listOf(run("paste", chars(FOREIGN))), s.runs)
        assertEquals(chars(FOREIGN), s.count("chars"))
    }

    @Test
    fun `a paste at several carets is not excused by its own copies`() {
        val s = Bench(listOf(FOREIGN, FOREIGN, FOREIGN).joinToString("\n"))
        s.edit(listOf(Change(FOREIGN, "", 0), Change(FOREIGN, "", 0), Change(FOREIGN, "", 0)))
        assertEquals(List(3) { run("paste", chars(FOREIGN)) }, s.runs, "one run per block")
        assertEquals(3 * chars(FOREIGN), s.count("chars"))
    }

    @Test
    fun `the document is read once for the event, never once per caret`() {
        val s = Bench(List(100) { FOREIGN }.joinToString("\n"))
        s.edit(List(100) { Change(FOREIGN, "", 0) })
        assertEquals(1, s.reads)
    }

    @Test
    fun `typing does not read the document`() {
        val s = Bench()
        s.type("func ")
        s.type("read")
        assertEquals(0, s.reads)
    }

    @Test
    fun `a duplication leaves as a self run of its size, and is no paste in the sums`() {
        val s = Bench("func read() error {\n\t$LINE\n\t$LINE\n}")
        s.edit(inserted(LINE))
        val window = s.flush("manual")!!.window
        assertEquals(listOf(listOf<Any>("other", 1, 0L), listOf<Any>("self", chars(LINE))), window["runs"])
        val sum = block(window, "sum")
        assertEquals(listOf(1L, 0L, 0L), listOf(num(sum["keys"]), num(sum["chars"]), num(sum["pastes"])))
    }

    // --- a deletion settles the move preceding it ---
    @Test
    fun `after a click, a deferred reformulation, then immediate corrections`() {
        val s = Bench()
        s.move("mouse")
        s.erase(1)
        s.erase(1)
        s.erase(1)
        assertEquals(1, s.count("reformulations"))
        assertEquals(2, s.count("corrections"))
        assertEquals(0, s.count("revisions"))
    }

    @Test
    fun `a word taken out on the spot is one reformulation, not seven corrections`() {
        val s = Bench()
        s.erase(7)
        assertEquals(1, s.count("reformulations"))
        assertEquals(0, s.count("corrections"))
        assertEquals(0, s.count("revisions"))
    }

    @Test
    fun `after a keyboard move, a deferred reformulation, then corrections`() {
        val s = Bench()
        s.move("keyboard")
        s.erase(1)
        s.erase(1)
        assertEquals(1, s.count("reformulations"))
        assertEquals(1, s.count("corrections"))
    }

    @Test
    fun `a run of single erases is one reformulation past a word`() {
        val s = Bench()
        for (i in 0 until 9) s.erase(1)
        assertEquals(5, s.count("corrections"))
        assertEquals(1, s.count("reformulations"))
        assertEquals(0, s.count("revisions"))
    }

    @Test
    fun `an insertion after a trip is a reformulation`() {
        val s = Bench()
        s.move("keyboard")
        s.move("keyboard")
        s.type("x")
        assertEquals(1, s.count("reformulations"))
        val c = Bench()
        c.move("mouse")
        c.type("x")
        assertEquals(1, c.count("reformulations"))
        assertEquals(0, c.count("revisions"))
    }

    @Test
    fun `a single nudge leaves an insertion alone, and does not survive it`() {
        val s = Bench()
        s.type("a")
        s.move("keyboard")
        s.type("b")
        s.erase(1)
        assertEquals(0, s.count("reformulations"))
        assertEquals(1, s.count("corrections"))
    }

    @Test
    fun `a keyboard move is a nudge or a jump by its distance`() {
        val s = Bench()
        s.move("keyboard", to = Caret(2, 8, 0))
        s.type("a")
        s.move("keyboard", to = Caret(2, 0, 0)) // Home
        s.type("b")
        assertEquals(1, s.count("reformulations"))
        val n = Bench()
        n.move("keyboard", to = Caret(2, 8, 0))
        n.type("a")
        n.move("keyboard", to = Caret(3, 8, 0)) // an arrow down
        n.type("b")
        assertEquals(0, n.count("reformulations"))
    }

    @Test
    fun `without a move, an immediate correction`() {
        val s = Bench()
        s.type("a")
        s.erase(1)
        assertEquals(1, s.count("corrections"))
        assertEquals(0, s.count("revisions"))
    }

    // --- replacing a selection is a deletion ---
    @Test
    fun `a selection swept with the mouse is a mass revision`() {
        val s = Bench()
        s.move("mouse", selected = true)
        s.erase(5)
        assertEquals(1, s.count("revisions"))
        assertEquals(1, s.count("keys"))
    }

    @Test
    fun `a Shift+arrow selection is a deferred reformulation`() {
        val s = Bench()
        s.move("keyboard", selected = true)
        s.erase(5)
        assertEquals(1, s.count("reformulations"))
        assertEquals(0, s.count("revisions"))
    }

    @Test
    fun `select all arrives as a command and weighs like a block`() {
        val s = Bench()
        s.move("command", selected = true)
        s.erase(3)
        assertEquals(1, s.count("revisions"))
    }

    @Test
    fun `a move without a selection cancels it`() {
        val s = Bench()
        s.move("mouse", selected = true)
        s.move("mouse")
        s.erase(1)
        assertEquals(0, s.count("revisions"))
        assertEquals(1, s.count("reformulations"))
    }

    @Test
    fun `undo counts one correction without replaying what it restores`() {
        val s = Bench()
        s.edit(inserted("un paragraphe entier restauré par Ctrl+Z"), reason = "undo")
        assertEquals(1, s.count("corrections"))
        assertEquals(1, s.count("keys"))
        assertEquals(0, s.count("chars"))
        assertEquals(listOf(run("other", 1), run("undo", 1)), s.runs)
    }

    @Test
    fun `a redo is the keystroke alone`() {
        val s = Bench()
        s.edit(inserted("x"), reason = "redo")
        assertEquals(listOf(run("other", 1)), s.runs)
    }

    // --- moves ---
    @Test
    fun `moves count as navigation jumps`() {
        val s = Bench()
        s.move("mouse")
        s.move("keyboard")
        assertEquals(2, s.count("jumps"))
        assertEquals(listOf(run("click", 1), run("move", 1)), s.runs)
    }

    @Test
    fun `the move right after a keystroke is the caret's echo, not a navigation`() {
        val s = Bench()
        s.type("a")
        s.move("keyboard", seconds = 0.02)
        assertEquals(0, s.count("jumps"))
    }

    @Test
    fun `moves on their own open no window`() {
        val s = Bench()
        s.move("mouse")
        s.move("keyboard")
        assertNull(s.flush())
        assertEquals(0, s.flushed.size)
    }

    @Test
    fun `a move made by a command is not written as a run`() {
        val s = Bench()
        s.move("command")
        assertEquals(emptyList<List<Any>>(), s.runs)
        assertEquals(1, s.count("jumps"))
    }

    // --- silences ---
    @Test
    fun `a second or more between two keystrokes is a gap, at its real length`() {
        val s = Bench()
        s.type("a")
        s.type("b", seconds = 3.0)
        assertEquals(listOf(run("type", 1), gap(3000), run("type", 1)), s.runs)
    }

    @Test
    fun `exactly a second is a gap, just under is typing that goes on`() {
        val s = Bench()
        s.type("a")
        s.type("b", seconds = 1.0)
        assertEquals(listOf(run("type", 1), gap(1000), run("type", 1)), s.runs)
        val t = Bench()
        t.type("a")
        t.type("b", seconds = 0.999)
        assertEquals(listOf(run("type", 2)), t.runs)
    }

    @Test
    fun `there is no ceiling — six minutes are told as six minutes`() {
        val s = Bench()
        s.type("a")
        s.type("b", seconds = 360.0)
        assertEquals(gap(360_000), s.runs[1])
    }

    @Test
    fun `the silence spent clicking is one gap when typing resumes`() {
        val s = Bench()
        s.type("a")
        s.move("mouse", seconds = 2.0)
        s.type("b", seconds = 2.0)
        assertEquals(listOf(run("type", 1), run("click", 1), gap(4000), run("type", 1)), s.runs)
    }

    @Test
    fun `the time spent not measuring is not a silence`() {
        val s = Bench()
        s.type("a")
        s.flush("pause")
        s.type("b", seconds = 30.0)
        assertEquals(listOf(run("type", 1)), s.runs)
    }

    // --- effective time ---
    @Test
    fun `effective time follows the three ranges of a gap`() {
        for ((seconds, expected) in listOf(1.5 to 1500L, 10.0 to 250L, 61.0 to 0L)) {
            val s = Bench()
            s.type("a")
            s.type("b", seconds = seconds)
            assertEquals(expected, num(s.flush()!!.window["active"]), "a gap of $seconds s")
        }
    }

    @Test
    fun `the flat credit of a long gap is the constant every agent holds`() {
        assertEquals(250, ACTIVE_GAP_FLAT_MS)
    }

    @Test
    fun `effective time never exceeds what the window lasted`() {
        // Four clicks, half a second apart: no window of their own, so their 1.5 s of effective
        // time is carried into the next one — which lasts a second.
        val s = Bench()
        for (i in 0 until 4) s.move("mouse")
        assertNull(s.flush())
        s.type("a")
        s.type("b")
        val window = s.flush()!!.window
        assertEquals(1000L, num(window["ms"]))
        assertEquals(1000L, num(window["active"]))
    }

    // --- typing rhythm ---
    @Test
    fun `the rhythm is measured on changes the size of a keystroke`() {
        val s = Bench()
        s.write("abc")
        val flight = block(s.flush()!!.window, "flight")
        assertEquals(100.0, (flight["med"] as Number).toDouble())
        assertEquals(0.0, (flight["mad"] as Number).toDouble())
    }

    @Test
    fun `a completion accepted in one go does not enter the sample`() {
        val s = Bench()
        s.type("a")
        s.type("b")
        s.edit(inserted(COMPLETION), pasted = false)
        s.type("c")
        val flight = block(s.flush()!!.window, "flight")
        assertEquals(150.0, (flight["med"] as Number).toDouble())
    }

    @Test
    fun `a gap of more than 800 ms is not a flight time`() {
        val s = Bench()
        s.type("a")
        s.type("b", seconds = 0.9)
        s.type("c")
        assertFalse(s.flush()!!.window.containsKey("flight"), "one flight time is no distribution")
    }

    @Test
    fun `the median and its median absolute deviation`() {
        assertEquals(2.5, median(listOf(1.0, 2.0, 3.0, 4.0)))
        assertEquals(10.0, medianAbsoluteDeviation(listOf(100.0, 110.0, 120.0, 400.0)))
        assertEquals(0.0, medianAbsoluteDeviation(listOf(100.0)))
    }

    @Test
    fun `fourteen bins on the edges of the contract, the empty ones at the end not sent`() {
        assertEquals(14, FLIGHT_BINS_MS.size)
        assertEquals(listOf(1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1), histogram(listOf(10.0, 30.0, 30.0, 700.0), FLIGHT_BINS_MS))
        assertEquals(listOf(1, 1), histogram(listOf(10.0, 30.0), FLIGHT_BINS_MS))
    }

    // --- leaving the document ---
    @Test
    fun `leaving counts one departure and closes the window`() {
        val s = Bench()
        s.type("a")
        s.blur()
        val window = s.flushed[0].window
        assertEquals(1L, num(block(window, "counts")["exits"]))
        assertEquals("away", window["why"])
    }

    @Test
    fun `with no activity, leaving creates no empty window`() {
        val s = Bench()
        s.move("mouse")
        s.blur()
        assertEquals(0, s.flushed.size)
    }

    @Test
    fun `a file never written in was not left`() {
        val s = Bench()
        s.blur()
        s.comeBack()
        s.type("a")
        assertEquals(0L, num(block(s.flush()!!.window, "counts")["exits"]))
    }

    @Test
    fun `leaving twice without coming back is one departure`() {
        val s = Bench()
        s.type("a")
        s.blur()
        s.blur()
        s.comeBack()
        s.type("b")
        s.flush()
        assertEquals(1L, num(block(s.flushed[0].window, "counts")["exits"]))
        assertEquals(0L, num(block(s.flushed[1].window, "counts")["exits"]))
    }

    @Test
    fun `after the idle seal, the departure waits in the next window with what came back`() {
        val s = Bench()
        s.type("a")
        s.flush("idle")
        s.blur(seconds = 5.0)
        s.comeBack(seconds = 30.0)
        s.edit(inserted(FOREIGN), seconds = 1.0)
        val counts = block(s.flush()!!.window, "counts")
        assertEquals(1L, num(counts["exits"]))
        assertEquals(chars(FOREIGN).toLong(), num(counts["back_chars"]))
    }

    // --- the window sent ---
    @Test
    fun `the window runs from the first to the last activity, and lasts at least a second`() {
        val s = Bench()
        s.type("a")
        val first = s.wall
        s.type("b", seconds = 0.4)
        val short = s.flush()!!.window
        assertEquals(first, num(short["at"]))
        assertEquals(1000L, num(short["ms"]))
        s.type("c")
        s.type("d", seconds = 4.0)
        assertEquals(4000L, num(s.flush()!!.window["ms"]))
    }

    @Test
    fun `the window has the keys of the contract in its order, and no other`() {
        val s = Bench()
        s.write("abc")
        val item = s.flush()!!
        assertEquals(
            listOf("seq", "at", "mono", "ms", "why", "active", "runs", "counts", "flight", "text", "sum"),
            item.window.keys.toList(),
        )
        assertEquals(
            listOf("corrections", "reformulations", "revisions", "jumps", "exits", "back_keys", "back_chars", "rewrites"),
            block(item.window, "counts").keys.toList(),
        )
        assertEquals(listOf("med", "mad", "bins"), block(item.window, "flight").keys.toList())
        assertEquals(listOf("keys", "chars", "pastes"), block(item.window, "sum").keys.toList())
        assertEquals("jetbrains:abcd1234:src/main.go", item.documentId)
        assertEquals("tp-go/src/main.go", item.documentName)
    }

    @Test
    fun `the window goes out on its own after 200 keystrokes`() {
        val s = Bench()
        s.write("a".repeat(FLUSH_KEYSTROKES))
        assertEquals(1, s.flushed.size)
        val window = s.flushed[0].window
        assertEquals("volume", window["why"])
        assertEquals(200L, num(block(window, "sum")["keys"]))
        assertNull(s.flush(), "an emptied window is not sent twice")
    }

    @Test
    fun `a window that holds 512 runs is sealed instead of growing past them`() {
        val s = Bench()
        for (i in 0..TIMELINE_MAX_RUNS) s.edit(inserted("un bloc suggéré numéro $i, assez long"), pasted = false)
        assertEquals(1, s.flushed.size)
        assertEquals(TIMELINE_MAX_RUNS, (s.flushed[0].window["runs"] as List<*>).size)
        assertEquals(1, s.runs.size)
    }

    @Test
    fun `counting characters means counting code points`() {
        assertEquals(2, chars("😀é\n"))
        assertEquals(3, codePoints("😀é\n"))
        assertEquals(0, chars("\r\n\n"))
    }

    // --- what is typed, and what arrives, on returning ---
    @Test
    fun `typing and blocks just after a return are counted apart`() {
        val s = Bench()
        s.type("a")
        s.blur()
        s.comeBack()
        s.type("b")
        s.edit(inserted(FOREIGN))
        val counts = block(s.flush()!!.window, "counts")
        assertEquals(1L, num(counts["back_keys"]))
        assertEquals(chars(FOREIGN).toLong(), num(counts["back_chars"]))
    }

    @Test
    fun `long after a return it is ordinary writing, and without having left there is no return`() {
        val s = Bench()
        s.type("a")
        s.blur()
        s.comeBack()
        s.type("b", seconds = 20.0)
        assertEquals(0L, num(block(s.flush()!!.window, "counts")["back_keys"]))
        val t = Bench()
        t.type("a")
        t.comeBack()
        t.type("b")
        assertEquals(0L, num(block(t.flush()!!.window, "counts")["back_keys"]))
    }

    @Test
    fun `a suggestion accepted right after a return is no back_chars`() {
        val s = Bench()
        s.type("a")
        s.blur()
        s.comeBack()
        s.edit(inserted(COMPLETION), pasted = false)
        assertEquals(0L, num(block(s.flush()!!.window, "counts")["back_chars"]))
    }

    // --- why the window was sealed travels with it ---
    @Test
    fun `each trigger is told in the six words of the wire`() {
        val words = mapOf(
            "idle" to "idle", "volume" to "volume", "save" to "save", "manual" to "save",
            "close" to "end", "pause" to "end", "logout" to "end", "deactivate" to "end",
            "a trigger the table does not know" to "idle",
        )
        for ((trigger, word) in words) {
            val s = Bench()
            s.type("a")
            assertEquals(word, s.flush(trigger)!!.window["why"], trigger)
        }
        assertEquals(setOf("idle", "volume", "save", "away", "end"), WIRE_FLUSH_REASONS.values.toSet())
    }

    // --- a session, its ranks and its sums ---
    @Test
    fun `a window is numbered when it is sealed, and the sums run over the session`() {
        val s = Bench()
        s.type("a")
        val first = s.flush()!!
        s.type("b")
        s.edit(inserted(FOREIGN))
        val second = s.flush()!!
        assertEquals(listOf(0L, 1L), listOf(num(first.window["seq"]), num(second.window["seq"])))
        assertEquals(first.session, second.session)
        val sum = block(second.window, "sum")
        assertEquals(listOf(2L, chars(FOREIGN).toLong(), 1L), listOf(num(sum["keys"]), num(sum["chars"]), num(sum["pastes"])))
    }

    @Test
    fun `the session is named when measuring starts, and renamed when it starts again`() {
        val s = Bench()
        s.type("a")
        val last = s.flush("pause")!!
        s.type("b")
        val next = s.flush()!!
        assertEquals("session-00000000000001", last.session)
        assertEquals("session-00000000000002", next.session)
        assertEquals(0L, num(next.window["seq"]))
        assertEquals(1L, num(block(next.window, "sum")["keys"]))
        assertEquals(listOf("len"), block(next.window, "text").keys.toList(), "the reading was released with the session")
    }

    @Test
    fun `the monotonic clock counts from the start of the session`() {
        val s = Bench()
        s.type("a")
        val first = s.flush()!!
        s.type("b", seconds = 5.0)
        val second = s.flush()!!
        assertEquals(0L, num(first.window["mono"]))
        assertEquals(5000L, num(second.window["mono"]))
        assertNotEquals(num(second.window["at"]), num(second.window["mono"]))
    }

    @Test
    fun `clicks made before measuring stopped are not in the next session`() {
        val s = Bench()
        s.type("a")
        s.flush()
        s.move("mouse")
        s.flush("pause")
        s.type("b")
        val window = s.flush()!!.window
        assertEquals(0L, num(block(window, "counts")["jumps"]))
        assertEquals(listOf(listOf<Any>("type", 1, 0L)), window["runs"])
    }

    // --- how far the text moved since the previous reading ---
    @Test
    fun `the first reading of a session is the size alone, the next ones say what moved`() {
        val s = Bench()
        s.type("ab")
        assertEquals(mapOf<String, Any?>("len" to 9), s.flush()!!.window["text"])
        s.type("cd")
        val text = block(s.flush()!!.window, "text")
        assertEquals(listOf("len", "since", "at", "cut", "add", "kept"), text.keys.toList())
        assertEquals(listOf(11L, 0L, 9L, 0L, 2L, 0L), text.values.map { num(it) })
    }

    @Test
    fun `a text that could not be read is not described at all`() {
        val s = Bench()
        s.readable = false
        s.type("a")
        assertFalse(s.flush()!!.window.containsKey("text"))
    }

    @Test
    fun `the document is read once per sealed window`() {
        val s = Bench()
        s.type("a")
        s.flush()
        assertEquals(1, s.reads)
    }

    @Test
    fun `spans are lengths, and a character outside the basic plane is never cut in two`() {
        val span = spanBetween("a😀b", "a😁b", 3)
        assertEquals(listOf(1, 1, 1), listOf(span.at, span.cut, span.add))
        val same = spanBetween("abc", "abc", 3)
        assertEquals(listOf(3, 0, 0, 0), listOf(same.at, same.cut, same.add, same.kept))
    }

    @Test
    fun `what a span kept is the words both sides share, in their order`() {
        assertEquals(8, keptBetween("le chat noir", "le chat blanc"))
        assertEquals(0, keptBetween("", "du texte"))
        assertEquals(0, keptBetween("alpha beta", "gamma delta"))
        val many = List(TEXT_KEPT_MAX_WORDS + 1) { "mot" }.joinToString(" ")
        assertNull(keptBetween(many, many), "past the bound nothing is looked for, and nothing is claimed")
    }

    // --- what an editor does on its own is not what the student wrote ---
    @Test
    fun `Enter with its indentation is one keystroke, however deep`() {
        val s = Bench()
        s.type("\n        ")
        s.type("\n" + " ".repeat(40))
        assertEquals(2, s.count("keys"))
        assertEquals(0, s.count("pastes"))
    }

    @Test
    fun `one event at three carets feeds the rhythm once`() {
        val s = Bench()
        s.type("x")
        s.edit(listOf(Change("a", "", 0), Change("a", "", 0), Change("a", "", 0)))
        s.edit(listOf(Change("b", "", 0), Change("b", "", 0), Change("b", "", 0)))
        val window = s.flush()!!.window
        assertEquals(7L, num(block(window, "sum")["keys"]))
        assertEquals(2, (block(window, "flight")["bins"] as List<*>).sumOf { (it as Number).toInt() })
    }

    // --- a move that leaves the caret at the end of the text is not a trip back ---
    @Test
    fun `clicking back at the end and carrying on is no jump and no reformulation`() {
        val s = Bench()
        s.type("a")
        s.move("mouse", atEnd = true)
        s.type("b")
        assertEquals(0, s.count("jumps"))
        assertEquals(0, s.count("reformulations"))
        assertEquals(listOf(run("type", 1), run("click", 1), run("type", 1)), s.runs)
    }

    @Test
    fun `selecting back up from the end is still a move`() {
        val s = Bench()
        s.type("a")
        s.move("keyboard", selected = true, atEnd = true)
        assertEquals(1, s.count("jumps"))
    }

    // --- a block the IDE did not announce as a paste is a suggestion ---
    @Test
    fun `announced as a paste, or not known, a block is a paste`() {
        for (pasted in listOf<Boolean?>(true, null)) {
            val s = Bench()
            s.edit(inserted(COMPLETION), pasted = pasted)
            assertEquals(listOf(run("paste", chars(COMPLETION))), s.runs, "pasted: $pasted")
            assertEquals(1, s.count("pastes"))
        }
    }

    @Test
    fun `unannounced, it is a suggest run of its size, and neither a paste nor a keystroke`() {
        val s = Bench()
        s.edit(inserted(COMPLETION), pasted = false)
        assertEquals(listOf(run("suggest", chars(COMPLETION))), s.runs)
        assertEquals(0, s.count("pastes"))
        assertEquals(0, s.count("keys"))
        val window = s.flush()!!.window
        val sum = block(window, "sum")
        assertEquals(listOf(0L, 0L, 0L), listOf(num(sum["keys"]), num(sum["chars"]), num(sum["pastes"])))
    }

    @Test
    fun `a keystroke-sized insertion is typing, announced or not`() {
        val s = Bench()
        s.edit(inserted("err"), pasted = false)
        s.edit(inserted("nil"), pasted = true)
        assertEquals(listOf(run("type", 6)), s.runs)
    }

    @Test
    fun `two blocks in one event are two runs, never merged`() {
        val s = Bench()
        s.edit(listOf(Change(COMPLETION, "", 0), Change(FOREIGN, "", 0)), pasted = false)
        assertEquals(listOf(run("suggest", chars(COMPLETION)), run("suggest", chars(FOREIGN))), s.runs)
    }

    @Test
    fun `text the document already held is still a self, whoever put it there`() {
        val s = Bench("$LINE\n$LINE")
        s.edit(inserted(LINE), pasted = false)
        assertEquals(listOf(run("other", 1), run("self", chars(LINE))), s.runs)
    }

    @Test
    fun `a suggestion ends no silence and adds nothing towards the keystroke ceiling`() {
        val s = Bench()
        s.type("a")
        s.edit(inserted(COMPLETION), seconds = 5.0, pasted = false)
        assertEquals(listOf(run("type", 1), run("suggest", chars(COMPLETION))), s.runs)
        assertEquals(1, s.count("keys"))
    }

    // --- what an accepted suggestion replaces is not an erasure ---
    @Test
    fun `the typed prefix a completion takes back is neither corrections nor a reformulation`() {
        val s = Bench()
        s.write("fmt.Pr")
        s.replace(s.body.length - 6, 6, COMPLETION, pasted = false)
        assertEquals(listOf(run("type", 6), run("suggest", chars(COMPLETION))), s.runs)
        assertEquals(6, s.count("keys"))
        assertEquals(0, s.count("corrections"))
        assertEquals(0, s.count("reformulations"))
        assertEquals(0, s.count("revisions"))
    }

    @Test
    fun `a code action rewriting a long expression is no mass revision`() {
        val s = Bench("x".repeat(80))
        s.replace(0, 80, COMPLETION, pasted = false)
        assertEquals(0, s.count("revisions"))
        assertEquals(0, s.count("keys"))
        assertEquals(listOf(run("suggest", chars(COMPLETION))), s.runs)
    }

    @Test
    fun `a paste over the same prefix is scored as it always was`() {
        val s = Bench()
        s.write("fmt.Pr")
        s.replace(s.body.length - 6, 6, COMPLETION, pasted = true)
        assertEquals(listOf(run("type", 6), run("paste", chars(COMPLETION)), run("erase", 6)), s.runs)
        assertEquals(1, s.count("reformulations"), "six characters out in one change")
    }

    // --- rewritten matter: what was removed and replaced by different text, typed ---
    @Test
    fun `the table of the contract`() {
        val table = listOf(
            Triple("teh", "the", 0), // a small erasure
            Triple("recieve", "receive", 0), // the same text, a transposition aside
            Triple("the big house", "the big house", 0), // the same text typed again
            Triple("the big house", "the bug house", 0), // one edit in thirteen characters
            Triple("the big house", "a small cottage by the sea", 26), // another wording
        )
        for ((removed, typed, adds) in table) {
            val s = replaced(removed, typed)
            assertEquals(adds, s.count("rewrites"), "$removed → $typed")
            assertFalse(s.sensor.rewritePending(), "resolved once the replacement is as long as what it replaces")
        }
    }

    @Test
    fun `however to but, then the caret leaves — 7 + 3`() {
        val s = replaced("however", "but")
        assertEquals(0, s.count("rewrites"), "still pending: the replacement is shorter than what it replaces")
        s.move("mouse")
        assertEquals(10, s.count("rewrites"))
    }

    @Test
    fun `a removal nothing replaces is a pure deletion`() {
        val s = replaced("the big house", "")
        s.move("keyboard")
        assertEquals(0, s.count("rewrites"))
        assertFalse(s.sensor.rewritePending())
    }

    @Test
    fun `a removal replaced by a block is dropped — nothing was typed`() {
        for (pasted in listOf<Boolean?>(true, false, null)) {
            val s = replaced("the big house", "")
            s.replace(7, 0, "a small cottage by the sea, in one block", pasted = pasted)
            assertFalse(s.sensor.rewritePending(), "pasted: $pasted")
            s.write(" and more typed after it")
            s.move("mouse")
            assertEquals(0, s.count("rewrites"), "pasted: $pasted")
        }
    }

    @Test
    fun `a round trip counts once`() {
        val s = replaced("sentence one.", "xxxxxxxxxxxxx")
        assertEquals(26, s.count("rewrites"))
        s.backspace(13)
        s.write("sentence one.")
        assertEquals(26, s.count("rewrites"), "putting it back has rewritten nothing")
        s.backspace(13)
        s.write("xxxxxxxxxxxxx")
        assertEquals(26, s.count("rewrites"))
    }

    @Test
    fun `the comparison is an optimal string alignment, on characters`() {
        fun distance(a: String, b: String, limit: Int = a.length + b.length) =
            alignmentDistance(a.codePoints().toArray(), b.codePoints().toArray(), limit)
        assertEquals(0, distance("abc", "abc"))
        assertEquals(1, distance("abcd", "abdc"), "two neighbours swapped are one edit")
        assertEquals(3, distance("kitten", "sitting"))
        assertEquals(3, distance("kitten", "sitting", 2), "past the limit the answer is the limit plus one")
        assertEquals(26, rewrittenChars("the big house", "a small cottage by the sea", "").adds)
    }

    @Test
    fun `typing over a selection removes it and writes the first character in one change`() {
        val s = Bench("Avant. however")
        s.replace(7, 7, "b")
        s.write("ut")
        s.move("mouse")
        assertEquals(10, s.count("rewrites"))
    }

    @Test
    fun `what drops a pending erasure — an undo, a suggestion, an event of several changes, a foreign change`() {
        val drops = mapOf<String, (Bench) -> Unit>(
            "an undo" to { s: Bench -> s.edit(inserted("x"), reason = "undo") },
            "a suggestion" to { s: Bench -> s.edit(inserted(COMPLETION), pasted = false) },
            "several changes" to { s: Bench -> s.edit(listOf(Change("a", "", 0), Change("a", "", 3))) },
            "a foreign change" to { s: Bench -> s.sensor.foreign() },
        )
        for ((name, drop) in drops) {
            val s = replaced("however", "bu")
            assertTrue(s.sensor.rewritePending(), name)
            drop(s)
            assertFalse(s.sensor.rewritePending(), name)
            s.move("mouse", seconds = 1.0)
            assertEquals(0, s.count("rewrites"), name)
        }
    }

    @Test
    fun `sealing a window does not resolve it — it is counted in the window where it resolves`() {
        val s = replaced("however", "but")
        assertEquals(0L, num(block(s.flush()!!.window, "counts")["rewrites"]))
        s.move("mouse")
        s.type("z")
        assertEquals(10L, num(block(s.flush()!!.window, "counts")["rewrites"]))
    }

    @Test
    fun `the file closes with an erasure pending — classified with what there is`() {
        val s = replaced("however", "but")
        assertEquals(10L, num(block(s.flush("close")!!.window, "counts")["rewrites"]))
    }

    @Test
    fun `the key is in every window, the first of a session included`() {
        val s = Bench()
        s.type("a")
        assertEquals(0L, num(block(s.flush()!!.window, "counts")["rewrites"]))
    }

    @Test
    fun `an erasure too long to be held is given up`() {
        val s = Bench("x".repeat(REWRITE_MAX_CHARS + 10))
        s.replace(0, REWRITE_MAX_CHARS + 1, "")
        assertFalse(s.sensor.rewritePending())
    }

    @Test
    fun `nothing of the text is in what leaves`() {
        val s = Bench("un secret")
        s.write("mot de passe")
        s.edit(inserted(FOREIGN))
        val written = Json.write(s.flush()!!.window)
        for (word in listOf("secret", "passe", "errors", "rédigée")) assertFalse(written.contains(word), word)
    }
}
