// Certimens — JetBrains plugin, sending to the engine (the counterpart of vscode/src/engine.js
// and libreoffice/src/pythonpath/certimens_agent/engine.py).
//
// Each source file of a project is tied to its own engine document (created on the first window
// that carries real activity via POST /api/documents, then remembered). Measurements go to
// POST /api/documents/:id/metrics, authenticating as the student with an API token (Bearer)
// created at login and kept in the IDE's password store, never in a settings file — a settings
// file is synchronised, committed and read over the shoulder.
//
// A file only reaches the engine once the student has actually written in it: opening a project
// of four hundred files must not create four hundred documents on the engine.
//
// When offline, windows stay in a persisted queue and are resent every minute.
//
// The client also counts what happens to the agent itself — starts, updates, its own
// exceptions, the engine's refusals, calls left unanswered — and sends those counters, and
// nothing else, at most every fifteen minutes, to the Grafana Faro receiver the engine serves
// next to its API (see `count` and `reportTelemetry`).
//
// A window goes out in the one body the engine reads: an envelope naming the session, and the
// windows as the sensor sealed them (see `envelopeOf`). There is no other shape to fall back
// on — a body the engine refuses is a window given up, never a window sent differently.
//
// This file is pure Kotlin and knows nothing of the IDE: the host hands it a `Store`, a
// `QueueStore`, a `Secrets` and a `Transport`, which is what lets the queue be exercised by
// plain JUnit. Its calls are synchronous: the host makes every one that may reach the network
// from one background thread, never from the IDE's event thread.

package fr.certimens.jetbrains.core

import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URLEncoder
import java.net.UnknownHostException
import java.net.http.HttpTimeoutException
import java.nio.channels.UnresolvedAddressException
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.UUID
import java.util.concurrent.locks.ReentrantLock
import javax.net.ssl.SSLException

const val DEFAULT_ENGINE_URL = "https://monespace.certimens.fr"
// What changed, for the student who finds the plugin different from yesterday. Declared by each
// agent in its own engine client, and compared by `make check`.
const val RELEASE_NOTES_URL = "https://github.com/certimens/plugins/releases"
// How this agent names itself to the engine, beside the User-Agent it already sets. The header
// is the same in every agent, and so is the shape of its value; the kind is this one's.
const val AGENT_HEADER = "X-Certimens-Agent"
const val AGENT_KIND = "jetbrains"
const val AGENT_VERSION_MAX = 32
const val RETRY_MS = 60 * 1000
// Added to the pairing interval each time the engine answers "too often" (RFC 8628 slow_down,
// or the rate limiter in front of it): asking at the same pace would only be refused again.
const val SLOW_DOWN_MS = 5 * 1000
// What the engine says of its own pairing is clamped before it paces a loop: an interval of a
// millisecond would turn the poll into a flood, and a validity of a year into a poll for a year.
val PAIRING_INTERVAL_S = intArrayOf(1, 60)
val PAIRING_EXPIRES_S = intArrayOf(30, 1800)
// How long a call may take, its answer read to the end: a captive portal holds a connection for
// minutes, and the queue's lock is held across the call.
const val REQUEST_TIMEOUT_MS = 30 * 1000
// How long a document the engine refused is left aside before it is asked for again (`drain`).
const val REFUSED_RETRY_MS = 15 * 60 * 1000
const val MAX_QUEUE = 5000
// The most windows one request may carry. Only a queue caught up after an outage is sent in
// batches; a window measured while the engine answers leaves alone.
const val BATCH_MAX_WINDOWS = 64
// The keys of `counts`, in the order they are written. A window read back from the queue file
// is data: the order is stated here rather than inherited.
private val COUNT_KEYS =
    listOf("corrections", "reformulations", "revisions", "jumps", "exits", "back_keys", "back_chars", "rewrites")
// The words a window may give for why it was sealed.
private val WHY = setOf("idle", "volume", "save", "focus", "away", "end")
// What an identifier of the engine's looks like: it goes into the path of later calls, where a
// slash would name another route.
private val ENGINE_ID = Regex("^[A-Za-z0-9_-]{1,64}$")
// What a session identifier looks like.
private val SESSION_ID = Regex("^[A-Za-z0-9_-]{16,64}$")

// The keys that belong to an account rather than to the installation, cleared when a session
// ends. `config` is not among them: its engine address and language are kept, so the next
// pairing starts where this one did rather than from nothing. `paused` is: a suspension is one
// student's choice about their own work, not the next one's (docs/mesures.md).
private val ACCOUNT_KEYS = listOf("engineIds", "closed", "status", "paused")

// What the agent counts about itself and sends to the engine's Faro receiver, POST /faro/agents,
// with the agent's token, which the engine checks and then strips — or, before any pairing, to
// its anonymous door with no token at all (TELEMETRY_ANONYMOUS_PATH) — the contract is
// docs/moteur.md, « Ce que l'agent dit de lui-même ». A closed vocabulary, in the order of the
// table there: what is counted is one of these words, never a string formed at run time, and
// never a message — an exception's text, in a writing tool, may quote the student. Every agent
// declares the same constants and `make check` compares them.
val TELEMETRY_EVENTS = listOf(
    "installed", "updated", "started",
    "error.runtime", "error.engine", "error.rejected", "error.auth", "error.rate_limited", "error.not_json",
    "network.failure", "network.timeout", "network.dns", "network.tls", "network.refused",
    "queue.dropped", "queue.backlog_10", "queue.backlog_100", "queue.stale_1h", "queue.stale_1d",
    "window.rejected.future", "window.rejected.overlap", "window.rejected.too_long",
    "window.rejected.outdated", "window.rejected.seq_conflict", "window.rejected.too_large",
    "window.rejected.invalid",
    "clock.ahead_1m", "clock.ahead_5m", "clock.behind_5m",
    "sensor.unavailable",
)
// At most one report every fifteen minutes, on the loop that already drains the queue.
const val TELEMETRY_FLUSH_MS = 15 * 60 * 1000
// Where a count stops: past it the engine would clip it anyway.
const val TELEMETRY_MAX_COUNT = 10000
// The distinct faults kept between two reports, and the frames kept of each.
const val TELEMETRY_MAX_FAULTS = 10
const val TELEMETRY_MAX_FRAMES = 12
// The engine's Faro receiver for the agents, beside its API on the same address: the door that
// takes the agent's token, and the one for an agent that holds none — the same body, no
// Authorization, kept apart from the paired reports.
const val TELEMETRY_PATH = "/faro/agents"
const val TELEMETRY_ANONYMOUS_PATH = "/faro/agents/anonymous"
// The states sampled when a report is due (`sample`): how many windows wait, how long the oldest
// has waited, and how far this machine's clock is from the engine's.
private const val BACKLOG_SOME = 10
private const val BACKLOG_MANY = 100
private const val STALE_HOUR_MS = 60 * 60 * 1000L
private const val STALE_DAY_MS = 24 * STALE_HOUR_MS
private const val CLOCK_AHEAD_MS = 60 * 1000L
private const val CLOCK_FAR_MS = 5 * 60 * 1000L
// The words that read a state rather than count an event: worth 1 at most in a report, and
// replaced — not added to — by the next sample (`sample`).
private val TELEMETRY_SAMPLED = TELEMETRY_EVENTS.filter { Regex("^(?:queue\\.(?:backlog|stale)_|clock\\.)").containsMatchIn(it) }
// What each refusal code that gives a window up is counted as. A closed table: a code not in it
// is `window.rejected.invalid`, never a name made of the code.
private val WINDOW_REFUSALS = mapOf(
    "metric_period_future" to "window.rejected.future",
    "metric_period_overlap" to "window.rejected.overlap",
    "metric_period_too_long" to "window.rejected.too_long",
    "field_unknown" to "window.rejected.outdated",
    "body_shape_unknown" to "window.rejected.outdated",
    "metric_type_unknown" to "window.rejected.outdated",
)
// What `parse` returns for a body that is not JSON.
private val NOT_JSON = Any()
// The pairing poll's "keep waiting" answers: RFC 8628 working as designed, not refusals.
// How the engine says a statement cannot be read, which is an answer and not a failure: the
// assignment has not started or is gone (404), or an agent is not let in — an older engine, an
// exam not started (403). And how it says a document is gone.
private val STATEMENT_GONE = setOf(403, 404)
private val DOCUMENT_GONE = setOf(404)

private val PAIRING_PENDING = setOf("device_authorization_pending", "device_slow_down")

// A token is announced as expiring this many days ahead. It lives 180 days and nothing renews
// it. Every agent holds the same number.
const val TOKEN_EXPIRY_WARN_DAYS = 14

// The code of a pairing whose token the password store refused to keep (`completePairing`).
private const val TOKEN_NOT_KEPT = "token_not_kept"
// What a `Retry-After` may make this client wait, whatever the header says: a second at least,
// fifteen minutes at most. The value comes from a server whose address the student may change.
const val RETRY_AFTER_MIN_MS = 1000
const val RETRY_AFTER_MAX_MS = 15 * 60 * 1000

// The longest name the engine takes for a document.
const val DOCUMENT_NAME_MAX = 255

// « Signaler un problème » — the contract is docs/moteur.md, « Signaler un problème ». The link
// opens the engine's own help form, prefilled: everything rides in the fragment, which a
// browser never sends to a server, and the block is lines `key: value` with these keys, in this
// order, fixed and in English. Every agent declares the same two constants.
const val REPORT_FRAGMENT = "#report"
val REPORT_KEYS = listOf("agent", "host", "os", "language", "engine", "signed_in", "paused", "status", "queued", "counters", "at")
// The block's length before encoding, and one value's.
const val REPORT_MAX = 1500
const val REPORT_VALUE_MAX = 120

/** What the engine answered: its status, three headers, and its body as text. */
class HttpAnswer(val status: Int, val contentType: String, val retryAfter: String?, val body: String, val date: String? = null)

/**
 * The one way out to the network. `send` returns whatever the engine answered, whatever its
 * status, and throws an IOException when nothing answered in `timeoutMs`.
 */
interface Transport {
    @Throws(IOException::class)
    fun send(method: String, url: String, headers: Map<String, String>, body: String?, timeoutMs: Int): HttpAnswer
}

class HttpError(val status: Int, message: String, val code: String = "") : Exception(message) {
    // What a `Retry-After` header asked for, in milliseconds, when the answer carried one.
    var retryAfter: Long? = null

    // Set when what failed is the creation of a document, not what was to be sent to it.
    var creation = false

    // Set when the refusal's body is not the engine's JSON: a captive portal, a proxy answering
    // in its place (`error.not_json`). Such a refusal says nothing of a window.
    var notJson = false
}

/** A statement, and the assignment it is the statement of. */
class StatementRead(val assignmentId: String, val statement: Statement)

/** What the queue's last exchange with the engine came to. */
class Status(val state: String, val message: String = "", val reached: Boolean = false, val retryAt: Long? = null)

/** What the installation knows of the account. Nothing here is a credential. */
class Config(
    val engineUrl: String,
    val email: String,
    val displayName: String,
    val tokenId: String,
    val language: String,
    // null: never asked; "": the token does not expire, or the engine does not say.
    val tokenExpiresAt: String?,
    val exempt: Boolean,
    // The account's id at the engine; "" when it did not say.
    val userId: String = "",
)

/** A pairing in progress: the short code to show, the long one to poll with. */
class Pairing(
    val engineUrl: String,
    val deviceCode: String,
    val userCode: String,
    // The page to open, the code already in it when the engine gave that address.
    val verificationUriComplete: String,
    val expiresAt: Long,
    var intervalMs: Long,
) {
    // The delay a 429 asked for, for the next poll alone.
    var waitMs: Long? = null

    // The token the engine handed over, until it is adopted or revoked: the engine gives it
    // once, so an adoption left without answer is tried again with this one.
    var token: String? = null
        internal set

    // The ids the engine gave with it, "" from an engine that does not give them.
    internal var tokenId = ""
    internal var userId = ""

    // The student gave this pairing up, or started another. Set from the event thread, read by
    // the background one: whatever the engine answers afterwards signs nobody in.
    @Volatile
    var cancelled = false
}

/** How long to wait before the next poll: what a 429 asked for, once, else the pace. */
fun pollDelay(pairing: Pairing): Long {
    val wait = pairing.waitMs
    pairing.waitMs = null
    return wait ?: pairing.intervalMs
}

// A name the account does not hold yet, made from one it does. The engine keeps one living
// document per name and per account, and a document created from a sealed window is created
// with nobody watching: the name is then the agent's to choose, so the agent chooses one that
// is free — the name, and the second it was created at.
fun freeName(name: String, nowMs: Long, zone: ZoneId = ZoneId.systemDefault()): String {
    val at = LocalDateTime.ofInstant(Instant.ofEpochMilli(nowMs), zone)
    val stamp = " (" + at.format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH.mm.ss")) + ")"
    return name.take(DOCUMENT_NAME_MAX - stamp.length) + stamp
}

// --- WHAT THE AGENT RUNS IN ---
// The telemetry report says which IDE and system the agent runs in: a product name, its version,
// a system family. Each is cut down to these characters and to 64 of them — a software name,
// never a path, a machine name or a whole user-agent string — and left out when empty.
private val HOST_CONTEXT_DROPPED = Regex("[^A-Za-z0-9 ._()+-]")
private const val HOST_CONTEXT_MAX = 64

fun hostContextValue(value: String?): String =
    (value ?: "").replace(HOST_CONTEXT_DROPPED, "").trim().take(HOST_CONTEXT_MAX).trim()

/** The family of `os.name`: windows, macos, linux, or "" for any other. */
fun osFamily(osName: String?): String {
    val name = (osName ?: "").lowercase()
    return when {
        name.startsWith("windows") -> "windows"
        name.startsWith("mac") || name.startsWith("darwin") -> "macos"
        name.startsWith("linux") -> "linux"
        else -> ""
    }
}

// --- WHERE OUR CODE BROKE ---
// A fault, as the telemetry report carries it: the exception's type and the frames of its stack
// that are this plugin's own classes, innermost first, as `function@File.kt:line`. **Never the
// message**: an exception text in a writing tool can quote what the student wrote. The plugin
// is not obfuscated, so a file, a line and a function name are a position in the published
// source of this build. A frame of the IDE's, of another plugin's or of the JDK's is skipped.
// The JVM gives a bare file name, never a directory, and no column.
private const val OWN_PACKAGE = "fr.certimens.jetbrains."
private val FAULT_TYPE = Regex("^[A-Za-z][A-Za-z0-9]{0,47}$")
private val FAULT_FILE = Regex("^[A-Za-z0-9_-]{1,64}\\.kt$")
private val FAULT_FUNCTION = Regex("^[A-Za-z_$<][A-Za-z0-9_$.<>]{0,79}$")

class Fault(val type: String, val frames: List<String>, var count: Int = 1) {
    fun key(): String = (listOf(type) + frames).joinToString("\n")
}

// A kept frame, `function@File.kt:line` or `File.kt:line`, as the Faro receiver reads it:
// `function` (absent without one), `filename`, `lineno` — the JVM gives no column. The kept form
// is read again here rather than trusted: the state file is on disk, and a frame that does not
// have that shape is not sent.
fun faroFrame(frame: String): Map<String, Any?>? {
    val at = frame.indexOf('@')
    val function = if (at >= 0) frame.substring(0, at) else ""
    val position = frame.substring(at + 1)
    val colon = position.lastIndexOf(':')
    if (colon < 0) return null
    val file = position.substring(0, colon)
    val line = position.substring(colon + 1).toIntOrNull() ?: return null
    if (!FAULT_FILE.matches(file) || line <= 0) return null
    if (at >= 0 && !FAULT_FUNCTION.matches(function)) return null
    val out = LinkedHashMap<String, Any?>()
    if (function.isNotEmpty()) out["function"] = function
    out["filename"] = file
    out["lineno"] = line
    return out
}

fun faultOf(type: String, stack: Array<StackTraceElement>): Fault {
    val frames = ArrayList<String>()
    for (element in stack) {
        if (frames.size >= TELEMETRY_MAX_FRAMES) break
        if (!element.className.startsWith(OWN_PACKAGE)) continue
        val file = element.fileName ?: continue
        if (!FAULT_FILE.matches(file) || element.lineNumber <= 0) continue
        val name = element.methodName ?: ""
        frames.add((if (FAULT_FUNCTION.matches(name)) "$name@" else "") + file + ":" + element.lineNumber)
    }
    return Fault(if (FAULT_TYPE.matches(type)) type else "Other", frames)
}

/**
 * What a `Retry-After` header asks for, in milliseconds from `now`: a whole number of seconds
 * or an HTTP date, clamped to [RETRY_AFTER_MIN_MS, RETRY_AFTER_MAX_MS]. Anything else — no
 * header, a fraction, a sentence — is null, and the caller keeps its own delay.
 */
fun retryAfterMs(value: String?, now: Long): Long? {
    val text = (value ?: return null).trim()
    val ms: Long = if (Regex("^\\d{1,12}$").matches(text)) {
        text.toLong() * 1000
    } else if (Regex("^[A-Za-z]{3,9},? .*").matches(text)) {
        try {
            ZonedDateTime.parse(text, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli() - now
        } catch (ignored: RuntimeException) {
            return null
        }
    } else {
        return null
    }
    return Math.min(Math.max(ms, RETRY_AFTER_MIN_MS.toLong()), RETRY_AFTER_MAX_MS.toLong())
}

/** An HTTP `Date` header, in wall-clock milliseconds — null for anything that is not one. */
fun httpDateMs(value: String?): Long? {
    val text = value?.trim() ?: return null
    return try {
        ZonedDateTime.parse(text, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli()
    } catch (ignored: RuntimeException) {
        null
    }
}

/**
 * What a call left without answer is counted as, beside `network.failure`, when the JVM says
 * why: the call timed out, the name did not resolve, TLS failed, or the connection was refused.
 * The causes are walked because the HTTP client wraps the one that tells (an unresolved
 * address arrives inside a ConnectException). Null when nothing says.
 */
fun networkFailureEvent(err: Throwable): String? {
    val chain = generateSequence(err) { it.cause }.take(8).toList()
    fun any(vararg types: Class<out Throwable>) = chain.any { cause -> types.any { it.isInstance(cause) } }
    return when {
        any(HttpTimeoutException::class.java, SocketTimeoutException::class.java) -> "network.timeout"
        any(UnresolvedAddressException::class.java, UnknownHostException::class.java) -> "network.dns"
        any(SSLException::class.java) -> "network.tls"
        any(ConnectException::class.java) -> "network.refused"
        else -> null
    }
}

/**
 * What a refusal of the agent's work is counted as: `error.rate_limited` for a 429 (the engine,
 * or the layer in front of it, asks to slow down), `error.not_json` for an answer whose body is
 * not the engine's JSON (a captive portal, a proxy answering in HTML), else by its status. Null
 * for what is not a refusal.
 */
fun refusalEvent(status: Int, json: Boolean): String? = when {
    status == 429 -> "error.rate_limited"
    !json -> "error.not_json"
    status >= 500 -> "error.engine"
    status == 401 -> "error.auth"
    status >= 400 -> "error.rejected"
    else -> null
}

/**
 * What a window given up after a refusal is counted as, from the closed table — null when the
 * refusal does not give the window up (it keeps the queue instead).
 */
fun windowRejection(status: Int, code: String): String? = when (status) {
    400 -> WINDOW_REFUSALS[code] ?: "window.rejected.invalid"
    409 -> "window.rejected.seq_conflict"
    413 -> "window.rejected.too_large"
    else -> null
}

/**
 * Whether a refusal is about this document alone — the engine will not create it, or lets this
 * account write nothing more in it — rather than about the session, the pace or the network. Its
 * windows then wait aside, and the other files' windows go. A page the engine did not write says
 * nothing of a document.
 */
internal fun refusesDocument(err: HttpError): Boolean = when {
    err.notJson -> false
    err.creation -> err.status in 400..499 && err.status != 401 && err.status != 408 && err.status != 429
    else -> err.status == 403
}

// The engine says the document's author closed it. Nothing of a window: the document is over.
private fun closedRefusal(err: HttpError): Boolean = err.status == 409 && err.code == "document_closed" && !err.creation

// An RFC 3339 instant the engine sent, in milliseconds — null for anything that is not one.
fun instantOf(value: Any?): Long? {
    val text = value as? String ?: return null
    return try {
        OffsetDateTime.parse(text).toInstant().toEpochMilli()
    } catch (ignored: RuntimeException) {
        null
    }
}

// When the token `tokenId` expires, from the engine's list of this account's tokens: an ISO
// string, or "" when the list does not say.
private fun expiryOf(tokens: Any?, tokenId: String): String {
    if (tokenId.isEmpty()) return ""
    for (token in tokens.asList() ?: return "") {
        val own = token.asObject() ?: continue
        if (own["id"] != tokenId) continue
        val at = instantOf(own["expires_at"]) ?: return ""
        return Instant.ofEpochMilli(at).toString()
    }
    return ""
}

// Whole days between two instants **as dates on this machine's calendar**: an expiry is a date
// the student reads, not a duration.
fun calendarDays(from: Long, to: Long, zone: ZoneId = ZoneId.systemDefault()): Long {
    val first = Instant.ofEpochMilli(from).atZone(zone).toLocalDate()
    val second = Instant.ofEpochMilli(to).atZone(zone).toLocalDate()
    return ChronoUnit.DAYS.between(first, second)
}

// What a failure reads as for the student. A pairing refused is already worded, and says what
// to do next; read as a 401 it would become "wrong credentials".
fun errorMessage(err: Throwable): String {
    if (err is HttpError && err.status == 401 && !err.code.startsWith("device_")) return Messages.t("error.credentials")
    // Only a refusal of the engine's, or of this client's, is a sentence written for the
    // student: any other exception's text is the runtime's, and may quote anything.
    return if (err is HttpError) err.message ?: Messages.t("error.networkError") else Messages.t("error.networkError")
}

private fun clamp(value: Any?, bounds: IntArray, fallback: Long): Long {
    val asked = value.asWhole()?.takeIf { it > 0 } ?: fallback
    return Math.min(Math.max(asked, bounds[0].toLong()), bounds[1].toLong())
}

// Whether a queue entry is a window this client can send: it names its session and carries the
// window the sensor sealed, with every block the body requires. Anything else is dropped from
// the queue rather than sent: the engine would refuse it, and there is no other body to rebuild
// it into.
internal fun sendable(item: Map<String, Any?>): Boolean {
    val window = item["window"].asObject() ?: return false
    val session = item["session"].asText() ?: return false
    val runs = window["runs"].asList() ?: return false
    val sum = window["sum"].asObject() ?: return false
    return item["documentId"] is String && SESSION_ID.matches(session) &&
        listOf("seq", "at", "mono", "ms", "active").all { window[it].asWhole() != null } &&
        window["why"].asText() in WHY &&
        runs.isNotEmpty() && runs.all { it is List<*> } &&
        window["counts"].asObject() != null &&
        listOf("keys", "chars", "pastes").all { sum[it].asWhole() != null }
}

private fun trimUrl(url: String?): String = (url ?: "").trim().trimEnd('/')

// --- WHERE THE TOKEN MAY TRAVEL ---
//
// The student can point the plugin at another engine, and that address decides where an API
// token **that lives for 180 days** is sent. Over `http:` it crosses the network in the clear,
// and a token read once is a token kept. Refusing `http:` outright would break the deployment
// it exists for — an establishment serving its engine on its own intranet — so the rule is
// about the host: plain `http:` is accepted exactly where the request cannot leave the
// building. Everything else must be `https:`.
//
// **Every agent holds this pattern character for character** — `browser/src/constants.js`
// carries the long version of this comment, and `make check` compares them.
val LOCAL_ENGINE_HOST = Regex("""^(?:(?!\d+$)[^.:]+|(?:.+\.)?local|(?:.+\.)?localhost|127\.\d+\.\d+\.\d+|::1|10\.\d+\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+|f[cd][0-9a-f]{2}:.*)$""", RegexOption.IGNORE_CASE)

private fun parsed(rawUrl: String?): URI? = try {
    URI((rawUrl ?: "").trim()).takeIf { it.isAbsolute && !it.host.isNullOrEmpty() }
} catch (ignored: Exception) {
    null
}

fun engineUrlAllowed(rawUrl: String?): Boolean {
    val url = parsed(rawUrl) ?: return false
    val scheme = url.scheme.lowercase()
    if (scheme == "https") return true
    if (scheme != "http") return false
    // `URI("http://[::1]/").host` keeps the brackets; the pattern is shared with agents whose
    // parser does not.
    return LOCAL_ENGINE_HOST.matches(url.host.removePrefix("[").removeSuffix("]"))
}

// The engine's address, checked on the way out. Every call this client makes goes through
// here: the address comes from the student, and it may have been stored before this rule
// existed.
private fun engineBase(engineUrl: String?): String {
    if (!engineUrlAllowed(engineUrl)) throw HttpError(0, Messages.t("error.engineUrlInsecure"), "engine_url_refused")
    return trimUrl(engineUrl)
}

// The address the engine says to open, kept only when it is a page **of that engine**: the same
// origin — scheme, host and port — as the address the pairing was asked at, and no user
// information before the host. It is a string from a server whose address the student is free
// to change, and the host hands it to the operating system: a pairing must not be what sends a
// browser to another site. A refusal falls back to the engine's own device page — the pairing
// is still valid, only the shortcut is lost.
private fun verificationUri(value: Any?, engineUrl: String): String {
    val url = parsed(value as? String)
    val origin = originOf(engineUrl)
    val own = url != null && url.rawUserInfo == null && origin.isNotEmpty() && originOf(url.toString()) == origin
    return if (url != null && own) url.toString() else "$engineUrl/device"
}

private val CONTROL = Regex("[\\p{Cc}\\p{Zl}\\p{Zp}]+")

// The report block (docs/moteur.md, « Le bloc »): one line per key of REPORT_KEYS, in that
// order, none ever left out — a value missing reads `unknown`. A value is one line. The block
// stops at REPORT_MAX, and only ever between two lines.
fun reportBlock(values: Map<String, Any?>): String {
    var block = ""
    for (key in REPORT_KEYS) {
        val flat = CONTROL.replace(values[key]?.toString() ?: "", " ").trim().take(REPORT_VALUE_MAX)
        val line = key + ": " + flat.ifEmpty { "unknown" }
        val next = if (block.isEmpty()) line else block + "\n" + line
        if (next.length > REPORT_MAX) break
        block = next
    }
    return block
}

// The origin of an address, "" when it is not one.
fun originOf(rawUrl: String?): String {
    val url = parsed(rawUrl) ?: return ""
    val scheme = url.scheme.lowercase()
    if (scheme != "https" && scheme != "http") return ""
    val default = if (scheme == "https") 443 else 80
    val port = if (url.port == -1 || url.port == default) "" else ":" + url.port
    return scheme + "://" + url.host.lowercase() + port
}

// Refusals the agent words itself instead of passing on the engine's sentence, which is in
// English — the only language its fallback messages have.
// What a write on an exam copy is answered while the sitting holds it — a `403` each, and a
// **state of the exam**, not a failure of this agent nor a refusal to investigate: said to the
// student, and never counted (`error.rejected`). This plugin makes none of those writes today —
// it neither renames, hands in nor deposits — and holds the rule for the day it does.
private val EXAM_HOLD = setOf("exam_locked", "exam_paused", "exam_not_started")

private val REWORDED = mapOf(
    "device_code_expired" to "pair.expired",
    "device_denied" to "pair.denied",
    "exam_time_over" to "error.examTimeOver",
    // The three states of an exam that hold a copy without closing it (`EXAM_HOLD`).
    "exam_locked" to "error.examLocked",
    "exam_paused" to "error.examPaused",
    "exam_not_started" to "error.examNotStarted",
    // Closed by its author: nothing goes into it any more, and nothing reopens it.
    "document_closed" to "error.documentClosed",
)

/**
 * What the IDE provides to the engine client.
 *
 * @param store persisted key/value map (the state file).
 * @param queue where the windows waiting are kept.
 * @param secrets where the API token lives.
 * @param transport the way out to the network.
 * @param userAgent how this agent announces itself (docs/moteur.md).
 * @param version the plugin's own build, declared to the engine.
 * @param hostLanguage the IDE's display language, until the account's is known.
 * @param hostName the IDE's product name (`IntelliJ IDEA`, `PyCharm`…), for the telemetry report.
 * @param hostVersion the IDE's version, for the telemetry report.
 * @param os the system's family (`osFamily`), for the telemetry report.
 * @param now the wall clock, unless a test moves it.
 */
class EngineHost(
    val store: Store,
    val queue: QueueStore,
    val secrets: Secrets,
    val transport: Transport,
    val userAgent: String,
    val version: String,
    val hostLanguage: String,
    val hostName: String = "",
    val hostVersion: String = "",
    val os: String = "",
    val now: () -> Long = { System.currentTimeMillis() },
)

/** The engine client and its queue. */
class Engine(private val host: EngineHost) {
    private val store = host.store
    private val queue = host.queue

    // The queue's mirror, read once from `queue` and kept in step with every write to it: the
    // windows as stored, and how many at the head have left. Null until read. Only touched
    // under the lock; what other threads read of it is the two numbers below.
    private var queued: ArrayList<Map<String, Any?>>? = null
    private var queuedHead = 0

    // Set while the queue's files could not be read: nothing is written to them until they
    // are, so that what an earlier run left there is neither cut nor skipped. `purge` says the
    // account they were written for is gone, and that they are to be emptied, not read.
    private var unread = false
    private var purge = false

    @Volatile
    private var waitingCount = 0

    @Volatile
    private var oldestAt: Long? = null

    // Set while a telemetry report is on its way, so two loops never send the same counts.
    private var reporting = false

    // This machine's clock minus the engine's, from the `Date` of the last answer received
    // since the last report — in memory only, and dropped once sampled.
    @Volatile
    private var clockOffset: Long? = null

    /**
     * Raised each time an account ends here: a sign-out, or another one paired in its place. A
     * sensor's windows carry the value it was created under (`enqueue`), so that what was
     * measured for one account is never queued for the next. Written under the lock.
     */
    @Volatile
    var accountEpoch = 0
        private set

    // The documents the engine refused, and until when each is left aside. In memory only, and
    // only touched under the lock.
    private class Refusal(val error: HttpError, val until: Long)

    private val refusals = HashMap<String, Refusal>()

    // Whether the token's expiry was asked for since the IDE started (`readTokenExpiry`).
    private var expiryAsked = false
    private val listeners = java.util.concurrent.CopyOnWriteArrayList<() -> Unit>()

    // Every read/write of the queue goes through this lock: a send and a new measurement never
    // step on each other, nor create two documents for the same file. It is held across the
    // call to the engine, which is why nothing that takes it runs on the event thread.
    private val lock = ReentrantLock()

    // The counters are written from whichever thread an error happens on.
    private val counters = Any()

    private fun <T> withLock(task: () -> T): T {
        lock.lock()
        try {
            return task()
        } finally {
            lock.unlock()
        }
    }

    // --- 1. STORAGE ---
    private fun map(key: String): LinkedHashMap<String, Any?> = LinkedHashMap(store.get(key).asObject() ?: emptyMap())

    fun status(): Status {
        val kept = store.get("status").asObject() ?: return Status("idle")
        return Status(
            kept["state"].asText() ?: "idle",
            kept["message"].asText() ?: "",
            kept["reached"] == true,
            kept["retryAt"].asWhole(),
        )
    }

    /** How many windows are waiting: the tool window asks at every change. */
    fun pending(): Int = waitingCount

    /** When the oldest window still waiting began (its `at`, wall clock) — null when none waits. */
    fun oldestWaiting(): Long? = if (waitingCount == 0) null else oldestAt

    fun config(): Config {
        val kept = store.get("config").asObject() ?: emptyMap()
        return Config(
            kept["engineUrl"].asText()?.takeIf { it.isNotEmpty() } ?: DEFAULT_ENGINE_URL,
            kept["email"].asText() ?: "",
            kept["displayName"].asText() ?: "",
            // Read back from a file, and the first goes into the path of a call (`revokeById`).
            engineId(kept["tokenId"]),
            kept["language"].asText() ?: "",
            kept["tokenExpiresAt"].asText(),
            kept["exempt"] == true,
            engineId(kept["userId"]),
        )
    }

    private fun saveConfig(config: Config) {
        val kept = LinkedHashMap<String, Any?>()
        kept["engineUrl"] = config.engineUrl
        kept["email"] = config.email
        kept["displayName"] = config.displayName
        kept["tokenId"] = config.tokenId
        kept["language"] = config.language
        if (config.tokenExpiresAt != null) kept["tokenExpiresAt"] = config.tokenExpiresAt
        kept["exempt"] = config.exempt
        kept["userId"] = config.userId
        store.set("config", kept)
    }

    /** Not a credential: it says a session exists, not whose. Read on every editor event. */
    fun signedIn(): Boolean = store.get("signedIn") == true

    /** Whether the student suspended the measurement. It ends with the session (ACCOUNT_KEYS). */
    fun paused(): Boolean = store.get("paused") == true

    fun setPaused(paused: Boolean) = store.set("paused", if (paused) true else null)

    /** Whether anything is measured at all: signed in, not suspended, not exempt. */
    fun measuring(): Boolean = signedIn() && !paused() && !exempt()

    /**
     * Which engine document a file feeds, or null while it has none. The state file is on disk:
     * an identifier read back from it goes into the path of a call, so it is checked again
     * rather than trusted, and one that is not an identifier is no document at all.
     */
    fun engineIdOf(documentId: String): String? =
        engineId((store.get("engineIds").asObject() ?: emptyMap())[documentId]).takeIf { it.isNotEmpty() }

    /**
     * Whether the author closed this file's engine document, to read its report: the engine then
     * takes nothing more for it, for good. Kept beside the engine document it was read on, so
     * that the one a deleted document is replaced by starts open.
     */
    fun closed(documentId: String): Boolean {
        val engineId = (store.get("closed").asObject() ?: return false)[documentId].asText() ?: return false
        return engineIdOf(documentId) == engineId
    }

    // Whether the account is exempt from measurement (`measurement_exempt` of `/api/auth/me`):
    // the engine answers 201 to what such an account pushes and discards it, so nothing is
    // queued for it (`enqueue`).
    fun exempt(): Boolean = config().exempt

    /**
     * In how many days the token expires, when that is within TOKEN_EXPIRY_WARN_DAYS — null
     * otherwise, and for a token that does not expire or whose expiry is not known. A token
     * already dead is not announced as dying: the engine's refusal says it.
     */
    fun tokenExpiryDays(): Int? {
        val at = instantOf(config().tokenExpiresAt) ?: return null
        val now = host.now()
        if (at <= now) return null
        val days = calendarDays(now, at)
        return if (days <= TOKEN_EXPIRY_WARN_DAYS) days.toInt() else null
    }

    /**
     * An installation whose expiry was never read has a `tokenId` and no `tokenExpiresAt`: the
     * list of tokens is read once for it. Once per start of the IDE at most, and never again
     * once an answer is stored — "" is an answer, "this token does not expire".
     */
    private fun readTokenExpiry() {
        val asked = config()
        if (expiryAsked || asked.tokenId.isEmpty() || asked.tokenExpiresAt != null || !signedIn()) return
        expiryAsked = true
        val tokens = try {
            api("GET", "/api/auth/tokens", null)
        } catch (ignored: HttpError) {
            return // asked again the next time the IDE starts
        }
        val config = config()
        // Paired again while the engine was answering: that pairing read its own.
        if (config.tokenId != asked.tokenId || config.tokenExpiresAt != null) return
        saveConfig(Config(config.engineUrl, config.email, config.displayName, config.tokenId, config.language,
            expiryOf(tokens, config.tokenId), config.exempt, config.userId))
        notifyListeners()
    }

    /**
     * Until when the engine asked not to be called again (`Retry-After` on a 429 or a 503), in
     * wall-clock milliseconds — null when nothing was asked or the instant has passed. A stored
     * instant further away than the clamp allows is a clock that moved, and is not obeyed.
     */
    fun retryAt(): Long? {
        val at = status().retryAt ?: return null
        val now = host.now()
        return if (at > now && at - now <= RETRY_AFTER_MAX_MS) at else null
    }

    // The password store may be shared by every IDE of the machine, while the account, the
    // engine's address and the queue are this IDE's. Each token is therefore kept under a name of
    // its own, drawn when it is adopted and held in this state: what is read is the token this
    // state was written with, or nothing — never the one another IDE signed in with since.
    private fun credential(): String? = store.get("credential").asText()?.takeIf { it.isNotEmpty() }

    private fun token(): String? = credential()?.let { host.secrets.get(it) }?.takeIf { it.isNotEmpty() }

    // Puts a token in the password store under a name of its own, which nothing reads until
    // `credential` holds it. A store that refuses — a locked keyring, a denied access — is said
    // to the student, in the agent's words: what it throws is the platform's.
    private fun storeToken(token: String): String {
        val name = UUID.randomUUID().toString()
        try {
            host.secrets.set(name, token)
        } catch (ignored: RuntimeException) {
            throw HttpError(0, Messages.t("error.tokenNotKept"), TOKEN_NOT_KEPT)
        }
        return name
    }

    // Best effort: an entry the store will not erase must not stop a sign-out, nor a pairing
    // whose new token is already kept.
    private fun eraseToken(name: String) {
        try {
            host.secrets.delete(name)
        } catch (ignored: RuntimeException) {
            // no longer named by this state: nothing reads it
        }
    }

    private fun dropToken() {
        credential()?.let { eraseToken(it) }
        store.set("credential", null)
    }

    // Written only when it says something new: the loop comes through here every minute.
    private fun setStatus(status: Status) {
        val current = status()
        if (current.state == status.state && current.message == status.message &&
            current.reached == status.reached && current.retryAt == status.retryAt
        ) return
        val kept = LinkedHashMap<String, Any?>()
        kept["state"] = status.state
        if (status.message.isNotEmpty()) kept["message"] = status.message
        if (status.reached) kept["reached"] = true
        if (status.retryAt != null) kept["retryAt"] = status.retryAt
        store.set("status", kept)
        notifyListeners()
    }

    /** `listener` is called on whichever thread the change happened on. */
    fun onChange(listener: () -> Unit) {
        listeners.add(listener)
    }

    private fun notifyListeners() {
        for (listener in listeners) listener()
    }

    // --- The queue's mirror. Every write goes to the store first, then to the mirror: a write
    // that fails leaves the mirror saying what the store says.
    private fun loadQueue(): ArrayList<Map<String, Any?>> {
        val held = queued
        if (held != null && !unread) return held
        val kept: List<Map<String, Any?>>? = try {
            if (purge) {
                queue.clear()
                emptyList<Map<String, Any?>>()
            } else {
                queue.load()
            }
        } catch (ignored: IOException) {
            null
        }
        if (kept == null) {
            // A folder that cannot be read: the windows of this run are kept in memory and
            // sent while the IDE stays open, rather than not measured at all. The files are
            // left as they are and asked for again at the next call: what they hold has not
            // left, and an empty queue written over them would lose it.
            unread = true
            if (held != null) return held
            val none = ArrayList<Map<String, Any?>>()
            queued = none
            queuedHead = 0
            mirror()
            return none
        }
        unread = false
        purge = false
        // Read at last: what the files held goes first, then what this run kept in memory.
        val items = ArrayList(kept)
        if (held != null) items.addAll(held.subList(queuedHead, held.size))
        queued = items
        queuedHead = 0
        if (held != null && items.size > kept.size) {
            try {
                queue.rewrite(items)
            } catch (ignored: IOException) {
                // kept in memory for this run
            }
        }
        mirror()
        if (kept.isNotEmpty()) notifyListeners()
        return items
    }

    // What other threads read of the queue, recomputed after each write to it.
    private fun mirror() {
        val items = queued ?: return
        var oldest: Long? = null
        for (i in queuedHead until items.size) {
            val at = items[i]["window"].asObject()?.get("at").asWhole() ?: continue
            if (oldest == null || at < oldest) oldest = at
        }
        oldestAt = oldest
        waitingCount = items.size - queuedHead
    }

    private fun waiting(): List<Map<String, Any?>> {
        val items = loadQueue()
        return ArrayList(items.subList(queuedHead, items.size))
    }

    private fun appendQueue(item: Map<String, Any?>) {
        val items = loadQueue()
        if (!unread) {
            try {
                queue.append(item)
            } catch (ignored: IOException) {
                // kept in memory for this run
            }
        }
        items.add(item)
        mirror()
    }

    private fun advanceQueue(count: Int) {
        if (!unread) {
            try {
                queue.advance(count)
            } catch (ignored: IOException) {
                // the windows go again after a restart: never skipped
            }
        }
        queuedHead += count
        mirror()
    }

    private fun rewriteQueue(items: List<Map<String, Any?>>) {
        if (!unread) {
            try {
                queue.rewrite(items)
            } catch (ignored: IOException) {
                // as above
            }
        }
        queued = ArrayList(items)
        queuedHead = 0
        mirror()
    }

    // --- 2. ENGINE API ---
    /**
     * The declaration this agent sends: its kind, and its build when the host named one.
     *
     * Every call carries `X-Certimens-Agent: <kind>/<version>`. The engine stores it beside
     * each measurement and flags a push that names nothing. It proves nothing, and is not meant
     * to: this plugin ships as readable source, so the header can be copied out of it. What it
     * buys is **precision** the transport signature cannot give, and what keeps it honest is
     * that the engine checks the two against each other.
     */
    fun agentDeclaration(): String {
        // The charset the engine accepts for a build label, applied here rather than trusted.
        val label = host.version.replace(Regex("[^A-Za-z0-9._+-]"), "").take(AGENT_VERSION_MAX)
        return if (label.isNotEmpty()) "$AGENT_KIND/$label" else AGENT_KIND
    }

    // The User-Agent is set explicitly, and it is what the engine recognizes this agent by (its
    // client family): the JVM's HTTP client sends none of the headers a browser adds on its
    // own, so without it every push would be filed as coming from a client the platform does
    // not know.
    private fun headers(token: String?): Map<String, String> {
        val headers = LinkedHashMap<String, String>()
        headers["Content-Type"] = "application/json"
        headers["User-Agent"] = host.userAgent
        headers[AGENT_HEADER] = agentDeclaration()
        if (token != null) headers["Authorization"] = "Bearer $token"
        return headers
    }

    // The body of an answer, parsed — or NOT_JSON when it does not say it is JSON, or says so
    // and is not.
    private fun parse(answer: HttpAnswer): Any? {
        if (!answer.contentType.contains("application/json")) return NOT_JSON
        return try {
            Json.parse(answer.body)
        } catch (ignored: JsonException) {
            NOT_JSON
        }
    }

    // A refusal, worded: the agent's own sentence for the codes it rewords, the engine's
    // otherwise, and "HTTP <status>" when the body says nothing.
    private fun refusalOf(answer: HttpAnswer, parsed: Any?): HttpError {
        val body = if (parsed === NOT_JSON) null else parsed.asObject()
        val code = body?.get("code").asText() ?: ""
        val message = body?.get("error").asText()?.takeIf { it.isNotEmpty() } ?: ("HTTP " + answer.status)
        val reworded = REWORDED[code]
        val refusal = HttpError(answer.status, if (reworded != null) Messages.t(reworded) else message, code)
        // A 429 is the exception: the limiter in front of the engine answers it in plain text,
        // and what it says — slow down — is what is counted (`refusalEvent`).
        refusal.notJson = body == null && answer.status != 429
        // Read on every refusal, obeyed on two (`failureStatus`, `pollPairing`).
        refusal.retryAfter = retryAfterMs(answer.retryAfter, host.now())
        return refusal
    }

    // How far this machine's clock is from the engine's, from an answer's `Date`: kept, for the
    // last answer only, until the next report samples it (`sample`).
    private fun noteClock(answer: HttpAnswer) {
        val date = httpDateMs(answer.date) ?: return
        clockOffset = host.now() - date
    }

    // Every call of the agent's work goes through here — pairing, documents, measurements — so
    // this is where its failures are counted, once. The telemetry report does not come through
    // here: an engine out of reach would otherwise grow the very count that says it is out of
    // reach. `pending` marks the pairing poll, whose "keep waiting" answers are not refusals;
    // `reads` says the caller reads the body, so that one which is not JSON is counted (the
    // metrics 201 is the text "Created", and a revocation answers nothing); `quiet` says a
    // refusal is what is being asked about, and is not counted (`revokeById`); `expects` is the
    // one status that is the engine's yes, where another 2xx is somebody else's; `ordinary` names
    // the statuses that are an answer to this call and not a failure of it — a statement that is
    // not there — which are raised as they come and not counted.
    private fun request(
        method: String, url: String, body: Any?, token: String?,
        pending: Boolean = false, reads: Boolean = true, quiet: Boolean = false, expects: Int? = null,
        ordinary: Set<Int> = emptySet(),
    ): Any? {
        val answer = try {
            host.transport.send(method, url, headers(token), if (body == null) null else Json.write(body), REQUEST_TIMEOUT_MS)
        } catch (err: IOException) {
            count("network.failure")
            networkFailureEvent(err)?.let { count(it) }
            // Worded here: what the runtime says of a failed call names the mechanism, and
            // sometimes the address.
            throw HttpError(0, Messages.t("error.networkError"))
        }
        noteClock(answer)
        val parsed = parse(answer)
        if (answer.status in 200..299) {
            if (expects != null && answer.status != expects) throw HttpError(0, Messages.t("error.networkError"))
            if (parsed !== NOT_JSON) return parsed
            // A page is never the engine's answer, whatever its status — even where no body is
            // read: it is no answer at all (status 0), and the window waits.
            if (answer.contentType.contains("text/html")) {
                count("error.not_json")
                throw HttpError(0, Messages.t("error.networkError")).also { it.notJson = true }
            }
            if (reads) count("error.not_json")
            return null
        }
        val refusal = refusalOf(answer, parsed)
        if (!quiet && answer.status !in ordinary && refusal.code !in EXAM_HOLD && !(pending && (refusal.code in PAIRING_PENDING || answer.status == 429))) {
            refusalEvent(answer.status, !refusal.notJson)?.let { count(it) }
        }
        throw refusal
    }

    private fun api(method: String, path: String, body: Any?, reads: Boolean = true, ordinary: Set<Int> = emptySet()): Any? {
        val token = token() ?: throw HttpError(401, Messages.t("error.noToken"))
        return request(method, engineBase(config().engineUrl) + path, body, token, reads = reads, ordinary = ordinary)
    }

    // --- THE STATEMENT OF THE ASSIGNMENT A FILE ANSWERS ---

    // A read whose answer is an object, or no answer at all: a 2xx that is not the engine's
    // JSON has been counted already (`request`), and says nothing.
    private fun read(path: String, ordinary: Set<Int>): Map<String, Any?> =
        api("GET", path, null, ordinary = ordinary).asObject() ?: throw HttpError(0, Messages.t("error.networkError"))

    /**
     * The statement of the assignment this file's engine document answers — what the student is
     * asked to write — or null when it answers none: no engine document yet, one that is gone,
     * or one handed in to nothing.
     *
     * Three reads, each asked for by the student and none made otherwise: the document, which
     * says which assignment it answers; that assignment; the list of its handouts. Both
     * identifiers come from a server and go into a path: each is taken only in the shape of one.
     *
     * A 404 on the assignment says it has not started yet, or is gone; a 403 that this engine
     * does not let an agent read it. Both are answers (`STATEMENT_GONE`): raised as they come
     * for the panel to word, and not counted as refusals. A timed exam the teacher has not
     * started answers without a description (`exam_waiting`): its handouts are not even asked
     * for. Handouts the engine refuses to list leave a statement without them.
     */
    fun readStatement(documentId: String): StatementRead? {
        val engineId = engineIdOf(documentId) ?: return null
        val document = try {
            read("/api/documents/$engineId", DOCUMENT_GONE)
        } catch (err: HttpError) {
            if (err.status == 404 && !err.notJson) return null
            throw err
        }
        val assignmentId = document["assignment_id"].asText()?.takeIf { validStatementId(it) } ?: return null
        val assignment = read("/api/assignments/$assignmentId", STATEMENT_GONE)
        var attachments: Any? = null
        if (assignment["exam_waiting"] != true) {
            try {
                attachments = api("GET", "/api/assignments/$assignmentId/attachments", null, ordinary = STATEMENT_GONE)
            } catch (err: HttpError) {
                if (err.status !in STATEMENT_GONE || err.notJson) throw err
            }
        }
        return StatementRead(assignmentId, statementOf(assignment, attachments))
    }

    /**
     * The page of an assignment in the student's Certimens space — where its handouts open —
     * or null when the identifier is not one, or the engine's address is not one this agent
     * calls. Handed to the system's browser: built here from checked parts, never taken whole
     * from an answer.
     */
    fun assignmentUrl(assignmentId: String): String? {
        val engineUrl = config().engineUrl
        if (!validStatementId(assignmentId) || !engineUrlAllowed(engineUrl)) return null
        return trimUrl(engineUrl) + "/assignments/" + assignmentId
    }

    /**
     * Opens a pairing: the engine answers with a short code to show and a long one to poll
     * with. No password is asked for anywhere — an account that signs in through its
     * establishment's provider has none, and a password box in an IDE is the exact shape a
     * counterfeit plugin would take.
     */
    fun startPairing(engineUrl: String?): Pairing {
        val url = engineBase(if (engineUrl.isNullOrBlank()) DEFAULT_ENGINE_URL else engineUrl)
        val body = LinkedHashMap<String, Any?>()
        body["client"] = Messages.t("pair.clientJetbrains")
        val res = request("POST", "$url/api/auth/device", body, null).asObject() ?: emptyMap()
        val deviceCode = res["device_code"].asText()
        val userCode = res["user_code"].asText()
        if (deviceCode.isNullOrEmpty() || userCode.isNullOrEmpty()) throw HttpError(0, Messages.t("error.networkError"))
        return Pairing(
            url,
            deviceCode,
            userCode,
            verificationUri(res["verification_uri_complete"] ?: res["verification_uri"], url),
            host.now() + clamp(res["expires_in"], PAIRING_EXPIRES_S, 600) * 1000,
            clamp(res["interval"], PAIRING_INTERVAL_S, 5) * 1000,
        )
    }

    /**
     * Asks once whether a pairing has been confirmed. Returns the API token — kept on the pairing
     * until `completePairing` adopts it —, or null while nobody has confirmed yet; every other
     * refusal throws, because each means something the student has to be told.
     */
    fun pollPairing(pairing: Pairing): String? {
        pairing.token?.let { return it }
        try {
            val body = LinkedHashMap<String, Any?>()
            body["device_code"] = pairing.deviceCode
            val res = request("POST", engineBase(pairing.engineUrl) + "/api/auth/device/token", body, null, pending = true)
            val given = res.asObject()
            pairing.tokenId = engineId(given?.get("token_id"))
            pairing.userId = engineId(given?.get("user_id"))
            pairing.token = given?.get("token").asText()?.takeIf { it.isNotEmpty() }
            return pairing.token
        } catch (err: HttpError) {
            // Nobody has confirmed yet, or we asked again too soon: both are "keep waiting". A
            // 429 says the same thing from the layer in front of the engine. Either way the
            // next attempt waits five seconds longer, as RFC 8628 has it — unless the 429 says
            // itself how long to wait: that delay is then the next one (`pollDelay`).
            if (err.code == "device_slow_down" || err.status == 429) {
                val asked = err.retryAfter
                if (err.status == 429 && asked != null) pairing.waitMs = asked else pairing.intervalMs += SLOW_DOWN_MS
                return null
            }
            if (err.code == "device_authorization_pending") return null
            throw err
        }
    }

    /**
     * Completes a pairing with the token it was handed. Returns the account, or null when the
     * student cancelled meanwhile: that token is then revoked, not adopted. A failure throws and
     * leaves the token on the pairing, to be tried again (`adoptionRetryable`) or abandoned —
     * except where the password store refused it: nobody would hold it, so it is revoked here.
     */
    fun completePairing(pairing: Pairing): Config? {
        val token = pairing.token ?: return null
        val adopted = try {
            adoptToken(pairing, token)
        } catch (err: HttpError) {
            if (err.code == TOKEN_NOT_KEPT) abandonPairing(pairing)
            throw err
        }
        if (adopted == null) abandonPairing(pairing) else pairing.token = null
        return adopted
    }

    /**
     * Gives a pairing up. A token already handed over is revoked, best effort: dropped without a
     * word, it would live its 180 days with nobody holding it.
     */
    fun abandonPairing(pairing: Pairing) {
        val token = pairing.token ?: return
        pairing.token = null
        try {
            val url = engineBase(pairing.engineUrl)
            revoke(url, token) {
                pairing.tokenId.ifEmpty { newestId(request("GET", "$url/api/auth/tokens", null, token)) }
            }
        } catch (ignored: HttpError) {
            // left to expire
        }
    }

    /** Whether an adoption that failed this way is worth asking again: no answer, or "later". */
    fun adoptionRetryable(err: HttpError): Boolean =
        err.code != TOKEN_NOT_KEPT && (err.status == 0 || err.status == 429 || err.status >= 500)

    private fun engineId(value: Any?): String = value.asText()?.takeIf { ENGINE_ID.matches(it) } ?: ""

    // The id of the token just issued, when the engine did not return it with the token: the
    // newest of the list (docs/moteur.md).
    private fun newestId(tokens: Any?): String = engineId(tokens.asList()?.firstOrNull().asObject()?.get("id"))

    /**
     * Revokes the token presented, and says whether the engine holds it for dead. **Only its 204
     * says so**: a refusal, a proxy's page or no answer leave a token that may still be valid.
     * `tokenId` serves an older engine alone, which refuses this route to an agent.
     */
    private fun revoke(engineUrl: String, token: String, tokenId: () -> String): Boolean {
        try {
            request("POST", engineBase(engineUrl) + "/api/auth/logout", null, token, reads = false, expects = 204)
            return true
        } catch (err: HttpError) {
            if (err.status != 403 || err.code != "agent_scope_forbidden") return false
        }
        return revokeById(engineUrl, token, tokenId)
    }

    // The older engine's way: by the token's id, which may have been found by its place in a list
    // another agent headed meanwhile. So the engine is asked afterwards whether it still takes
    // this token, and only a 401 it wrote itself counts.
    private fun revokeById(engineUrl: String, token: String, tokenId: () -> String): Boolean {
        try {
            val url = engineBase(engineUrl)
            val id = tokenId()
            if (id.isEmpty()) return false
            try {
                request("DELETE", "$url/api/auth/tokens/$id", null, token, reads = false)
            } catch (err: HttpError) {
                // 404: no such token any more. Anything else, and it was not revoked.
                if (err.status != 404 || err.notJson) throw err
            }
            request("GET", "$url/api/auth/me", null, token, reads = false, quiet = true)
            return false
        } catch (err: HttpError) {
            return err.status == 401 && !err.notJson
        }
    }

    // Reads who the token belongs to, and keeps it in the password store. Whether the student
    // cancelled is asked last, under the lock: null when they did, and nothing was written.
    private fun adoptToken(pairing: Pairing, token: String): Config? {
        val url = engineBase(pairing.engineUrl)
        // An answer that is not the engine's says nothing of whose token this is.
        val me = request("GET", "$url/api/auth/me", null, token).asObject()
            ?: throw HttpError(0, Messages.t("error.networkError"))
        val tokens = request("GET", "$url/api/auth/tokens", null, token)
        val tokenId = pairing.tokenId.ifEmpty { newestId(tokens) }
        // Pairing again without signing out first replaces a token that is still alive: it is
        // revoked below, once the new one is kept, rather than left for its 180 days with its
        // id overwritten and nobody able to revoke it.
        val replacedToken = token()
        val replaced = config()
        val email = me["email"].asText() ?: ""
        val language = me["language"].asText() ?: ""
        val userId = engineId(me["id"]).ifEmpty { pairing.userId }

        val adopted = Config(
            url, email, me["display_name"].asText() ?: "", tokenId, language,
            // When this token expires ("" when it does not, or the engine does not say): a
            // date, not a credential. And whether the account is exempt from measurement.
            expiryOf(tokens, tokenId),
            me["measurement_exempt"] == true,
            userId,
        )
        // Under the lock: a send in flight would otherwise write its cursor and the documents
        // it created back over what is cleared here.
        val kept = withLock {
            if (pairing.cancelled) return@withLock false
            // Signing in again as somebody else — another account, or the same address on
            // another engine — without signing out first, leaves exactly the residue a
            // sign-out would have cleared, and no gesture forbids it. Same door. An
            // account is its id; the e-mail, which can change hands, only speaks where one of
            // the two ids is unknown. What cannot be shown to be the same account is another.
            val had = signedIn() || replaced.tokenId.isNotEmpty() || replaced.email.isNotEmpty()
            val sameAccount = if (userId.isNotEmpty() && replaced.userId.isNotEmpty()) userId == replaced.userId
            else email.isNotEmpty() && replaced.email == email
            val same = sameAccount && trimUrl(replaced.engineUrl) == url
            // The new token first: a password store that refuses it leaves the session as it was.
            val previous = credential()
            val name = storeToken(token)
            if (had && !same) clearAccountState()
            store.set("credential", name)
            if (previous != null) eraseToken(previous)
            store.set("signedIn", true)
            saveConfig(adopted)
            setStatus(Status("idle")) // clears any auth_error before the next send
            true
        }
        if (!kept) return null
        Messages.setLanguage(language, host.hostLanguage)
        // With the old token and at the old address: it is that engine that holds it.
        if (replacedToken != null && replacedToken != token) revoke(replaced.engineUrl, replacedToken) { replaced.tokenId }
        notifyListeners()
        return adopted
    }

    /**
     * Signs out. Returns whether the engine really destroyed the credential, rather than
     * whether we tried: the local wipe happens either way, but a student told their token was
     * revoked when it is still live has been told the one thing that would have made them act.
     */
    fun logout(): Boolean {
        val session = config()
        // Without a token to present nothing is asked, so nothing is known: not revoked.
        val token = token()
        val revoked = token != null && revoke(session.engineUrl, token) { session.tokenId }
        // Under the lock, like every write to the queue: a send in flight finishes first.
        withLock {
            dropToken()
            store.set("signedIn", false)
            clearAccountState()
            val kept = config()
            saveConfig(Config(kept.engineUrl, "", "", "", kept.language, null, false))
            setStatus(Status("unconfigured"))
        }
        notifyListeners()
        return revoked
    }

    // Everything the revoked token authorised on this installation, as opposed to the token
    // itself: the map of documents and a queued window would otherwise outlive it, and the
    // next account to pair would inherit them and send them under its own bearer.
    private fun clearAccountState() {
        accountEpoch++
        for (key in ACCOUNT_KEYS) store.set(key, null)
        refusals.clear()
        loadQueue()
        // Read or not, the files are emptied: what they hold was measured for the account
        // that ends here. A folder that refuses is asked again before anything is read from
        // it (`loadQueue`).
        try {
            queue.clear()
            unread = false
            purge = false
        } catch (ignored: IOException) {
            // emptied in memory all the same
            unread = true
            purge = true
        }
        queued = ArrayList()
        queuedHead = 0
        mirror()
    }

    // --- 3. FILES ---
    // Creates the file's engine document if needed. The name sent is the project-relative path:
    // an absolute one would carry the student's account name to the engine for nothing.
    private fun ensureDocument(engineIds: LinkedHashMap<String, Any?>, item: Map<String, Any?>): String {
        val documentId = item["documentId"] as String
        // Checked again: the map was read from a file, and the id goes into a path.
        engineId(engineIds[documentId]).takeIf { it.isNotEmpty() }?.let { return it }
        val id = createDocument(item["documentName"].asText() ?: documentId)
        engineIds[documentId] = id
        // A copy: this map goes on being written in for the rest of the drain, and what the
        // store holds is read — and written to disk — from other threads.
        store.set("engineIds", LinkedHashMap(engineIds))
        notifyListeners()
        return id
    }

    // The engine refuses a name the account already holds (`document_name_taken`). Nobody is
    // watching a document created from a sealed window, so a free name is taken instead, once.
    // And the name is cut to what the engine takes: a path deeper than that would be refused
    // for ever, and its windows with it.
    private fun createDocument(name: String): String {
        val clipped = name.take(DOCUMENT_NAME_MAX)
        try {
            val created = try {
                post(clipped)
            } catch (err: HttpError) {
                if (err.code != "document_name_taken") throw err
                post(freeName(clipped, host.now()))
            }
            return created.asObject()?.get("id").asText()?.takeIf { ENGINE_ID.matches(it) }
                ?: throw HttpError(0, Messages.t("error.networkError"))
        } catch (err: HttpError) {
            err.creation = true
            throw err
        }
    }

    private fun post(name: String): Any? {
        val body = LinkedHashMap<String, Any?>()
        body["name"] = name
        return api("POST", "/api/documents", body)
    }

    // --- 4. THE BODY ---
    // The one body the engine reads (docs/moteur.md, « Le corps de mesure »): the envelope names
    // the session and says when it left; the windows follow, as the sensor sealed them. The key
    // order is the contract's, and nothing is indented.
    internal fun envelopeOf(items: List<Map<String, Any?>>): Map<String, Any?> {
        val envelope = LinkedHashMap<String, Any?>()
        envelope["session"] = items[0]["session"]
        envelope["sent"] = host.now()
        envelope["windows"] = items.map { windowOf(it) }
        return envelope
    }

    // A window, rebuilt key by key from what the queue holds: what was read back from a file is
    // data, and only the keys named here ever leave. **Absent is not zero**: a block or a key
    // the sensor did not write is not written here either.
    private fun windowOf(item: Map<String, Any?>): Map<String, Any?> {
        val sealed = item["window"].asObject() ?: emptyMap()
        val window = LinkedHashMap<String, Any?>()
        for (key in listOf("seq", "at", "mono", "ms", "why")) window[key] = sealed[key]
        if (item["offline"] == true) window["offline"] = true
        window["active"] = sealed["active"]
        window["runs"] = (sealed["runs"].asList() ?: emptyList()).map { ArrayList<Any?>(it.asList() ?: emptyList()) }
        val counts = LinkedHashMap<String, Any?>()
        val kept = sealed["counts"].asObject() ?: emptyMap()
        for (key in COUNT_KEYS) kept[key].asWhole()?.let { counts[key] = it }
        window["counts"] = counts
        sealed["flight"].asObject()?.let { flight ->
            val block = LinkedHashMap<String, Any?>()
            block["med"] = flight["med"]
            block["mad"] = flight["mad"]
            block["bins"] = ArrayList(flight["bins"].asList() ?: emptyList())
            window["flight"] = block
        }
        sealed["text"].asObject()?.let { text ->
            val block = LinkedHashMap<String, Any?>()
            block["len"] = text["len"]
            val span = listOf("since", "at", "cut", "add")
            if (span.all { text[it].asWhole() != null }) {
                for (key in span) block[key] = text[key]
                text["kept"].asWhole()?.let { block["kept"] = it }
            }
            window["text"] = block
        }
        val sum = LinkedHashMap<String, Any?>()
        val sums = sealed["sum"].asObject() ?: emptyMap()
        for (key in listOf("keys", "chars", "pastes")) sum[key] = sums[key]
        window["sum"] = sum
        return window
    }

    // What leaves in one request, starting at `from`: one window, or — when it was sealed
    // while the engine did not answer — the run of such windows that follows it, of the same
    // session and the same file, in ascending rank, BATCH_MAX_WINDOWS at most.
    private fun batchFrom(waiting: List<Map<String, Any?>>, from: Int): List<Map<String, Any?>> {
        val first = waiting[from]
        val batch = arrayListOf(first)
        if (first["offline"] != true) return batch
        while (batch.size < BATCH_MAX_WINDOWS) {
            val next = waiting.getOrNull(from + batch.size) ?: break
            if (next["offline"] != true || !sendable(next) || next["session"] != first["session"] ||
                next["documentId"] != first["documentId"] || seqOf(next) <= seqOf(batch.last())
            ) break
            batch.add(next)
        }
        return batch
    }

    private fun seqOf(item: Map<String, Any?>): Long = item["window"].asObject()?.get("seq").asWhole() ?: -1

    // The engine no longer has the document (deleted from the student's space): it is created
    // again, once, and the same windows go to the new one.
    private fun pushBatch(engineIds: LinkedHashMap<String, Any?>, items: List<Map<String, Any?>>) {
        val item = items[0]
        var attempt = 0
        while (true) {
            val engineId = ensureDocument(engineIds, item)
            try {
                api("POST", "/api/documents/$engineId/metrics", envelopeOf(items), reads = false)
                return
            } catch (err: HttpError) {
                if (err.status != 404 || err.notJson || attempt > 0) throw err
                engineIds.remove(item["documentId"])
                store.set("engineIds", LinkedHashMap(engineIds))
            }
            attempt++
        }
    }

    // --- 5. THE QUEUE ---
    /**
     * A sealed window joins the queue, and the queue is sent if the engine is thought to
     * answer. Called from the background thread: it may reach the network. `send` false only
     * queues: the IDE is closing, and a window must reach the disk before the process ends.
     * `account` is the `accountEpoch` it was measured under: another one since, and the window
     * belongs to nobody who is here to send it.
     */
    fun enqueue(item: Sealed, send: Boolean = true, account: Int = accountEpoch) {
        val queuedNow = withLock {
            loadQueue()
            if (account != accountEpoch) return@withLock false
            // An exempt account is not measured: the engine would answer 201 and discard.
            // Nor is a document its author closed.
            if (exempt() || !signedIn() || closed(item.documentId)) return@withLock false
            val status = status()
            // Sealed while the last attempt got no answer at all: the window says so
            // (`offline`), and it is that word which lets a queue caught up later go in
            // batches. Decided here, once: it describes when the window was sealed.
            val unreachable = status.state == "offline" && !status.reached
            val entry = LinkedHashMap<String, Any?>()
            entry["documentId"] = item.documentId
            entry["documentName"] = item.documentName
            entry["session"] = item.session
            entry["window"] = item.window
            if (unreachable) entry["offline"] = true
            val dropped = pending() + 1 - MAX_QUEUE
            if (dropped > 0) {
                // The oldest go first, and each one is counted: a queue that drops says so.
                for (n in 0 until dropped) count("queue.dropped")
                rewriteQueue((waiting() + entry).takeLast(MAX_QUEUE))
            } else {
                appendQueue(entry)
            }
            true
        }
        // Said only when something waits that did not: a window refused changes nothing.
        if (queuedNow) notifyListeners()
        if (!queuedNow || !send) return
        val status = status()
        // Not sent while the engine refuses the token or does not answer: the loop's own pace
        // is what retries, not each keystroke burst.
        if (status.state == "auth_error" || (status.state == "offline" && !status.reached)) return
        drain()
    }

    private fun failureStatus(err: HttpError): Status {
        // Only a 401 the engine wrote says anything of the token: a proxy asking for its own
        // sign-in answers one too, and the queue waits behind it like behind any other wall.
        if (err.status == 401 && !err.notJson) return Status("auth_error", Messages.t("error.credentials"))
        val asked = err.retryAfter
        val retryAt = if ((err.status == 429 || err.status == 503) && asked != null) host.now() + asked else null
        return Status("offline", err.message ?: "", err.status != 0, retryAt)
    }

    /**
     * Sends what waits, oldest first. `force` is the student's "send now": it does not wait
     * for the instant a `Retry-After` named, nor for a refused document's turn to come back.
     *
     * **A document the engine refuses holds back its own windows only** (`refusesDocument`): they
     * are set aside in their order, asked for again REFUSED_RETRY_MS later, and the other files'
     * windows go. While something is set aside the cursor stays where it is — it counts a head,
     * and skipping over a held window would lose it — and the queue is rewritten at the end:
     * stopped in between, windows go again, never skipped.
     */
    fun drain(force: Boolean = false) {
        // The loop comes through here every minute: the listeners are told when what they
        // show changed — the status and a document created say so themselves — and not at
        // each turn, which would have the tool window rebuilt under the student's hands.
        val waited = waitingCount
        withLock {
            loadQueue()
            if (token() == null) {
                setStatus(Status("unconfigured"))
                return@withLock
            }
            if (!force && retryAt() != null) return@withLock
            val engineIds = map("engineIds")
            val waiting = waiting()
            var sent = 0
            var alone = false
            val held = ArrayList<Map<String, Any?>>()
            val refusedNow = HashSet<String>()
            var lastRefusal: HttpError? = null
            var goneBehind = 0
            fun gone(count: Int) {
                sent += count
                if (held.isEmpty()) advanceQueue(count) else goneBehind += count
            }
            fun settle() {
                if (goneBehind > 0) rewriteQueue(held + waiting.subList(sent, waiting.size))
            }
            while (sent < waiting.size) {
                if (!sendable(waiting[sent])) {
                    // Not a measurement window: dropped, never sent.
                    gone(1)
                    continue
                }
                val documentId = waiting[sent]["documentId"] as String
                if (closed(documentId)) {
                    // Closed during this very drain: all that waits for it goes, unsent.
                    gone(1)
                    continue
                }
                val refusal = refusals[documentId]
                if (refusal != null && (documentId in refusedNow || (!force && leftAside(refusal)))) {
                    held.add(waiting[sent])
                    lastRefusal = refusal.error
                    sent++
                    continue
                }
                val batch = if (alone) listOf(waiting[sent]) else batchFrom(waiting, sent)
                alone = false
                try {
                    pushBatch(engineIds, batch)
                    refusals.remove(documentId)
                } catch (err: HttpError) {
                    // The document, not the window: noted, and the loop drops what waits for it.
                    if (closedRefusal(err)) {
                        val closed = map("closed")
                        closed[documentId] = engineIds[documentId]
                        store.set("closed", closed)
                        continue
                    }
                    // 400, 409 and 413 are final for the window: resending it would be refused
                    // again, for ever, and everything behind it would wait. A refusal of the
                    // document — its creation above all, which says nothing of the window —
                    // sets its windows aside. Anything else stops the loop and keeps the queue.
                    // So does a 400 or a 409 the engine did not write (`notJson`, a proxy's
                    // page) — not a 413, which the front of the engine answers in HTML too: a
                    // body too large stays too large.
                    val foreign = err.notJson && err.status != 413
                    val rejected = if (err.creation || foreign) null else windowRejection(err.status, err.code)
                    if (rejected == null) {
                        if (refusesDocument(err)) {
                            refusals[documentId] = Refusal(err, host.now() + REFUSED_RETRY_MS)
                            refusedNow.add(documentId)
                            continue
                        }
                        settle()
                        setStatus(failureStatus(err))
                        return@withLock
                    }
                    // A batch is refused whole for one bad window (or for its size): its
                    // windows go again one by one, so that only the bad one is given up.
                    if (batch.size > 1) {
                        alone = true
                        continue
                    }
                    // Given up, and counted with what gave it up: a loss the student never sees.
                    count(rejected)
                }
                gone(batch.size)
            }
            val refused = lastRefusal
            if (refused != null) {
                settle()
                setStatus(failureStatus(refused))
                return@withLock
            }
            // Everything left: the file is emptied rather than left to grow behind its cursor.
            if (sent > 0) rewriteQueue(emptyList())
            setStatus(Status("synced"))
        }
        if (waitingCount != waited) notifyListeners()
    }

    // Whether a refused document's turn has not come back yet. An instant further away than the
    // delay itself is a clock that moved, and is not obeyed.
    private fun leftAside(refusal: Refusal): Boolean = refusal.until - host.now() in 1L..REFUSED_RETRY_MS.toLong()

    // --- 6. WHAT THE AGENT SAYS OF ITSELF ---
    /** One more of `event`. A word outside the vocabulary is not counted. */
    fun count(event: String) {
        if (event !in TELEMETRY_EVENTS) return
        synchronized(counters) {
            val counts = map("telemetry")
            bump(counts, event)
            store.set("telemetry", counts)
        }
    }

    private fun bump(counts: MutableMap<String, Any?>, event: String) {
        counts[event] = Math.min((counts[event].asWhole() ?: 0L) + 1, TELEMETRY_MAX_COUNT.toLong())
    }

    /**
     * The states read when a report is due rather than events: how many windows wait, how long
     * the oldest has waited, how far this clock is from the engine's. One of each family at
     * most, its brackets exclusive, so that a stuck queue shows report after report without a
     * number or an age leaving the machine. A sample **replaces** the previous one — each word
     * set to 1, never added to — so a report that did not leave does not say the same state twice
     * at the next one. Called under `counters`; says whether it changed anything.
     */
    private fun sample(counts: MutableMap<String, Any?>, now: Long): Boolean {
        val before = HashMap(counts)
        sampleInto(counts, now)
        return counts != before
    }

    private fun sampleInto(counts: MutableMap<String, Any?>, now: Long) {
        for (event in TELEMETRY_SAMPLED) counts.remove(event)
        val waiting = waitingCount
        if (waiting >= BACKLOG_MANY) mark(counts, "queue.backlog_100")
        else if (waiting >= BACKLOG_SOME) mark(counts, "queue.backlog_10")
        val oldest = oldestWaiting()
        if (oldest != null) {
            val age = now - oldest
            if (age >= STALE_DAY_MS) mark(counts, "queue.stale_1d")
            else if (age >= STALE_HOUR_MS) mark(counts, "queue.stale_1h")
        }
        // An answer is sampled once: the next report reads only what arrives after this one.
        val offset = clockOffset ?: return
        clockOffset = null
        if (offset >= CLOCK_FAR_MS) mark(counts, "clock.ahead_5m")
        else if (offset >= CLOCK_AHEAD_MS) mark(counts, "clock.ahead_1m")
        else if (offset <= -CLOCK_FAR_MS) mark(counts, "clock.behind_5m")
    }

    private fun mark(counts: MutableMap<String, Any?>, event: String) {
        counts[event] = 1L
    }

    /**
     * Called once per start of the IDE: counts the start, and an installation or an update
     * when the build is not the one last seen. Returns the version this start updated from —
     * "" when it is the same build or a first installation.
     */
    fun noteStart(): String {
        val seen = store.get("telemetryVersion").asText() ?: ""
        val known = seen.isNotEmpty() || store.get("config") != null || signedIn()
        var updatedFrom = ""
        if (host.version.isNotEmpty() && seen != host.version) {
            count(if (known) "updated" else "installed")
            store.set("telemetryVersion", host.version)
            if (known) updatedFrom = seen.ifEmpty { "?" }
        }
        count("started")
        return updatedFrom
    }

    /** An exception of our own: counted, and where it broke kept — never what it said. */
    fun countRuntime(err: Throwable) {
        if (err is HttpError) return
        count("error.runtime")
        val fault = faultOf(err.javaClass.simpleName ?: "", err.stackTrace)
        synchronized(counters) {
            val faults = storedFaults()
            val known = faults.firstOrNull { it.key() == fault.key() }
            if (known != null) known.count = Math.min(known.count + 1, TELEMETRY_MAX_COUNT)
            else if (faults.size < TELEMETRY_MAX_FAULTS) faults.add(fault)
            else return
            saveFaults(faults)
        }
    }

    private fun storedFaults(): ArrayList<Fault> {
        val faults = ArrayList<Fault>()
        for (kept in store.get("telemetryFaults").asList() ?: emptyList()) {
            if (faults.size >= TELEMETRY_MAX_FAULTS) break
            val fault = kept.asObject() ?: continue
            // Read back from a file: a type that is not one is not sent.
            val type = fault["type"].asText()?.takeIf { FAULT_TYPE.matches(it) } ?: continue
            val frames = fault["frames"].asList()?.filterIsInstance<String>() ?: continue
            val count = fault["count"].asWhole()?.takeIf { it > 0 } ?: continue
            faults.add(Fault(type, frames.take(TELEMETRY_MAX_FRAMES), Math.min(count, TELEMETRY_MAX_COUNT.toLong()).toInt()))
        }
        return faults
    }

    // A fault as the state file keeps it; the report reads it back into Faro's shape.
    private fun faultBody(fault: Fault): Map<String, Any?> {
        val body = LinkedHashMap<String, Any?>()
        body["type"] = fault.type
        body["frames"] = fault.frames
        body["count"] = fault.count
        return body
    }

    private fun saveFaults(faults: List<Fault>) {
        store.set("telemetryFaults", faults.map { faultBody(it) })
    }

    // A kept fault as a Faro exception: never a message (`value` is always empty), the count as
    // text in the context.
    private fun faroException(fault: Fault): Map<String, Any?> {
        val stacktrace = LinkedHashMap<String, Any?>()
        stacktrace["frames"] = fault.frames.mapNotNull { faroFrame(it) }
        val body = LinkedHashMap<String, Any?>()
        body["type"] = fault.type
        body["value"] = ""
        body["stacktrace"] = stacktrace
        body["context"] = mapOf("count" to fault.count.toString())
        return body
    }

    // The report in the Faro receiver's format, written by hand: who speaks in `meta.app`, the
    // counters as one `agent.counters` measurement with the host it runs in, the faults as
    // exceptions. Nothing else in `meta` — no user, no session, no page.
    private fun faroBody(events: Map<String, Any?>, faults: List<Fault>): Map<String, Any?> {
        val app = LinkedHashMap<String, Any?>()
        app["name"] = AGENT_KIND
        app["namespace"] = "certimens-agents"
        app["version"] = host.version
        val meta = LinkedHashMap<String, Any?>()
        meta["sdk"] = mapOf("name" to "certimens-agent", "version" to "1")
        meta["app"] = app
        val context = LinkedHashMap<String, Any?>()
        for ((key, value) in listOf("host" to host.hostName, "host_version" to host.hostVersion, "os" to host.os)) {
            val kept = hostContextValue(value)
            if (kept.isNotEmpty()) context[key] = kept
        }
        val measurement = LinkedHashMap<String, Any?>()
        measurement["type"] = "agent.counters"
        measurement["values"] = events
        if (context.isNotEmpty()) measurement["context"] = context
        val body = LinkedHashMap<String, Any?>()
        body["meta"] = meta
        body["measurements"] = listOf(measurement)
        if (faults.isNotEmpty()) body["exceptions"] = faults.map { faroException(it) }
        return body
    }

    /**
     * Sends the counters to the engine's Faro receiver, at most every TELEMETRY_FLUSH_MS, and no
     * agent header: the agent and its version are in the body. Paired, to TELEMETRY_PATH with the
     * token held at the time of the send as a bearer — the engine checks it, then strips it
     * before writing the report, so what is kept does not name the account. Unpaired, to
     * TELEMETRY_ANONYMOUS_PATH of the configured address — the default one unless the student
     * changed it — with no token: an install that never pairs, or that fails before it does, is
     * otherwise never heard of. Nothing identifying is added for it — no install id, no machine
     * name, no account —: the same body, and reports that cannot be linked to one another. An
     * address the agent refuses gets nothing. What was sent is taken off what is kept once the
     * receiver has taken it (any 2xx; it answers 202), or on a 400 or 413, which resending would
     * only repeat; anything else — 401, 429, 5xx, a 404 from an engine without a receiver — or no
     * answer keeps it for the next report. A 401 here is not the API's: it is not counted as
     * `error.auth` and does not touch the session or the status; the next call of the agent's
     * work finds out, and the counters leave once the token is gone (anonymously) or with the
     * next pairing's.
     */
    fun reportTelemetry() {
        val events = LinkedHashMap<String, Any?>()
        var faults: List<Fault> = emptyList()
        val now = host.now()
        if (!due(now)) return
        // Read before the states are sampled: a report that cannot leave samples nothing.
        // Unpaired, the readings say nothing unless there is something real: the queue is empty
        // by construction, and the clock is read only off an answer the engine gave — a
        // pairing's.
        val engineUrl = config().engineUrl
        val token = token()
        if (!engineUrlAllowed(engineUrl)) return
        synchronized(counters) {
            if (reporting || !due(now)) return
            val stored = map("telemetry")
            if (sample(stored, now)) store.set("telemetry", stored)
            for (event in TELEMETRY_EVENTS) {
                val n = stored[event].asWhole() ?: continue
                if (n > 0) events[event] = n
            }
            if (events.isEmpty()) return
            faults = storedFaults()
            reporting = true
        }
        try {
            store.set("telemetryAt", now)
            // Not through `request`: the report is never counted, and its refusals are not the
            // API's (a 401 here leaves the session alone). Not `headers` either: no agent header.
            val headers = if (token != null) {
                mapOf("Content-Type" to "application/json", "Authorization" to "Bearer $token")
            } else {
                mapOf("Content-Type" to "application/json")
            }
            val path = if (token != null) TELEMETRY_PATH else TELEMETRY_ANONYMOUS_PATH
            val status = try {
                host.transport.send("POST", trimUrl(engineUrl) + path, headers, Json.write(faroBody(events, faults)), REQUEST_TIMEOUT_MS).status
            } catch (ignored: IOException) {
                0 // no answer: kept for the next report
            }
            if (status !in 200..299 && status != 400 && status != 413) return
            synchronized(counters) {
                val counts = map("telemetry")
                val left = LinkedHashMap<String, Any?>()
                for (event in TELEMETRY_EVENTS) {
                    val rest = (counts[event].asWhole() ?: 0L) - (events[event].asWhole() ?: 0L)
                    if (rest > 0) left[event] = rest
                }
                store.set("telemetry", left)
                val sent = faults.associate { it.key() to it.count }
                val rest = storedFaults()
                for (fault in rest) fault.count -= sent[fault.key()] ?: 0
                saveFaults(rest.filter { it.count > 0 })
            }
        } finally {
            synchronized(counters) { reporting = false }
        }
    }

    // Whether TELEMETRY_FLUSH_MS have passed since the last report (or the clock went back).
    private fun due(now: Long): Boolean {
        val last = store.get("telemetryAt").asWhole() ?: 0L
        return now < last || now - last >= TELEMETRY_FLUSH_MS
    }

    // --- 7. REPORTING A PROBLEM ---
    /**
     * The link of « Signaler un problème »: the engine's help form, prefilled with the state
     * of this agent. States and counters only — never a file name, a path, a token or an
     * address other than the engine's origin.
     */
    fun reportUrl(hostName: String, os: String, paused: Boolean): String {
        val config = config()
        val status = status()
        val telemetry = map("telemetry")
        val counters = TELEMETRY_EVENTS.mapNotNull { event ->
            val n = telemetry[event].asWhole() ?: 0L
            if (n > 0) "$event=$n" else null
        }
        val state = if (Regex("^[a-z_]+$").matches(status.state)) status.state else ""
        val values = LinkedHashMap<String, Any?>()
        values["agent"] = agentDeclaration()
        values["host"] = hostName
        values["os"] = os
        values["language"] = Messages.currentLanguage()
        values["engine"] = originOf(config.engineUrl)
        values["signed_in"] = if (signedIn()) "yes" else "no"
        values["paused"] = if (paused) "yes" else "no"
        values["status"] = if (state == "offline") state + (if (status.reached) " (reached)" else " (unreachable)") else state
        values["queued"] = pending()
        values["counters"] = if (counters.isEmpty()) "none" else counters.joinToString(" ")
        values["at"] = Instant.ofEpochMilli(host.now()).truncatedTo(ChronoUnit.SECONDS).toString()
        val block = reportBlock(values)
        val base = (if (engineUrlAllowed(config.engineUrl)) originOf(config.engineUrl) else "").ifEmpty { DEFAULT_ENGINE_URL }
        val details = URLEncoder.encode(block, StandardCharsets.UTF_8.name()).replace("+", "%20")
        return "$base/$REPORT_FRAGMENT?kind=problem&details=$details"
    }

    // --- 8. THE LOOP ---
    /** One turn of the loop the host runs every RETRY_MS, on its background thread. */
    fun tick() {
        try {
            if (signedIn()) Messages.setLanguage(config().language, host.hostLanguage)
            drain()
            readTokenExpiry()
            reportTelemetry()
        } catch (err: Exception) {
            // Every exception, not only the runtime's: this client's own (HttpError,
            // JsonException) are not RuntimeExceptions, and one that left this function would
            // end the host's schedule for good, without a word.
            countRuntime(err)
        }
    }
}
