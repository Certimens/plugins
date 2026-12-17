// The body of tests/fixtures/body.json, replayed.
//
// scenario.json is a sitting written once: typing, a silence, a typo corrected, a pasted
// block, a word rewritten, an accepted completion, an undo, a departure, a block brought back,
// a line of the document put back, the file closed. body.json is the measurement body that
// sitting produces — three windows of one session, caught up after an outage, hence
// `offline` — and it is what the engine's own tests can be fed.
//
// The fixture was produced by replaying the same scenario through the VS Code sensor, the
// reference this one was ported from: this test holds the Kotlin sensor and the body writer to
// the same bytes.

package fr.certimens.jetbrains.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.nio.charset.StandardCharsets

class FixtureTest {
    private fun resource(name: String): String =
        String(FixtureTest::class.java.getResourceAsStream("/$name")!!.readBytes(), StandardCharsets.UTF_8)

    @Test
    fun `the scenario produces the fixture body, byte for byte`() {
        val scenario = Json.parse(resource("scenario.json")).asObject()!!
        var body = scenario["document"] as String
        val start = num(scenario["wall"])
        val mono = num(scenario["mono"])
        var wall = start
        val items = ArrayList<Sealed>()
        val sensor = Sensor(
            scenario["documentId"] as String, scenario["documentName"] as String,
            object : SensorHost {
                override fun text(): String? = body

                override fun flushed(item: Sealed) {
                    items.add(item)
                }

                override fun schedule(delayMs: Int, task: () -> Unit): Any? = null

                override fun cancel(handle: Any?) {}

                override fun newSession(): String = scenario["session"] as String

                override fun monotonic(): Double = (wall - start + mono).toDouble()
            },
        )
        for (entry in scenario["steps"].asList()!!) {
            val step = entry.asObject()!!
            wall += Math.round((step["after"] as Number).toDouble() * 1000)
            when (step["op"]) {
                "change" -> {
                    val changes = step["changes"].asList()!!.map { raw ->
                        val change = raw.asObject()!!
                        val at = num(change["at"]).toInt()
                        val length = num(change["del"]).toInt()
                        val text = change["text"] as String
                        val removed = body.substring(at, at + length)
                        body = body.substring(0, at) + text + body.substring(at + length)
                        Change(text, removed, at)
                    }
                    sensor.change(changes, step["reason"] as? String ?: "", wall, step["pasted"] as? Boolean)
                }
                "move" -> {
                    val offset = num(step["offset"]).toInt()
                    val before = body.substring(0, offset).split("\n")
                    sensor.move(
                        step["kind"] as String, step["selected"] == true, wall,
                        Caret(before.size - 1, before.last().length, offset), step["atEnd"] == true,
                    )
                }
                "blur" -> sensor.blur()
                "focus" -> sensor.focus()
                "flush" -> sensor.flush(step["reason"] as String)
            }
        }

        val client = Client()
        client.now = num(scenario["sent"])
        val queued = items.map { item ->
            linkedMapOf<String, Any?>(
                "documentId" to item.documentId, "documentName" to item.documentName,
                "session" to item.session, "window" to item.window, "offline" to true,
            )
        }
        assertEquals(resource("body.json").trim(), Json.write(client.engine.envelopeOf(queued)))
    }
}
