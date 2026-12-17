// Certimens — JetBrains plugin, writing sensor (the counterpart of vscode/src/sensor.js, which
// it follows rule for rule and constant for constant).
//
// This file is pure Kotlin: it imports nothing of the IntelliJ Platform, so every rule below is
// exercised by plain JUnit (tests/kotlin). The host (src/ide) translates the platform's events
// into the calls of `Sensor`: a document changed (`change`), the caret or the selection moved
// (`move`), the IDE lost or regained focus (`blur`, `focus`), and the triggers that seal a
// window (`flush`).
//
// Like VS Code, the platform delivers no key: it reports *what changed* in a document — one
// event per edit, carrying the inserted text, and here the removed text too — and *where the
// caret went*. One sensor per measured file: a project is measured file by file, each file
// carrying its own windows, and the host ties each of them to its own engine document.
//
// Same definitions as the VS Code extension:
// - a keystroke is an inserted or erased character (a key with no effect on the text is not
//   seen);
// - flight times are the gaps between two keystroke-sized changes; a block that lands in one
//   shot never enters the sample;
// - a block that lands in one shot is a `paste` run when the host saw a paste or a drop behind
//   it, a `suggest` run when the IDE put it there at the writer's command (an accepted
//   completion, a live template, an intention, an assistant's inline completion, a refactoring)
//   and a `paste` when the host cannot tell: not knowing is not a suggestion;
// - a block the document already held somewhere else is a `self` run instead.
//
// One difference, and it only removes a gap: the platform hands over the text a change removed,
// so `counts.rewrites` needs no copy of the document followed from change to change. The key is
// present in every window.
//
// A window carries what this sensor observed, and nothing that can be worked out from it
// (docs/moteur.md): the ordered runs of gestures, the few classifications only the sensor can
// make, the distribution of the flight times, how far the text moved since the previous
// reading, and its rank in the session with the session's running sums. Numbers and categories
// only: a run never says which characters, and never splits on one.

package fr.certimens.jetbrains.core

// Flush at 200 keystrokes, like every other agent.
const val FLUSH_KEYSTROKES = 200
// Flush after 2 s of inactivity.
const val IDLE_FLUSH_MS = 2000

// What the engine is told about *why* a window was sealed, for each of the triggers that can
// seal one. The wire vocabulary is six words and it is the same for every agent
// (docs/mesures.md); the triggers on the left are this plugin's own. A window must say why it
// closed, so a trigger missing from the table is sealed as `idle`, the word that claims the
// least — `make check` is what keeps one from going missing.
val WIRE_FLUSH_REASONS = mapOf(
    // 2 s without activity: the writer stopped
    "idle" to "idle",
    // FLUSH_KEYSTROKES reached, or the runs are full: the counter stopped, not the writer
    "volume" to "volume",
    // the file was saved mid-burst
    "save" to "save",
    // "send now", pressed by the student
    "manual" to "save",
    // the IDE lost focus (departure counted)
    "blur" to "away",
    // the file was closed, or excluded from the measurement
    "close" to "end",
    // measuring suspended
    "pause" to "end",
    // the student signed out: the session that measured it is over
    "logout" to "end",
    // the IDE is shutting down, or the plugin is being unloaded
    "deactivate" to "end",
)

// Beyond this, the gap between two keystrokes isn't a flight time.
const val FLIGHT_MAX_MS = 800
// The shortest silence between two counted keystrokes that is told as a `gap`. Every one of at
// least this long is, at its real length: the engine reads the duration, nobody here does.
const val GAP_MIN_MS = 1000
// Beyond this a gap adds nothing to the effective time.
const val ACTIVE_GAP_MAX_S = 60
// What a gap longer than the idle delay and shorter than ACTIVE_GAP_MAX_S adds to the effective
// time, whatever its length: the writer was there, and how long they thought is not typing.
const val ACTIVE_GAP_FLAT_MS = 250
// Beyond this, an insertion made in one shot is a block (`paste`, `suggest` or `self`) rather
// than typing — and the characters of a `paste` are what the session's `sum.chars` adds up.
const val INJECTION_MIN_CHARS = 15
// How many characters taken out in an unbroken run stop being a typo and start being a phrase
// the writer decided against.
const val ERASE_RUN_REFORMULATES = 6
// How many moves before writing again count as having gone somewhere.
const val NAV_STEPS_AWAY = 2
// How long after coming back to the IDE an injection still counts as brought back from
// elsewhere.
const val RETURN_WINDOW_MS = 15 * 1000
// What makes removed text **rewritten matter** (`counts.rewrites`, see REWRITTEN MATTER below).
const val REWRITE_MIN_CHARS = 4
const val REWRITE_SAME_SHARE = 0.3
// The most UTF-16 units held of an erasure or of its replacement while it is pending.
const val REWRITE_MAX_CHARS = 2000
// A move that lands within this delay of an edit is the caret following what was just typed,
// not the student navigating: the platform moves the caret after every keystroke.
const val SELECTION_ECHO_MS = 50

// --- What a window is made of ---
// The most runs one window may hold. A window that would need one more is sealed first.
const val TIMELINE_MAX_RUNS = 512
// Lower edges, in milliseconds, of the fourteen bins the flight times are counted in; the last
// one ends at FLIGHT_MAX_MS. The edges are the engine's.
val FLIGHT_BINS_MS = intArrayOf(0, 20, 40, 60, 80, 100, 130, 160, 200, 250, 320, 400, 500, 650)
// How many random bytes name a session: 128 bits, 22 URL-safe characters. Drawn by the host.
const val SESSION_ID_BYTES = 16
// Beyond this many words on either side of a span, what the two sides share is not looked for.
const val TEXT_KEPT_MAX_WORDS = 2000

// The runs made of counted keystrokes: `[kind, n, ms]`. Every other run is `[kind, n]`, and a
// silence is `["gap", ms]`. This sensor writes no keyboard-navigation run: it never sees the
// key that moved the caret (see `move`).
private val KEYSTROKE_RUNS = setOf("type", "erase", "other")
// The runs that are never merged with the one before.
private val SINGLE_RUNS = setOf("paste", "suggest", "self", "gap")
// How many UTF-16 units two readings of the text are compared by at a time (see spanBetween).
private const val SCAN_BLOCK = 1024

// White space as the three JavaScript sensors read it (`\s`): the same set, so that "a block
// holds something" and "a word ends here" mean the same thing in the five agents.
fun isSpace(c: Char): Boolean = when (c) {
    '\t', '\n', '\u000B', '\u000C', '\r', ' ', ' ', ' ', ' ', ' ', ' ', ' ',
    '　', '﻿' -> true
    else -> c in ' '..' '
}

// Whether an insertion that is long enough to be a block also holds something: indentation
// alone, however deep, is not text brought into the document.
fun isBlock(text: CharSequence): Boolean {
    for (i in 0 until text.length) if (!isSpace(text[i])) return true
    return false
}

// How many characters a text holds, in code points. `withBreaks` false leaves line breaks out,
// as they are everywhere else in the product: the engine counts a stored document the same way.
private fun countPoints(text: CharSequence, withBreaks: Boolean): Int {
    var count = 0
    var i = 0
    val length = text.length
    while (i < length) {
        val unit = text[i]
        if (!withBreaks && (unit == '\r' || unit == '\n')) {
            i++
            continue
        }
        if (Character.isHighSurrogate(unit) && i + 1 < length && Character.isLowSurrogate(text[i + 1])) i++
        count++
        i++
    }
    return count
}

fun codePoints(text: CharSequence): Int = countPoints(text, true)

/** The size of a text as every agent counts it: code points, line breaks left out. */
fun chars(text: CharSequence): Int = countPoints(text, false)

// In which bin a value falls, the bins being given by their lower edges.
private fun binOf(value: Double, edges: IntArray): Int {
    var bin = edges.size - 1
    while (bin > 0 && value < edges[bin]) bin--
    return bin
}

// How many values fall in each bin. The order of the values is lost on purpose: a distribution
// says how someone types, never what. Trailing empty bins are not sent.
fun histogram(values: List<Double>, edges: IntArray): List<Int> {
    val bins = IntArray(edges.size)
    for (value in values) bins[binOf(value, edges)]++
    var length = bins.size
    while (length > 0 && bins[length - 1] == 0) length--
    return bins.take(length)
}

private fun twoDecimals(value: Double): Double = Math.round(value * 100.0) / 100.0

fun median(values: List<Double>): Double {
    if (values.isEmpty()) return 0.0
    val sorted = values.sorted()
    val mid = sorted.size / 2
    return if (sorted.size % 2 == 1) sorted[mid] else (sorted[mid - 1] + sorted[mid]) / 2
}

// Median absolute deviation (MAD) of flight times: regularity of the typing rhythm.
fun medianAbsoluteDeviation(values: List<Double>): Double {
    if (values.size < 2) return 0.0
    val med = median(values)
    return median(values.map { Math.abs(it - med) })
}

// The words of a stretch of text, each with the spacing that follows it: `[id, chars, space]`
// three by three, `id` standing for the word (the same word, the same number, in `ids`) and the
// two others for lengths counted the way `chars()` counts. Null past `limit` words.
private fun wordsOf(text: String, ids: HashMap<String, Int>, limit: Int): IntArray? {
    var words = IntArray(48)
    var size = 0
    var i = 0
    val length = text.length
    while (i < length && isSpace(text[i])) i++
    while (i < length) {
        val start = i
        while (i < length && !isSpace(text[i])) i++
        val wordEnd = i
        while (i < length && isSpace(text[i])) i++
        if (size >= limit * 3) return null
        val word = text.substring(start, wordEnd)
        var id = ids[word]
        if (id == null) {
            id = ids.size
            ids[word] = id
        }
        if (size + 3 > words.size) words = words.copyOf(words.size * 2)
        words[size++] = id
        words[size++] = codePoints(word)
        words[size++] = chars(text.subSequence(wordEnd, i))
    }
    return words.copyOf(size)
}

/**
 * Of what a span inserted, how many characters were already in what it removed, in the same
 * order: the heaviest sequence of words the two sides share, each word weighing its characters
 * and the spacing that follows it on both sides.
 *
 * A span is a hull — two edits far apart make one span, and everything untouched between them
 * is in `removed` and in `inserted` alike. Words are compared, never kept: the numbers standing
 * for them live for the length of this call, and what leaves is one length.
 *
 * The cost is the product of the two word counts, hence the bound; null when it is passed.
 */
fun keptBetween(removed: String, inserted: String): Int? {
    if (removed.isEmpty() || inserted.isEmpty()) return 0
    val ids = HashMap<String, Int>()
    val before = wordsOf(removed, ids, TEXT_KEPT_MAX_WORDS) ?: return null
    val after = wordsOf(inserted, ids, TEXT_KEPT_MAX_WORDS) ?: return null
    val columns = after.size / 3
    var previous = IntArray(columns + 1)
    var current = IntArray(columns + 1)
    var i = 0
    while (i < before.size) {
        val id = before[i]
        for (j in 0 until columns) {
            var best = if (previous[j + 1] > current[j]) previous[j + 1] else current[j]
            if (after[j * 3] == id) {
                val together = previous[j] + before[i + 1] + Math.min(before[i + 2], after[j * 3 + 2])
                if (together > best) best = together
            }
            current[j + 1] = best
        }
        val swap = previous
        previous = current
        current = swap
        i += 3
    }
    return previous[columns]
}

/** How far a text moved between two readings; `kept` is null when it was not computed. */
class Span(val at: Int, val cut: Int, val add: Int, val kept: Int?)

/**
 * The longest prefix and the longest suffix two readings share, and what lies between the two
 * on each side. Lengths, in the unit `chars()` counts in — so that the volume of one reading is
 * the volume of the other, less `cut`, plus `add`, exactly. `volume` is that of `after`.
 *
 * Neither cut may fall inside a surrogate pair: the two halves would then be counted once each
 * and the sum would be one too many.
 */
fun spanBetween(before: String, after: String, volume: Int): Span {
    if (before == after) return Span(volume, 0, 0, 0)
    val shortest = Math.min(before.length, after.length)
    // Block by block first, then unit by unit inside the block where the two part: this runs
    // at every sealed window, on the whole file.
    var head = 0
    while (head + SCAN_BLOCK <= shortest && before.regionMatches(head, after, head, SCAN_BLOCK)) head += SCAN_BLOCK
    while (head < shortest && before[head] == after[head]) head++
    if (head > 0 && Character.isHighSurrogate(before[head - 1])) head--
    val room = shortest - head
    var tail = 0
    while (tail + SCAN_BLOCK <= room &&
        before.regionMatches(before.length - tail - SCAN_BLOCK, after, after.length - tail - SCAN_BLOCK, SCAN_BLOCK)
    ) tail += SCAN_BLOCK
    while (tail < room && before[before.length - 1 - tail] == after[after.length - 1 - tail]) tail++
    if (tail > 0 && Character.isLowSurrogate(after[after.length - tail])) tail--
    val gone = before.substring(head, before.length - tail)
    val come = after.substring(head, after.length - tail)
    val add = chars(come)
    // Only the shorter of the two shared ends is counted; the other is what is left of the
    // volume. Someone writing at the end of a long file pays for a few characters, not the file.
    val at = if (head <= tail) chars(after.subSequence(0, head))
    else volume - add - chars(after.subSequence(after.length - tail, after.length))
    return Span(at, chars(gone), add, keptBetween(gone, come))
}

// --- REWRITTEN MATTER ---
// `counts.rewrites`: how many characters of the text were removed and **replaced by different
// text, typed**. Somebody composing rewrites as they go; somebody copying a text out only
// corrects it, and what they erase comes back as it was. The same rule, and the same three
// functions, as the browser and VS Code sensors.
//
// The characters of a text as this rule counts and compares them: code points, line breaks
// left out, exactly as `chars` counts them.
private fun letters(text: String): IntArray {
    val points = IntArray(text.length)
    var size = 0
    var i = 0
    while (i < text.length) {
        val point = text.codePointAt(i)
        i += Character.charCount(point)
        if (point == '\r'.code || point == '\n'.code) continue
        points[size++] = point
    }
    return points.copyOf(size)
}

/**
 * The optimal-string-alignment distance between two lists of characters: insertions, deletions,
 * substitutions and transpositions of two neighbours, each worth one. Only whether it stays
 * within `limit` is ever asked, so only the cells that can are computed — a band `limit` wide
 * on either side of the diagonal — and the answer is `limit + 1` as soon as a whole row is
 * beyond it. Three rows are kept, whatever the lengths.
 */
fun alignmentDistance(a: IntArray, b: IntArray, limit: Int = a.size + b.size): Int {
    val far = limit + 1
    if (Math.abs(a.size - b.size) > limit) return far
    var before = IntArray(b.size + 2)
    var previous = IntArray(b.size + 2)
    var current = IntArray(b.size + 2)
    for (j in 0..b.size) previous[j] = Math.min(j, far)
    for (i in 1..a.size) {
        val low = Math.max(1, i - limit)
        val high = Math.min(b.size, i + limit)
        current[low - 1] = if (low == 1) Math.min(i, far) else far
        var least = current[low - 1]
        for (j in low..high) {
            var best = previous[j - 1] + (if (a[i - 1] == b[j - 1]) 0 else 1)
            if (previous[j] + 1 < best) best = previous[j] + 1
            if (current[j - 1] + 1 < best) best = current[j - 1] + 1
            if (i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] && before[j - 2] + 1 < best) {
                best = before[j - 2] + 1
            }
            if (best > far) best = far
            current[j] = best
            if (best < least) least = best
        }
        // What the next row reads past this one's band is beyond the limit.
        if (high < b.size) current[high + 1] = far
        if (least > limit) return far
        val swap = before
        before = previous
        previous = current
        current = swap
    }
    return previous[b.size]
}

// Whether `typed` is `removed` typed again, a typo aside: the replacement, cut to the size of
// what it replaces, against as much of the removed text.
private fun sameText(typed: IntArray, removed: IntArray): Boolean {
    val head = typed.copyOf(Math.min(typed.size, removed.size))
    val reference = removed.copyOf(head.size)
    val limit = Math.max(1, Math.floor(REWRITE_SAME_SHARE * head.size).toInt())
    return alignmentDistance(head, reference, limit) <= limit
}

/** What one replacement adds to `counts.rewrites`, and whether it was another wording at all. */
class Rewritten(val adds: Int, val differs: Boolean)

// Nothing for a small erasure, for one nothing was typed over, for the same text typed again
// and for a round trip — the replacement being the text the previous counted one removed.
// Otherwise what was removed, plus its replacement up to that size.
fun rewrittenChars(removedText: String, typedText: String, lastText: String): Rewritten {
    val removed = letters(removedText)
    val typed = letters(typedText)
    if (removed.size < REWRITE_MIN_CHARS || typed.isEmpty() || sameText(typed, removed)) return Rewritten(0, false)
    if (lastText.isNotEmpty() && sameText(typed, letters(lastText))) return Rewritten(0, true)
    return Rewritten(removed.size + Math.min(typed.size, removed.size), true)
}

/**
 * One edit of the document, reduced to what a rule needs: what was inserted, what it replaced
 * and where (`offset`, in UTF-16 units, as the platform counts). The removed text is read by
 * the rewritten-matter rule alone, compared in memory and dropped.
 */
class Change(val text: String, val removed: String, val offset: Int)

/** Where the primary caret is: its line and column, and its offset in the document. */
class Caret(val line: Int, val character: Int, val offset: Int)

/** What the queue holds: a sealed window, the session it belongs to, and the file it measured. */
class Sealed(val documentId: String, val documentName: String, val session: String, val window: Map<String, Any?>)

/**
 * What the IDE provides to one sensor. `text()` returns the document's current text, or null
 * when it cannot be read: it is read when a block arrives in one shot — it is what tells a
 * duplication of the document from an import into it — and that reading is searched and
 * dropped within the call. It is read again when a window is sealed: that reading is kept in
 * memory until the next window replaces it, for the one purpose of measuring how far the text
 * moved in between. It is never written anywhere and never sent, and it is released when the
 * session ends.
 */
interface SensorHost {
    fun text(): String?

    /** A finished window, ready for the queue. */
    fun flushed(item: Sealed)

    /** The host's timers, so a test can drive the idle flush. */
    fun schedule(delayMs: Int, task: () -> Unit): Any?

    fun cancel(handle: Any?)

    /** A fresh random identifier: SESSION_ID_BYTES bytes, URL-safe, derived from nothing. */
    fun newSession(): String

    /** A reading in milliseconds of a clock that never goes back. */
    fun monotonic(): Double
}

// A run of gestures: `n` of `kind`, from `at` to `end` for keystrokes; `ms` for a silence.
private class Run(val kind: String, var n: Int = 0, var at: Double = 0.0, var end: Double = 0.0, val ms: Long = 0)

private class Measure {
    // The wall clock at the first activity: what dates the window, and nothing else.
    var start: Long? = null

    // The first and the last activity on the monotonic clock: what the window lasts.
    var monoStart = 0.0
    var monoLast = 0.0
    val runs = ArrayList<Run>()
    var activeMs = 0.0

    // What the session's sums add up, counted where the runs they come from are written.
    var keystrokes = 0
    var pastes = 0
    var injectedChars = 0

    // The `suggest` runs: in no sum, and counted only so that a window holding nothing else is
    // still worth sealing.
    var suggestions = 0

    // What only the sensor can classify (`counts`).
    var corrections = 0
    var reformulations = 0
    var navigation = 0
    var macroRevisions = 0
    var injectedCharsAfterReturn = 0
    var focusLosses = 0
    var keystrokesAfterReturn = 0
    var rewrites = 0
    val flights = ArrayList<Double>()
}

// The erasure waiting for its replacement: `removed`, what went, `typed`, what was typed in its
// place, which stands at `at` in the document.
private class Pending(var at: Int, var removed: String, var typed: String)

// The previous reading of the text and the window that carried it.
private class Reading(val body: String, val seq: Int)

// Whether a keyboard move went one character along the line, or one line up or down — where an
// arrow goes — rather than further. Without both positions nothing can be said, and a nudge is
// the reading that charges nothing.
private fun isNudge(from: Caret?, to: Caret?): Boolean {
    if (from == null || to == null) return true
    val lines = Math.abs(to.line - from.line)
    return lines == 1 || (lines == 0 && Math.abs(to.character - from.character) == 1)
}

/**
 * One file's measurement. It knows nothing of the IDE: the host translates events into the
 * calls below, which is what keeps the rules testable without one. Every call is made on one
 * thread (the IDE's event thread).
 *
 * `documentId` / `documentName` identify the file for the engine — a project-relative path,
 * never an absolute one: it would carry the student's account name.
 */
class Sensor(val documentId: String, val documentName: String, private val host: SensorHost) {
    // The session: one stretch of measuring this file, from the first activity after the sensor
    // was created — or after measuring was suspended or signed out of — until the next such
    // end. Its windows are numbered from 0 in the order they are sealed, and the sums run over
    // all of them, including the ones that never reach the engine.
    private var session: String? = null
    private var sessionZero = 0.0
    private var seq = 0
    private var sumKeys = 0L
    private var sumChars = 0L
    private var sumPastes = 0L

    // Kept in memory only, replaced at each sealed window, released with the session.
    private var reading: Reading? = null

    private var measure = Measure()

    // Whether the event being handled has already fed the rhythm (see `change`).
    private var flightTracked = false

    // The wall instant of the event being handled: it dates a window, and measures nothing.
    private var wall = 0L

    // Two instants, for two rules, both on the monotonic clock. The last keystroke-sized change
    // is what a flight time is measured from; the last counted keystroke of any kind is what a
    // silence is measured from.
    private var lastFlightTime: Double? = null
    private var lastKeystrokeTime: Double? = null
    private var lastActivityTime: Double? = null
    private var lastChangeTime: Double? = null

    // How far the writer has travelled since they last changed the text (see NAV_STEPS_AWAY).
    private var navSteps = 0

    // Where the caret was last seen, so that a keyboard move can be measured.
    private var caret: Caret? = null

    // Characters taken out in an unbroken run of erasing, and whether that run has already been
    // read as a reformulation.
    private var eraseRun = 0
    private var eraseRunReformulated = false

    // Scope of the selection a keystroke would replace: "all" for a block (mouse drag,
    // select-all), "range" for a targeted span (Shift+navigation), null for none.
    private var selectionScope: String? = null

    // The IDE was left (a counted focus loss), then came back.
    private var away = false
    private var lastReturnTime: Double? = null
    private var idleTimer: Any? = null

    // REWRITTEN MATTER: the pending erasure, and the removal last counted (or last put back),
    // for the round-trip rule — the one thing kept past a comparison.
    private var rewrite: Pending? = null
    private var lastRewritten = ""

    // --- 1. CLOCKS ---
    // **Every duration is measured on the monotonic clock.** The wall clock only dates a window
    // (`at`). Each event is given by the host with the wall instant it happened at; this notes
    // it and answers the monotonic instant everything below calls `now`.
    private fun tick(wallMs: Long): Double {
        wall = wallMs
        return host.monotonic()
    }

    // --- 1b. WINDOW ---
    // Any activity opens the window if needed, pushes back its end and restarts the idle timer.
    private fun markActivity(now: Double) {
        if (session == null) startSession(now)
        if (measure.start == null) {
            measure.start = wall
            measure.monoStart = now
        }
        measure.monoLast = now
        host.cancel(idleTimer)
        idleTimer = host.schedule(IDLE_FLUSH_MS) { flush("idle") }
    }

    // Effective time: the real gap up to the idle delay, a flat ACTIVE_GAP_FLAT_MS if
    // < ACTIVE_GAP_MAX_S, nothing beyond.
    private fun trackActiveTime(now: Double) {
        val last = lastActivityTime
        if (last != null) {
            val gap = now - last
            if (gap <= IDLE_FLUSH_MS) measure.activeMs += gap
            else if (gap < ACTIVE_GAP_MAX_S * 1000) measure.activeMs += ACTIVE_GAP_FLAT_MS.toDouble()
        }
        lastActivityTime = now
    }

    // What makes a window worth sealing: a keystroke or a block. Moves alone do not.
    private fun hasActivity(): Boolean = measure.keystrokes > 0 || measure.pastes > 0 || measure.suggestions > 0

    // A keystroke-sized change feeds the typing rhythm; a block never does.
    private fun trackFlight(now: Double) {
        if (flightTracked) return
        flightTracked = true
        val last = lastFlightTime
        if (last != null) {
            val flight = now - last
            if (flight < FLIGHT_MAX_MS) measure.flights.add(flight)
        }
        lastFlightTime = now
    }

    // `n` counted keystrokes of one `kind`. Every keystroke passes through here and nowhere
    // else: the runs the engine adds the keystrokes up from, the session's `sum.keys`, and the
    // silences are all written by this one function. A silence of GAP_MIN_MS or more since the
    // previous counted keystroke is told first, so a `gap` precedes the keystroke that ends it.
    // Whether the keystroke lands in the seconds after coming back to the IDE is noted here
    // too (`back_keys`).
    private fun countKeystrokes(n: Int, now: Double, kind: String) {
        val last = lastKeystrokeTime
        if (last != null) {
            val silence = Math.round(now - last)
            if (silence >= GAP_MIN_MS) gap(silence, now)
        }
        lastKeystrokeTime = now
        run(kind, n, now)
        measure.keystrokes += n
        val back = lastReturnTime
        if (back != null && now - back < RETURN_WINDOW_MS) measure.keystrokesAfterReturn += n
    }

    // --- 2. RUNS ---
    // `n` more gestures of `kind`, at `now`: they extend the run in progress when it is of the
    // same kind, and open a new one otherwise. A run is only ever closed by a gesture of
    // another kind or by a silence — never by what was typed.
    private fun run(kind: String, n: Int, now: Double) {
        val timed = kind in KEYSTROKE_RUNS
        val last = measure.runs.lastOrNull()
        if (last != null && last.kind == kind && kind !in SINGLE_RUNS) {
            last.n += n
            if (timed) last.end = now
            return
        }
        makeRoom(now, 1)
        measure.runs.add(Run(kind, n, now, now))
    }

    // A silence of `ms` that ends at `now`, where the keystroke that ends it is counted. The
    // one silence that began before the window did goes to the head of the runs, where the
    // engine reads it apart, even when a click or a block opened the window first.
    private fun gap(ms: Long, now: Double) {
        // Room for two: a silence is never sealed apart from the keystroke that ends it.
        makeRoom(now, 2)
        val silence = Run("gap", ms = ms)
        if (now - ms < measure.monoStart) measure.runs.add(0, silence) else measure.runs.add(silence)
    }

    // The window holds as many runs as one may: it is sealed where it stands and the gesture
    // opens the next one, exactly as at FLUSH_KEYSTROKES.
    private fun makeRoom(now: Double, needed: Int) {
        if (measure.runs.size + needed <= TIMELINE_MAX_RUNS) return
        flush("volume", true)
        markActivity(now)
    }

    // --- 3. SESSION ---
    private fun startSession(now: Double) {
        session = host.newSession()
        sessionZero = now
        seq = 0
        sumKeys = 0
        sumChars = 0
        sumPastes = 0
        reading = null
        // A silence never crosses a session, and neither does a flight time.
        lastFlightTime = null
        lastKeystrokeTime = null
    }

    // Measuring stopped: what follows belongs to another session. The reading of the text is
    // released here, and so is everything a gesture left pending for the next one to read.
    private fun endSession() {
        session = null
        reading = null
        measure = Measure()
        navSteps = 0
        selectionScope = null
        endEraseRun()
        away = false
        lastReturnTime = null
        lastChangeTime = null
        lastActivityTime = null
        rewrite = null
        lastRewritten = ""
    }

    /**
     * The IDE came back to the front with another file in it: this one was left, and is not
     * what the student returned to.
     */
    fun forgetDeparture() {
        away = false
    }

    // The `text` block of the window being sealed: the size of the document as it stands, and
    // how far it moved since the previous sealed window. One reading, kept until the next
    // window replaces it. The size alone for the first window of a session; null when nothing
    // could be read, in which case the window says nothing of the text rather than a zero.
    private fun read(seq: Int): Map<String, Any?>? {
        val text = host.text() ?: return null
        val len = chars(text)
        val previous = reading
        reading = Reading(text, seq)
        val block = LinkedHashMap<String, Any?>()
        block["len"] = len
        if (previous == null) return block
        val span = spanBetween(previous.body, text, len)
        block["since"] = previous.seq
        block["at"] = span.at
        block["cut"] = span.cut
        block["add"] = span.add
        // Optional, and last: absent when the comparison was too large to be made.
        if (span.kept != null) block["kept"] = span.kept
        return block
    }

    // --- 4. EDITOR EVENTS ---
    /**
     * The document changed. `changes` are the edits of one gesture, in the order the platform
     * applied them.
     *
     * `reason` is "undo", "redo" or "". An undo is counted as the correction it is and its
     * changes are *not* replayed: counting the restored text would make one undo weigh a whole
     * paragraph.
     *
     * `pasted` is what the host knows of the gesture behind a block: `true` when it saw a paste
     * or a drop, `false` when the IDE made the change at the writer's command without one,
     * `null` when it cannot tell. Only a block reads it: `false` makes it a `suggest`, the two
     * others a `paste`. A keystroke-sized insertion is typing whatever it says.
     */
    fun change(changes: List<Change>, reason: String, wallMs: Long, pasted: Boolean? = null) {
        val now = tick(wallMs)
        markActivity(now)
        trackActiveTime(now)
        lastChangeTime = now

        if (reason == "undo" || reason == "redo") {
            // One keystroke that neither inserts nor erases a character of its own. The undo is
            // then named for what it is; a redo counts the same keystroke and is not named.
            countKeystrokes(1, now, "other")
            if (reason == "undo") run("undo", 1, now)
            measure.corrections++
            selectionScope = null
            navSteps = 0
            endEraseRun()
            // What an undo or a redo puts back was not typed.
            rewrite = null
            afterEdit()
            return
        }

        // Which of the blocks this event brings the document already held, answered once for
        // the whole event.
        val duplicated = duplicatesInDocument(changes)
        // One gesture, one instant: an event that carries several changes feeds the rhythm once.
        flightTracked = false

        // REWRITTEN MATTER, before anything is counted. One gesture at several places (several
        // carets, a bracket closed with the one being typed) is not one replacement: nothing is
        // counted for it, and what was pending is dropped.
        if (changes.size == 1) {
            val inserted = changes[0].text
            trackRewrite(changes[0], !(chars(inserted) > INJECTION_MIN_CHARS && isBlock(inserted)))
        } else {
            rewrite = null
        }

        for (change in changes) {
            val deleted = change.removed.length
            val insertedChars = chars(change.text)
            if (deleted == 0 && change.text.isEmpty()) continue
            // A block is text, not room for it: a line break followed by its indentation is
            // what Enter inserts four levels deep, and it is a keystroke however wide.
            val block = insertedChars > INJECTION_MIN_CHARS && isBlock(change.text)
            // WHAT A BLOCK IS. The document's own text put back is a `self`, whoever posted it.
            // Otherwise the host says what it saw: a paste, or not knowing, is a `paste`; the
            // IDE's own doing is a `suggest`.
            val suggested = block && pasted == false && change.text !in duplicated

            if (change.text.isNotEmpty()) {
                if (suggested) {
                    // One `suggest` run per block, never merged. Neither a keystroke nor a
                    // paste: nothing in any sum, no flight time, no silence ended.
                    run("suggest", insertedChars, now)
                    measure.suggestions++
                } else if (block && change.text in duplicated) {
                    // The document's own text, put back into it: one keystroke for the block —
                    // only when it does not replace something the erase below already scores —
                    // and a `self` run of its size, never a `paste`.
                    if (deleted == 0) countKeystrokes(1, now, "other")
                    run("self", insertedChars, now)
                } else if (block) {
                    // The run first: writing it may seal a full window, and the block is then
                    // counted in the window that holds its run.
                    run("paste", insertedChars, now)
                    measure.pastes++
                    measure.injectedChars += insertedChars
                    val back = lastReturnTime
                    if (back != null && now - back < RETURN_WINDOW_MS) measure.injectedCharsAfterReturn += insertedChars
                } else {
                    trackFlight(now)
                    // Room without text is one key whatever its width: Enter four levels deep,
                    // or Tab written as spaces.
                    countKeystrokes(if (isBlock(change.text)) insertedChars else 1, now, "type")
                    // Writing again after travelling back through the text is a reformulation
                    // even when nothing was erased first. An edit that also deletes is judged by
                    // `erase` instead, so replacing a span is never charged twice.
                    if (deleted == 0 && navSteps >= NAV_STEPS_AWAY) measure.reformulations++
                }
                // Whatever was inserted ends the run, and — unless the same change also
                // deletes, in which case `erase` below is what spends it — the trip.
                endEraseRun()
                if (deleted == 0) navSteps = 0
            }

            if (deleted > 0 && suggested) {
                // What an accepted suggestion replaces is the IDE's doing too: the prefix a
                // completion takes back to write the whole word. Nothing is counted; the trip
                // and the selection are spent all the same.
                navSteps = 0
                selectionScope = null
            } else if (deleted > 0) {
                erase(deleted, now)
            }
        }
        afterEdit()
    }

    // --- 4b. REWRITTEN MATTER ---
    /**
     * The document was changed by something that is not the student writing in it — a file
     * reloaded from disk, a symbol renamed from another file. Nothing is counted, and an
     * erasure that was pending is dropped: where it stood is no longer known.
     */
    fun foreign() {
        rewrite = null
    }

    // What one change says of the pending erasure. `typed` is whether what it inserts was typed.
    //
    // An erasure is one contiguous removal: a change that removes text next to the pending one
    // extends it, in document order — before it (Backspace) or after it (Delete) — and one that
    // removes the end of the replacement shortens the replacement. Text typed right after the
    // replacement extends the replacement; typed anywhere else, or a removal anywhere else, the
    // pending erasure is resolved first. Text that was not typed drops it.
    private fun trackRewrite(change: Change, typed: Boolean) {
        val at = change.offset
        val length = change.removed.length
        val text = change.text
        if (at < 0) {
            rewrite = null
            return
        }
        if (text.isNotEmpty() && !typed) {
            rewrite = null
            return
        }
        if (length > 0) {
            val removed = change.removed
            val pending = rewrite
            val end = if (pending != null) pending.at + pending.typed.length else -1
            if (pending != null && at + length == end && at >= pending.at) {
                pending.typed = pending.typed.substring(0, at - pending.at)
            } else if (pending != null && at + length == end) {
                // Through the whole replacement and on into the text before it.
                pending.removed = removed.substring(0, pending.at - at) + pending.removed
                pending.typed = ""
                pending.at = at
            } else if (pending != null && at == end) {
                pending.removed += removed
            } else {
                resolveRewrite()
                rewrite = Pending(at, removed, "")
            }
        }
        if (text.isNotEmpty()) {
            val pending = rewrite
            if (pending != null && at == pending.at + pending.typed.length) pending.typed += text
            else resolveRewrite()
        }
        val left = rewrite ?: return
        if (left.removed.length > REWRITE_MAX_CHARS || left.typed.length > REWRITE_MAX_CHARS) rewrite = null
        else if (left.typed.isNotEmpty() && chars(left.typed) >= chars(left.removed)) resolveRewrite()
    }

    // The pending erasure, classified with what there is and counted in the window in progress.
    private fun resolveRewrite() {
        val pending = rewrite ?: return
        rewrite = null
        val result = rewrittenChars(pending.removed, pending.typed, lastRewritten)
        measure.rewrites += result.adds
        // What the next replacement is compared with: the text this one took out.
        if (result.differs) lastRewritten = pending.removed
    }

    // Which of the blocks this event inserts were already somewhere in the document? The test
    // is exact rather than fingerprinted: a duplication is a copy. The whole event is answered
    // at once, and each distinct block only once; the occurrences the event itself brought
    // cannot excuse it — the document has to hold **one more**. The document is read as it
    // stands after the change, searched, and dropped inside this call.
    private fun duplicatesInDocument(changes: List<Change>): Set<String> {
        var brought: HashMap<String, Int>? = null
        for (change in changes) {
            if (chars(change.text) <= INJECTION_MIN_CHARS || !isBlock(change.text)) continue
            val map = brought ?: HashMap<String, Int>().also { brought = it }
            map[change.text] = (map[change.text] ?: 0) + 1
        }
        val blocks = brought ?: return emptySet()
        val body = host.text()
        if (body.isNullOrEmpty()) return emptySet()
        val duplicated = HashSet<String>()
        for ((text, count) in blocks) {
            var found = 0
            var at = body.indexOf(text)
            while (at != -1) {
                if (++found > count) {
                    duplicated.add(text)
                    break
                }
                at = body.indexOf(text, at + 1)
            }
        }
        return duplicated
    }

    // A deletion of `deleted` units, scored by what it spans and by what preceded it.
    private fun erase(deleted: Int, now: Double) {
        val block = selectionScope == "all" || deleted > INJECTION_MIN_CHARS
        val count = if (block) 1 else Math.max(deleted, 1)
        if (count == 1) trackFlight(now)
        countKeystrokes(count, now, "erase")

        if (block) {
            measure.macroRevisions++
            endEraseRun()
        } else if (selectionScope == "range" || navSteps > 0) {
            // The trip is spent on this one deletion, and so is the run: what follows is being
            // erased on the spot and reads as an immediate correction again.
            measure.reformulations++
            endEraseRun()
        } else if (extendEraseRun(count)) {
            // **One gesture, one revision**: the run is read once.
            measure.reformulations++
        } else if (!eraseRunReformulated) {
            measure.corrections += count
        }

        // The move is spent on this deletion.
        selectionScope = null
        navSteps = 0
    }

    // `count` more characters out of the run. True the one time the run crosses
    // ERASE_RUN_REFORMULATES.
    private fun extendEraseRun(count: Int): Boolean {
        eraseRun += count
        if (eraseRun < ERASE_RUN_REFORMULATES || eraseRunReformulated) return false
        eraseRunReformulated = true
        return true
    }

    // Anything that is not an erase ends the run.
    private fun endEraseRun() {
        eraseRun = 0
        eraseRunReformulated = false
    }

    private fun afterEdit() {
        if (measure.keystrokes >= FLUSH_KEYSTROKES) flush("volume")
    }

    /**
     * The caret or the selection moved. `kind` is "keyboard", "mouse" or "command", `selected`
     * whether the selection it leaves is non-empty, `caret` where the primary caret now is,
     * `atEnd` whether the move left the caret at the end of the text.
     *
     * A move that immediately follows an edit is the caret trailing the text that was just
     * typed, not a navigation.
     */
    fun move(kind: String, selected: Boolean, wallMs: Long, caret: Caret? = null, atEnd: Boolean = false) {
        val now = tick(wallMs)
        // The caret is remembered even when the move is not counted.
        val from = this.caret
        if (caret != null) this.caret = caret
        val changed = lastChangeTime
        if (changed != null && now - changed <= SELECTION_ECHO_MS) return
        // The caret left the place of a pending erasure: its replacement is what was typed. A
        // move that leaves it right after that replacement has gone nowhere.
        val pending = rewrite
        if (pending == null || selected || caret == null || caret.offset != pending.at + pending.typed.length) {
            resolveRewrite()
        }
        markActivity(now)
        trackActiveTime(now)

        // A move the mouse made is a click in the document. A move the keyboard made is a
        // `move`: the platform never delivers the key as a keystroke here, only where the caret
        // went. A move a command made (go to declaration, find) is neither, and is not written.
        if (kind == "mouse") run("click", 1, now)
        else if (kind == "keyboard") run("move", 1, now)
        // **A move that leaves the caret at the end of the text is not a trip back through
        // it**: no jump is counted, and nothing typed next is a reformulation. Selecting from
        // there back up is another matter, and is counted.
        if (atEnd && !selected) {
            navSteps = 0
            selectionScope = null
            return
        }
        // Counted after its run is written, so that a move which seals a full window is a jump
        // of the window that holds it.
        measure.navigation++
        // A click or a command is a trip. A keyboard move is a nudge when it went where an
        // arrow goes, and a jump otherwise: the distance is what tells them apart.
        navSteps += if (kind == "keyboard" && isNudge(from, caret)) 1 else NAV_STEPS_AWAY
        // Select-all arrives as a command, a drag as a pointer move: both span a block.
        // Shift+arrow is a keyboard move over a targeted span.
        selectionScope = if (!selected) null else if (kind == "keyboard") "range" else "all"
    }

    /**
     * The IDE lost focus: the student left the editor. Leaving takes no timestamp: it is not an
     * activity, so the window still ends at the last real one.
     */
    fun blur() {
        // Focus went elsewhere: a pending erasure is resolved where it stands.
        resolveRewrite()
        // Never written in during this session: there is nothing here to have left.
        if (session == null) return
        // Counted whether or not a window is open: the count waits in the next window.
        if (!away) measure.focusLosses++
        away = true
        if (hasActivity()) flush("blur")
    }

    /**
     * Back in the IDE after having left it. Nothing is counted here and no window is opened:
     * the return only dates what follows it, and only a departure that was counted opens one.
     */
    fun focus() {
        if (!away) return
        away = false
        lastReturnTime = host.monotonic()
    }

    // --- 5. FLUSH ---
    /**
     * Seals the window in progress and hands it over, in the shape it leaves in. `force` seals
     * a window that holds runs but neither a keystroke nor a block (see makeRoom).
     */
    fun flush(reason: String, force: Boolean = false): Sealed? {
        host.cancel(idleTimer)
        lastActivityTime = null
        val why = WIRE_FLUSH_REASONS[reason] ?: "idle"
        // Only these triggers mean measuring stopped, and with it the session.
        val ends = why == "end"
        // An erasure still pending crosses a sealed window and is counted where it resolves —
        // unless measuring stops or the file is closed, which is where it resolves.
        if (ends) resolveRewrite()
        val done = measure
        val start = done.start
        if (start == null || (!force && !hasActivity())) {
            // Moves alone: their runs and their counts carry over to the next window, but not
            // their time, otherwise the window would swallow the inactivity that follows.
            measure.start = null
            if (ends) endSession()
            return null
        }
        measure = Measure()

        // Numbered and added to the session's sums here, in the one operation that seals the
        // window — not where it is sent.
        val number = seq++
        sumKeys += done.keystrokes
        sumChars += done.injectedChars
        sumPastes += done.pastes

        // The key order is the contract's. `at` is the wall clock at the first activity; `mono`
        // is the same instant on the clock that never goes back, counted from the start of the
        // session, and `ms` runs to the last activity on that clock — a second at least.
        val window = LinkedHashMap<String, Any?>()
        window["seq"] = number
        window["at"] = start
        window["mono"] = Math.round(done.monoStart - sessionZero)
        val lasted = Math.max(Math.round(done.monoLast - done.monoStart), 1000L)
        window["ms"] = lasted
        window["why"] = why
        // Never more than the window lasted: moves carried over from a window that was not
        // sealed bring their effective time with them, and not the time they were made in.
        window["active"] = Math.min(Math.round(done.activeMs), lasted)
        window["runs"] = done.runs.map { run ->
            if (run.kind == "gap") listOf<Any>("gap", run.ms)
            else if (run.kind !in KEYSTROKE_RUNS) listOf<Any>(run.kind, run.n)
            else listOf<Any>(run.kind, run.n, Math.max(0L, Math.round(run.end - run.at)))
        }
        val counts = LinkedHashMap<String, Any?>()
        counts["corrections"] = done.corrections
        counts["reformulations"] = done.reformulations
        counts["revisions"] = done.macroRevisions
        counts["jumps"] = done.navigation
        counts["exits"] = done.focusLosses
        counts["back_keys"] = done.keystrokesAfterReturn
        counts["back_chars"] = done.injectedCharsAfterReturn
        // The platform hands over what a change removed: the key is in every window.
        counts["rewrites"] = done.rewrites
        window["counts"] = counts
        // Without at least two flight times the rhythm isn't measurable: nothing is sent rather
        // than a 0 that would skew the average. No key is seen, so no release: no dwell block.
        if (done.flights.size >= 2) {
            val flight = LinkedHashMap<String, Any?>()
            flight["med"] = twoDecimals(median(done.flights))
            flight["mad"] = twoDecimals(medianAbsoluteDeviation(done.flights))
            flight["bins"] = histogram(done.flights, FLIGHT_BINS_MS)
            window["flight"] = flight
        }
        val text = read(number)
        if (text != null) window["text"] = text
        val sum = LinkedHashMap<String, Any?>()
        sum["keys"] = sumKeys
        sum["chars"] = sumChars
        sum["pastes"] = sumPastes
        window["sum"] = sum

        val item = Sealed(documentId, documentName, session ?: "", window)
        if (ends) endSession()
        host.flushed(item)
        return item
    }

    // --- What the tests read ---
    /** The runs of the window in progress, as they would leave, durations left out. */
    fun pendingRuns(): List<List<Any>> = measure.runs.map { run ->
        if (run.kind == "gap") listOf<Any>("gap", run.ms) else listOf<Any>(run.kind, run.n)
    }

    /** The counters of the window in progress, under the names the body gives them. */
    fun pendingCounts(): Map<String, Int> = mapOf(
        "keys" to measure.keystrokes,
        "pastes" to measure.pastes,
        "chars" to measure.injectedChars,
        "corrections" to measure.corrections,
        "reformulations" to measure.reformulations,
        "revisions" to measure.macroRevisions,
        "jumps" to measure.navigation,
        "exits" to measure.focusLosses,
        "back_keys" to measure.keystrokesAfterReturn,
        "back_chars" to measure.injectedCharsAfterReturn,
        "rewrites" to measure.rewrites,
    )

    /** Whether an erasure is waiting for its replacement. */
    fun rewritePending(): Boolean = rewrite != null
}
