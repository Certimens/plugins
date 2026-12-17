// What the tests of the core share: a sensor on a document the test edits, with a clock the
// test drives, and an engine client on stores kept in memory.
//
// The cases of SensorTest are deliberately those of the VS Code suite
// (vscode/tests/sensor.test.mjs): a divergence between two implementations of the same rules
// shows up here first.

package fr.certimens.jetbrains.core

/** A sensor, the document it measures, and the two clocks. Timers are inert: a test flushes. */
class Bench(text: String = "du code") : SensorHost {
    var body = text
    var wall = 1_000_000L
    var reads = 0
    var sessions = 0
    var readable = true
    val flushed = ArrayList<Sealed>()
    val sensor = Sensor("jetbrains:abcd1234:src/main.go", "tp-go/src/main.go", this)

    override fun text(): String? {
        reads++
        return if (readable) body else null
    }

    override fun flushed(item: Sealed) {
        flushed.add(item)
    }

    override fun schedule(delayMs: Int, task: () -> Unit): Any? = null

    override fun cancel(handle: Any?) {}

    // A name nothing derives from, and a clock that is not the wall clock's number.
    override fun newSession(): String = "session-" + (++sessions).toString().padStart(14, '0')

    override fun monotonic(): Double = (wall - 400_000).toDouble()

    fun advance(seconds: Double): Long {
        wall += Math.round(seconds * 1000)
        return wall
    }

    /** The changes of one event, handed over as they are: the document is the test's to set. */
    fun edit(changes: List<Change>, seconds: Double = 0.1, reason: String = "", pasted: Boolean? = null) {
        sensor.change(changes, reason, advance(seconds), pasted)
    }

    /** One change that removes `length` units at `at` and puts `inserted` there. */
    fun replace(at: Int, length: Int, inserted: String, seconds: Double = 0.1, pasted: Boolean? = null) {
        val removed = body.substring(at, at + length)
        body = body.substring(0, at) + inserted + body.substring(at + length)
        edit(listOf(Change(inserted, removed, at)), seconds, "", pasted)
    }

    /** Text inserted at the end of the document. */
    fun type(text: String, seconds: Double = 0.1) = replace(body.length, 0, text, seconds)

    /** One letter per change, as a hand types. */
    fun write(text: String, seconds: Double = 0.1) {
        for (letter in text) type(letter.toString(), seconds)
    }

    /** `count` units taken off the end in one change — of a document long enough or not. */
    fun erase(count: Int, seconds: Double = 0.1) {
        if (body.length >= count) {
            replace(body.length - count, count, "", seconds)
        } else {
            edit(listOf(Change("", "x".repeat(count), 0)), seconds)
        }
    }

    fun backspace(count: Int = 1) {
        for (i in 0 until count) erase(1)
    }

    fun move(kind: String, selected: Boolean = false, seconds: Double = 0.5, to: Caret? = null, atEnd: Boolean = false) {
        sensor.move(kind, selected, advance(seconds), to, atEnd)
    }

    fun blur(seconds: Double = 0.1) {
        advance(seconds)
        sensor.blur()
    }

    fun comeBack(seconds: Double = 1.0) {
        advance(seconds)
        sensor.focus()
    }

    fun flush(reason: String = "idle"): Sealed? = sensor.flush(reason)

    val runs: List<List<Any>> get() = sensor.pendingRuns()

    fun count(name: String): Int = sensor.pendingCounts().getValue(name)
}

/** A number of a window, whatever type it was built or parsed as. */
fun num(value: Any?): Long = (value as Number).toLong()

@Suppress("UNCHECKED_CAST")
fun block(window: Map<String, Any?>, name: String): Map<String, Any?> = window[name] as Map<String, Any?>

class MemoryStore : Store {
    val values = HashMap<String, Any?>()

    /** Every value handed to `set`, in order, as the object it was. */
    val written = ArrayList<Pair<String, Any?>>()

    override fun get(key: String): Any? = values[key]

    override fun set(key: String, value: Any?) {
        written.add(key to value)
        if (value == null) values.remove(key) else values[key] = value
    }
}

class MemoryQueue : QueueStore {
    val items = ArrayList<Map<String, Any?>>()

    /** A folder that cannot be read: `load` throws, and what it holds stays where it is. */
    var unreadable = false

    override fun load(): List<Map<String, Any?>> {
        if (unreadable) throw java.io.IOException("unreadable")
        return ArrayList(items)
    }

    override fun append(item: Map<String, Any?>) {
        items.add(item)
    }

    override fun advance(count: Int) {
        for (i in 0 until count) items.removeAt(0)
    }

    override fun rewrite(items: List<Map<String, Any?>>) {
        val next = ArrayList(items)
        this.items.clear()
        this.items.addAll(next)
    }

    override fun clear() {
        items.clear()
    }
}

/** The password store, one entry per name; `token` is the entry `Client` starts signed in with. */
class MemorySecrets : Secrets {
    val entries = HashMap<String, String>()

    /** A store that answers nothing but an error: a locked keyring, an access denied. */
    var refuses = false

    /** The one token held, whatever its name — null when none is. */
    var token: String?
        get() = entries.values.singleOrNull()
        set(value) {
            entries.clear()
            if (value != null) entries[CREDENTIAL] = value
        }

    override fun get(name: String): String? = entries[name]

    override fun set(name: String, token: String) {
        if (refuses) throw IllegalStateException("keyring locked")
        entries[name] = token
    }

    override fun delete(name: String) {
        if (refuses) throw IllegalStateException("keyring locked")
        entries.remove(name)
    }

    companion object {
        const val CREDENTIAL = "credential-of-the-bench"
    }
}

class Request(val method: String, val url: String, val headers: Map<String, String>, val body: String?)

/** The engine, played by the test: every request is kept, and `answer` says what comes back. */
class FakeEngine : Transport {
    val requests = ArrayList<Request>()
    var answer: (Request) -> HttpAnswer = { request ->
        if (request.url.endsWith("/api/documents")) json(201, "{\"id\":\"doc-" + created() + "\"}") else created201()
    }
    private var documents = 0

    private fun created(): Int = ++documents

    override fun send(method: String, url: String, headers: Map<String, String>, body: String?, timeoutMs: Int): HttpAnswer {
        val request = Request(method, url, headers, body)
        requests.add(request)
        return answer(request)
    }

    fun metrics(): List<Request> = requests.filter { it.url.endsWith("/metrics") }

    companion object {
        fun json(status: Int, body: String, retryAfter: String? = null) = HttpAnswer(status, "application/json", retryAfter, body)

        // The metrics 201 is the text "Created", not JSON.
        fun created201() = HttpAnswer(201, "text/plain", null, "Created")
    }
}

/** An engine client signed in, on stores kept in memory, with a clock the test holds. */
class Client(version: String = "1.2.3") {
    val store = MemoryStore()
    val queue = MemoryQueue()
    val secrets = MemorySecrets()
    val network = FakeEngine()
    var now = 2_000_000L
    val engine = Engine(
        EngineHost(
            store, queue, secrets, network, "Certimens-JetBrains/$version (test)", version, "fr",
            hostName = "IntelliJ IDEA", hostVersion = "2024.2.5", os = "linux",
        ) { now },
    )

    init {
        store.set("signedIn", true)
        store.set("credential", MemorySecrets.CREDENTIAL)
        secrets.token = "tok_secret"
    }
}

/** A window as a sensor seals it, short of what a test changes. */
fun sealedWindow(seq: Int, session: String = "session-00000000000001", documentId: String = "jetbrains:abcd1234:a.py"): Sealed {
    val bench = Bench()
    bench.type("a")
    bench.type("b")
    val window = LinkedHashMap(bench.flush()!!.window)
    window["seq"] = seq
    return Sealed(documentId, "tp/a.py", session, window)
}
