// Certimens — writing agent, background: pushes measurement windows to the engine.
//
// Each document (Google Docs, Word Online, Overleaf, a page the student added) is tied to an engine document (created on the first send via
// POST /api/documents, then remembered). Measurements are sent to POST /api/documents/:id/metrics,
// authenticating with an API token (Bearer) obtained by pairing (see PAIRING below) and kept in
// place of a password, which is never asked for. When offline, they stay in a persisted queue
// (chrome.storage.local) and are resent every minute.

// The constants the pages share with this worker, the shared dictionary, then the problem
// report's block, shared with the Word pane. Chrome runs this as a service worker and imports
// them here; Firefox runs it as an event page and loads them from the manifest's
// background.scripts, where importScripts does not exist.
if (typeof importScripts === 'function') importScripts('constants.js', 'i18n.js', 'rules.js', 'report.js');

const RETRY_ALARM = 'certimens-retry';
const MAX_QUEUE = 5000;
// The engine caps a request body at 25 MiB; in base64, the .docx grows by a third.
const MAX_UPLOAD_BASE64 = 24 * 1024 * 1024;
// How long a call may stay unanswered; an upload carries megabytes and is given longer.
const REQUEST_TIMEOUT_MS = 30 * 1000;
const UPLOAD_TIMEOUT_MS = 5 * 60 * 1000;
// What the engine says of how long a pairing is valid, bounded: [lowest, highest], in seconds.
const PAIRING_EXPIRES_S = [30, 1800];
const clamp = (value, bounds, fallback) => Math.min(Math.max(Number(value) || fallback, bounds[0]), bounds[1]);
// The longest name the engine takes for a document, and the longest of the two things a page
// hands over that are stored as they come: the document's local identity — an address, for a
// site the student added — and its window's timeline, which the sensor seals at this size.
const DOCUMENT_NAME_MAX = 255;
const DOCUMENT_ID_MAX = 2048;
const WINDOW_RUNS_MAX = 512;
// How many documents' titles are remembered: a title is chosen by the page, and a site the
// student added has as many pages as it likes.
const TITLES_MAX = 500;
// A document the engine refuses to create is set aside with its windows (see `drain`): asked
// again after this long, or at once by "send now", and never holding more of the queue than this.
const ASIDE_RETRY_MS = 10 * 60 * 1000;
const ASIDE_MAX_WINDOWS = 500;
// The name a document takes when the engine refuses the one its page gave it.
const NEUTRAL_NAME = 'Document';

// --- WHAT THE ENGINE KNEW AND THE AGENT DID NOT SAY ---
// (docs/moteur.md, "Ce que l'agent dit à l'étudiant de ce que le moteur sait".) Everything read
// here comes from a server whose address the student may change: it is checked for shape before
// it is kept, and never trusted past a bound of our own.

// TOKEN_EXPIRY_WARN_DAYS, the bounds of a `Retry-After` and the helpers that read both
// (`retryAfterMs`, `stillWaiting`, `tokenExpiry`, `tokenDaysLeft`) are in rules.js, shared with
// the Word task pane.

// --- THE MEASUREMENT BODY ---
//
// There is one body and it has no version (docs/moteur.md, "Le corps de mesure"):
// `{session, sent, windows}`. A window sealed by the sensor is numbered within a session and
// arrives here already in the shape the engine reads; this worker checks it, queues it, and lays
// its keys out again on the way out. It leaves one window per request when it is live, and up to
// BATCH_MAX_WINDOWS of one session when the queue is catching up after an outage. The engine
// refuses a longer batch.
//
// No refusal makes this agent change body: a 400, a 409 or a 413 drops the window (a 409
// `document_closed`, every window of the document: see A CLOSED DOCUMENT), and that is all
// — when the engine wrote it. A 400 or a 409 in another body (a proxy's page) leaves it queued.
const BATCH_MAX_WINDOWS = 64;
// What a session id looks like. The id arrives in a message from a page, and it goes into a
// request made with the student's token: it is checked here like every other field that does.
const SESSION_ID = /^[A-Za-z0-9_-]{16,64}$/;
// The six words a window may give for why it was sealed. Held by the engine; the sensor
// translates its own triggers into them (content.js, WIRE_FLUSH_REASONS).
const WHY = new Set(['idle', 'volume', 'save', 'focus', 'away', 'end']);
// The order the keys leave in, block by block. A window drained from the queue was read back
// from `chrome.storage.local`, which does not promise the order it was written in: the keys are
// laid out again from these lists, so a live window and a queued one are the same bytes. They
// are also the whole vocabulary: a key that is not listed is not sent, and the engine refuses
// one it does not know.
// `rewrites` is the one a sensor may leave out: it is sent only from a page where the removed
// text can be read (content.js, REWRITTEN MATTER), and an absent key stays absent here.
const COUNT_KEYS = ['corrections', 'reformulations', 'revisions', 'jumps', 'exits', 'back_keys', 'back_chars', 'rewrites'];
const TEXT_SPAN_KEYS = ['since', 'at', 'cut', 'add'];
const SUM_KEYS = ['keys', 'chars', 'pastes'];

// --- HOW THIS AGENT NAMES ITSELF ---
//
// Every call to the engine carries `X-Certimens-Agent: <kind>/<version>`. The engine stores it
// beside each measurement — so whoever reads the copy is told it was written with this extension
// and which build of it — and flags a push that names nothing, because every agent speaks up.
//
// It proves nothing, and it is not meant to: this source is public, so the header can be copied
// out of it. What it buys is **precision**, which the transport signature cannot give (that one
// says "a browser extension", never which one, never which build), and what keeps it honest is
// that the engine checks the two against each other. Sending it costs nothing and omitting it
// would raise a signal on every honest window — a signal that fires on everything says nothing.
//
// This is the same declaration the four other agents make, with the same header and the same
// shape; `make check` compares the five.
const AGENT_HEADER = 'X-Certimens-Agent';
const AGENT_KIND = 'browser';
// The charset the engine accepts for a build label, applied here rather than trusted: a version
// outside it makes the whole declaration unreadable, and the manifest is not the only thing that
// has ever written that field.
const AGENT_VERSION_MAX = 32;

/** This build's label, as the manifest names it and reduced to that charset: '' when it names none. */
function agentVersion() {
    const version = (chrome.runtime.getManifest?.() || {}).version || '';
    return version.replace(/[^A-Za-z0-9._+-]/g, '').slice(0, AGENT_VERSION_MAX);
}

/** The declaration this agent sends: its kind, and its build when the host names one. */
function agentDeclaration() {
    const label = agentVersion();
    return label ? `${AGENT_KIND}/${label}` : AGENT_KIND;
}

class HttpError extends Error {
    constructor(status, message, code) {
        super(message);
        this.status = status;
        // The engine names the rule that refused the request ({"code", "error"}): a 400 says
        // which one, instead of being read as "this engine is too old".
        this.code = code || '';
        // Set when what failed is the creation of a document, not what was to be sent to it.
        this.creation = false;
        // On a 429 or a 503: the delay its `Retry-After` asked for, in milliseconds, already
        // clamped (`retryAfterMs`). Null when the header is absent or unreadable.
        /** @type {number | null} */
        this.retryAfter = null;
        // Set when the refusal's body is not the engine's JSON: a captive portal, a proxy
        // answering in its place (`error.not_json`). Such a refusal says nothing of a window.
        this.notJson = false;
    }
}

// Whether a refusal is about what was asked, and asking again would only draw it again: the
// status says so. No answer, a token refused, a limiter or an engine that failed do not.
function lastingRefusal(err) {
    return err instanceof HttpError && err.status >= 400 && err.status < 500 && ![401, 408, 429].includes(err.status);
}

// --- 1. STORAGE ---
// chrome.storage.local is a bag of keys with no shape of its own. types/storage.d.ts is that
// shape — the only description of it there is — and these two are where it is applied: every
// read of the stored state goes through one of them.
// `keys` is left loose on purpose: storage.get has an overload per shape of argument, and a
// union of them matches none. What the shape buys is the answer, not the question.
/** @type {(keys: any) => Promise<CertimensStored>} */
const stored = (keys) => chrome.storage.local.get(keys);
/** @type {(keys: any) => Promise<CertimensSession>} */
const sessionStored = (keys) => chrome.storage.session.get(keys);

// --- WHAT A CONTENT SCRIPT MAY READ ---
// `chrome.storage.local` holds the token, a pairing's device code and the queue, and by default
// every content script reads it — including the one running on an address the student added,
// which may be any page, plain `http:` included. A content script runs in that page's renderer:
// whatever it can read, a compromised renderer can read too. So where the browser allows it,
// the area is closed to everything but the extension's own contexts, and the sensors are given
// the five keys they need another way: read by message (CERTIMENS_SENSOR_STATE, a request a
// sensor may make), and told of every change by a message to every tab (tellSensors).
//
// Set at every start of this worker, because nothing promises the level outlives it, and
// feature-detected: Firefox has no `setAccessLevel` at all, Safari only takes it for the
// session area before 27.2 (and refuses it for this one). Where it is missing or refused,
// nothing changes: the sensors read the area and hear its changes themselves, as they always did
// (docs/extension-navigateur.md, "Le jeton hors de portée des content scripts").
const SENSOR_KEYS = ['debug', 'paused', 'signedIn', 'sites', 'accountEpoch'];

function lockStorage() {
    return Promise.resolve()
        .then(() => {
            const local = /** @type {any} */ (chrome.storage.local);
            if (typeof local.setAccessLevel !== 'function') return false;
            return local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).then(() => true);
        })
        .catch(() => false);
}

// Whether the area is closed to the content scripts in this browser, for this run of the worker.
const storageLocked = lockStorage();

// What a sensor reads when it starts: three booleans and the number of the account's session,
// and nothing else of the storage — named one by one, like `publicPairing`, so a key added later
// is not handed over by default.
async function sensorState() {
    const { debug, paused, signedIn, accountEpoch } = await stored(['debug', 'paused', 'signedIn', 'accountEpoch']);
    return { debug: !!debug, paused: !!paused, signedIn: !!signedIn, accountEpoch: accountEpoch || 0 };
}

// A change to one of the sensors' keys, carried to every open tab, all frames: the content
// scripts can no longer hear it from the storage. A suspension and a sign-out must reach an open
// document at once: measuring stops there, and the window in progress is sealed — which, after a
// sign-out, the queue then refuses (see CERTIMENS_LOGOUT). Only the five keys, as `{ key: { newValue } }`. A tab without a sensor
// answers nothing, which is not an error. Where the area is still open to them, they hear the
// change themselves and nothing is sent.
async function tellSensors(changes) {
    /** @type {Record<string, { newValue: unknown }>} */
    const forSensors = {};
    for (const key of SENSOR_KEYS) {
        if (changes[key]) forSensors[key] = { newValue: changes[key].newValue };
    }
    if (Object.keys(forSensors).length === 0 || !(await storageLocked)) return;
    const tabs = await chrome.tabs.query({});
    await Promise.all(tabs.map((tab) => (tab.id === undefined ? null
        : Promise.resolve(chrome.tabs.sendMessage(tab.id, { type: 'CERTIMENS_SENSOR_STATE', changes: forSensors }))
            .catch(() => {}))));
}

async function getConfig() {
    const { config } = await stored('config');
    // token: API token (Bearer) obtained by pairing and kept in place of a password — none is
    // ever asked for. tokenId: its id, used to revoke the token at logout.
    // language: the account's own, read from GET /api/auth/me once paired, so the popup and the
    // options page open in the language the student chose in their Certimens space.
    // tokenExpiresAt: when the token expires (ISO, '' when it does not) — absent, and not '', on
    // an install paired before it was read (see `learnTokenExpiry`). exempt: the account is
    // exempt from measurement, as the last GET /api/auth/me said. Neither has a default here:
    // "never read" must stay distinguishable from "read, and nothing".
    return { engineUrl: DEFAULT_ENGINE_URL, email: '', displayName: '', token: '', tokenId: '', language: '', ...config };
}

function hasAuth(config) {
    return !!config.token;
}

// What is still waiting in the queue: the windows past the cursor. The array keeps the ones
// already pushed at its head until something compacts it — see `enqueue` and `drain`.
function pendingCount(state) {
    return state.queue.length - state.queueSent;
}

// Since when the oldest window still waiting waits: the instant it began (`at`, wall clock
// milliseconds). The queue is first in, first out, so that is the head past the cursor. Null
// when nothing waits, or when the head is not a window this build wrote.
function queuedSince(state) {
    const at = state.queue[state.queueSent]?.window?.at;
    return whole(at) && at > 0 ? at : null;
}

async function getState() {
    const s = await stored(['engineIds', 'titles', 'syncedTitles', 'queue', 'queueSent', 'setAside', 'closed', 'status', 'paused']);
    return {
        // Suspended measurement: the content scripts read this key themselves (see content.js).
        // Nothing is gated here — the queue keeps draining while paused, because what was already
        // measured belongs to the engine.
        paused: !!s.paused,
        engineIds: s.engineIds || {},
        // Document title in the editor: the last one seen, and the one from the last send to the engine.
        titles: s.titles || {},
        syncedTitles: s.syncedTitles || {},
        queue: s.queue || [],
        // How many windows at the head of the queue have already reached the engine. Draining
        // used to rewrite the whole queue after each window: a day caught up offline then wrote
        // a 3 MB array five thousand times over. A cursor is a number, so the write that must
        // happen between two sends — the one that stops a window ever being sent twice — costs
        // the same whether ten windows are waiting or five thousand. Absent on an install that
        // predates it, which reads as nothing sent yet, and is exactly right.
        queueSent: s.queueSent || 0,
        // The documents the engine refuses to create, each with when to ask again and why.
        setAside: s.setAside || {},
        // The documents the student closed, by the engine document the closure was read on.
        closed: s.closed || {},
        status: s.status || { state: 'idle' },
    };
}

async function setStatus(status) {
    await chrome.storage.local.set({ status: { ...status, at: new Date().toISOString() } });
    await refreshBadge();
}

// Every read/write of the queue goes through this lock: a send and a new
// measurement never step on each other (nor create two documents for the same one).
/** @type {Promise<any>} */
let lock = Promise.resolve();
/**
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function withLock(fn) {
    const run = lock.then(fn, fn);
    lock = run.catch(() => {});
    return run;
}

// --- SELF-TELEMETRY ---
//
// What happens to the agent without anything being pushed — an install, an update, an exception
// in its own code, a call that never reached the engine — is invisible from the engine. So the
// agent counts those, and sends the counters (docs/moteur.md, "Ce que l'agent dit de lui-même").
//
// **Counters, nothing else**: a word of the vocabulary below and a number. Never a message,
// never a stack, never a URL — an exception text in a writing tool can quote what the student
// wrote, and no text of theirs leaves the machine. Nothing here is formed at run time: a name
// outside the list is not counted at all.
//
// The three constants are the contract's, in the table's order; the four other agents declare
// the same, and `make check` compares the five with docs/moteur.md.
//
// Every word is declared, including the ones this agent never produces: `clock.*` is read off
// the `Date` header of the engine's answers, which this worker can read — its host permissions
// lift CORS for the engine's address; `network.dns`, `network.tls` and `network.refused` are not
// told apart by a browser's `fetch`, which only says that it failed, or that it timed out.
const TELEMETRY_EVENTS = ['installed', 'updated', 'started',
    'error.runtime', 'error.engine', 'error.rejected', 'error.auth', 'error.rate_limited', 'error.not_json',
    'network.failure', 'network.timeout', 'network.dns', 'network.tls', 'network.refused',
    'queue.dropped', 'queue.backlog_10', 'queue.backlog_100', 'queue.stale_1h', 'queue.stale_1d',
    'window.rejected.future', 'window.rejected.overlap', 'window.rejected.too_long',
    'window.rejected.outdated', 'window.rejected.seq_conflict', 'window.rejected.too_large',
    'window.rejected.invalid',
    'clock.ahead_1m', 'clock.ahead_5m', 'clock.behind_5m',
    'sensor.unavailable'];
// The words that read a state rather than count an event (`readings`): worth 1 at most in a
// report, and replaced — not added to — by the next sample.
const TELEMETRY_SAMPLED = TELEMETRY_EVENTS.filter((name) => /^(?:queue\.(?:backlog|stale)_|clock\.)/.test(name));
const TELEMETRY_FLUSH_MS = 15 * 60 * 1000;
const TELEMETRY_MAX_COUNT = 10000;
// Not an API route: the Grafana Faro receiver the engine serves beside its API, on the same
// address, for the agents alone. It takes the agent's API token, which the engine checks and
// then strips before writing the report. The body is Faro's JSON, written here by hand — no SDK.
const TELEMETRY_PATH = '/faro/agents';
// Its door for an agent that holds no token: the same body, no Authorization. The engine keeps
// only the agents' counters and faults there, apart from the paired reports.
const TELEMETRY_ANONYMOUS_PATH = '/faro/agents/anonymous';
const FARO_SDK = { name: 'certimens-agent', version: '1' };
const FARO_NAMESPACE = 'certimens-agents';
// What a host context value may hold once reduced, and its length at most.
const HOST_CONTEXT_UNSAFE = /[^A-Za-z0-9 ._()+-]/g;
const HOST_CONTEXT_MAX = 64;
// `runtime.getPlatformInfo().os`, as the contract's families name it. Anything else (openbsd,
// fuchsia, a value no browser has sent yet) is left out rather than guessed.
const OS_FAMILIES = { win: 'windows', mac: 'macos', linux: 'linux', cros: 'chromeos', android: 'android', ios: 'ios' };

// The counters live in `chrome.storage.local` (`telemetry`, with `telemetryAt` for the last
// attempt), beside the queue, and are **not** account state: they name no account, so signing
// out keeps them, and an `installed` counted before the first pairing leaves after it.
//
// A lock of their own, not the queue's: they are counted from inside a drain, which holds that
// one, and a send must not hold up the work it reports on. Counting never throws — a counter that
// failed to count is not worth a failure in the call that was being counted.
/** @type {Promise<unknown>} */
let telemetryLock = Promise.resolve();
/**
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function withTelemetryLock(fn) {
    const run = telemetryLock.then(fn, fn);
    telemetryLock = run.catch(() => {});
    return run;
}

function countEvent(name, n = 1) {
    if (!TELEMETRY_EVENTS.includes(name) || !(n > 0)) return Promise.resolve();
    return withTelemetryLock(async () => {
        const { telemetry = {} } = await stored('telemetry');
        telemetry[name] = Math.min((telemetry[name] || 0) + n, TELEMETRY_MAX_COUNT);
        await chrome.storage.local.set({ telemetry });
    }).catch(() => {});
}

// An exception of the extension's own code: counted as `error.runtime`, and kept as a fault —
// where it broke (`faultOf`, constants.js) — under `telemetryFaults`, one entry per distinct
// fault with its count, at most TELEMETRY_MAX_FAULTS of them. A fault past that is still counted,
// just not located: the first ten of a broken build say where it breaks.
//
// `type` and `stack` are the exception's own strings, read by whoever caught it — this scope, a
// page or a content script (CERTIMENS_RUNTIME_ERROR) — and they go no further than this function:
// what is stored, and sent, is only what `faultOf` keeps. Stored as `faultOf` writes it — frames
// as `function@file.js:line:column` strings — and only turned into Faro's shape when it is sent.
function countRuntimeError(type, stack) {
    const fault = faultOf(type, stack, chrome.runtime.getURL(''));
    const key = faultKey(fault);
    return Promise.all([countEvent('error.runtime'), withTelemetryLock(async () => {
        const { telemetryFaults: faults = [] } = await stored('telemetryFaults');
        const known = faults.find((/** @type {any} */ f) => faultKey(f) === key);
        if (known) known.count = Math.min((known.count || 0) + 1, TELEMETRY_MAX_COUNT);
        else if (faults.length < TELEMETRY_MAX_FAULTS) faults.push({ ...fault, count: 1 });
        else return;
        await chrome.storage.local.set({ telemetryFaults: faults });
    }).catch(() => {})]);
}

/** @param {{ type: string, frames: string[] }} fault */
function faultKey(fault) {
    return [fault.type, ...fault.frames].join('\n');
}

// What an uncaught event carries, as the two strings `faultOf` reads: an `error` event's error,
// an `unhandledrejection`'s reason. A rejection with something other than an error — a string,
// nothing — has no stack and becomes a fault of type `Other` with no frame.
function errorStrings(/** @type {any} */ error) {
    const real = error instanceof Error || (error && typeof error === 'object' && typeof error.stack === 'string');
    return real ? [String(error.name), String(error.stack)] : ['', ''];
}

// The event an engine refusal counts as. A 429 is the engine — or the layer in front of it —
// asking to slow down, not a refusal of what was sent: it is told apart.
function refusalEvent(status) {
    if (status === 401) return 'error.auth';
    if (status === 429) return 'error.rate_limited';
    return status >= 500 ? 'error.engine' : 'error.rejected';
}

// The window a refusal drops, as the event it counts: one per window, keyed by the engine's
// `code` through this closed table — a code the table does not name is `invalid`, never a word
// built from the string (docs/moteur.md, « Ce que le moteur refuse »).
const WINDOW_REFUSALS = {
    metric_period_future: 'window.rejected.future',
    metric_period_overlap: 'window.rejected.overlap',
    metric_period_too_long: 'window.rejected.too_long',
    field_unknown: 'window.rejected.outdated',
    body_shape_unknown: 'window.rejected.outdated',
    metric_type_unknown: 'window.rejected.outdated',
};
/** @param {{ status?: number, code?: string }} err */
function windowRefusalEvent(err) {
    if (err.status === 409) return 'window.rejected.seq_conflict';
    if (err.status === 413) return 'window.rejected.too_large';
    return err.code && Object.hasOwn(WINDOW_REFUSALS, err.code) ? WINDOW_REFUSALS[err.code] : 'window.rejected.invalid';
}

// The body's `events`, in the vocabulary's order: what storage gave back is laid out again, as
// the measurement body is, and only whole positive counts of known words go. Null when there
// is nothing to say.
function telemetryEvents(counts) {
    /** @type {Record<string, number>} */
    const events = {};
    for (const name of TELEMETRY_EVENTS) {
        const value = counts && counts[name];
        if (Number.isInteger(value) && value > 0) events[name] = Math.min(value, TELEMETRY_MAX_COUNT);
    }
    return Object.keys(events).length ? events : null;
}

// The faults to send: the stored ones whose shape still holds, with a whole positive count, as
// they are stored (`forgetSent` matches them back by that shape). Null when there are none.
function telemetryFaults(kept) {
    if (!Array.isArray(kept)) return null;
    const faults = kept
        .filter((f) => f && typeof f.type === 'string' && Array.isArray(f.frames) && Number.isInteger(f.count) && f.count > 0)
        .slice(0, TELEMETRY_MAX_FAULTS)
        .map((f) => ({ type: f.type, frames: f.frames.slice(0, TELEMETRY_MAX_FRAMES), count: Math.min(f.count, TELEMETRY_MAX_COUNT) }));
    return faults.length ? faults : null;
}

// A stored frame, `function@file.js:line:column` or `file.js:line:column`, as a Faro frame:
// `function` absent without a name. The receiver writes what it is given without checking its
// form, so the form is checked again here, with `faultOf`'s own patterns: a frame that is not
// exactly a bare file of ours and a position — whatever wrote it to storage — does not leave.
// (`STORED_FRAME` is in rules.js.)
function faroFrame(frame) {
    const match = typeof frame === 'string' ? STORED_FRAME.exec(frame) : null;
    if (!match || !FAULT_FILE.test(match[2])) return null;
    if (match[1] !== undefined && !FAULT_FUNCTION.test(match[1])) return null;
    return {
        ...(match[1] !== undefined ? { function: match[1] } : {}),
        filename: match[2],
        lineno: Number(match[3]),
        colno: Number(match[4]),
    };
}

// The body's `exceptions`: one per fault, its message always empty — never the exception's
// text — and its count in `context`, as text.
function faroExceptions(faults) {
    return faults.map((f) => ({
        type: FAULT_TYPE.test(f.type) ? f.type : 'Other',
        value: '',
        stacktrace: { frames: f.frames.map(faroFrame).filter(Boolean) },
        context: { count: String(f.count) },
    }));
}

/** A host context value as it may leave: the allowed characters, 64 at most, or nothing. */
function hostContextValue(value) {
    const text = typeof value === 'string' ? value.replace(HOST_CONTEXT_UNSAFE, '').trim().slice(0, HOST_CONTEXT_MAX).trim() : '';
    return text || null;
}

// What the agent runs in, for the measurement's `context`: the browser's name, its major version
// and the family of the system — the name and the number only, never the user agent string. A
// value the browser does not give is omitted.
async function hostContext() {
    /** @type {Record<string, string>} */
    const context = {};
    const identity = await browserIdentity();
    let os = null;
    try {
        const info = await chrome.runtime.getPlatformInfo();
        os = Object.hasOwn(OS_FAMILIES, info?.os) ? OS_FAMILIES[info.os] : null;
    } catch (_) { /* a host that will not say */ }
    for (const [key, value] of /** @type {[string, unknown][]} */ ([['host', identity?.name], ['host_version', identity?.major], ['os', os]])) {
        const clean = hostContextValue(value);
        if (clean) context[key] = clean;
    }
    return context;
}

// The Faro body: who speaks in `meta.app` (and nothing else of `meta`: no user, no session, no
// page), one `agent.counters` measurement, and the faults when there are some.
function telemetryBody(events, faults, context) {
    const version = agentVersion();
    return {
        meta: {
            sdk: { ...FARO_SDK },
            app: { name: AGENT_KIND, namespace: FARO_NAMESPACE, ...(version ? { version } : {}) },
        },
        measurements: [{ type: 'agent.counters', values: events, context }],
        ...(faults ? { exceptions: faroExceptions(faults) } : {}),
    };
}

// --- READINGS: WHAT IS COUNTED AT THE MOMENT THE COUNTERS LEAVE ---
//
// Three families count a state rather than an event — how long the queue is, how old its head,
// how far this machine's clock is from the engine's — and each is read **once per send**, at the
// moment the counters are due, before the "anything to say?" test: at most one word per family,
// the buckets of a family exclusive. A stuck queue then shows send after send, and neither a
// number nor an exact age leaves the machine. They are read paired or not, and say nothing
// unpaired unless there is something real: the queue is empty then by construction (no window is
// queued without an account), and the clock is read only off an answer the engine did give — a
// pairing's.
const QUEUE_BACKLOG_FEW = 10;
const QUEUE_BACKLOG_MANY = 100;
const QUEUE_STALE_HOUR_MS = 60 * 60 * 1000;
const QUEUE_STALE_DAY_MS = 24 * 60 * 60 * 1000;
const CLOCK_AHEAD_MS = 60 * 1000;
// The engine's own bound: a window that ends more than this after its clock is refused.
const CLOCK_FAR_MS = 5 * 60 * 1000;

// The `Date` of the last engine answer since the previous send, as the offset of this machine's
// clock from the engine's (local − engine, in milliseconds, rounded to the second the header
// has). Kept in `chrome.storage.session` — memory, never the disk — because this worker is
// stopped between two alarms, and taken away when it is read: an answer is read once, never
// twice. A header the response does not expose (an engine reached without the host permission
// that lifts CORS) is no reading, not a zero.
/** @type {number | null} */
let clockNoted = null;
async function noteEngineClock(/** @type {Response} */ res) {
    const header = res.headers?.get?.('Date');
    const engine = header ? Date.parse(header) : NaN;
    if (!Number.isFinite(engine)) return;
    const offset = Math.round((Date.now() - engine) / 1000) * 1000;
    // Most answers come in a burst with the same offset: one write for the burst.
    if (offset === clockNoted) return;
    clockNoted = offset;
    try {
        await chrome.storage.session.set({ engineClock: offset });
    } catch (_) { /* a host without the session area: no reading */ }
}

async function takeEngineClock() {
    clockNoted = null;
    try {
        const { engineClock } = await chrome.storage.session.get('engineClock');
        await chrome.storage.session.remove('engineClock');
        return Number.isFinite(engineClock) ? engineClock : null;
    } catch (_) {
        return null;
    }
}

// The words the readings give, for a queue as `getState` reads it and a clock offset (or null).
function readings(state, clockOffset, now = Date.now()) {
    const words = [];
    const waiting = pendingCount(state);
    if (waiting >= QUEUE_BACKLOG_MANY) words.push('queue.backlog_100');
    else if (waiting >= QUEUE_BACKLOG_FEW) words.push('queue.backlog_10');
    const since = queuedSince(state);
    const age = since === null ? 0 : now - since;
    if (age >= QUEUE_STALE_DAY_MS) words.push('queue.stale_1d');
    else if (age >= QUEUE_STALE_HOUR_MS) words.push('queue.stale_1h');
    if (clockOffset !== null) {
        if (clockOffset >= CLOCK_FAR_MS) words.push('clock.ahead_5m');
        else if (clockOffset >= CLOCK_AHEAD_MS) words.push('clock.ahead_1m');
        else if (clockOffset <= -CLOCK_FAR_MS) words.push('clock.behind_5m');
    }
    return words;
}

// Takes what was sent off the counters and the faults, and only that: what was counted while the
// request was in flight stays for the next one.
function forgetSent(events, faults) {
    return withTelemetryLock(async () => {
        const { telemetry = {}, telemetryFaults: kept = [] } = await stored(['telemetry', 'telemetryFaults']);
        for (const [name, value] of Object.entries(events)) {
            const left = (telemetry[name] || 0) - value;
            if (left > 0) telemetry[name] = left;
            else delete telemetry[name];
        }
        const sent = new Map((faults || []).map((f) => [faultKey(f), f.count]));
        const left = kept
            .map((/** @type {any} */ f) => ({ ...f, count: (f.count || 0) - (sent.get(faultKey(f)) || 0) }))
            .filter((/** @type {any} */ f) => f.count > 0);
        await chrome.storage.local.set({ telemetry, telemetryFaults: left });
    });
}

// Sends the counters, at most every TELEMETRY_FLUSH_MS, on the minute the retry alarm already
// spends — and only with something to say. Paired, they carry the API token, read again just
// before the request so that a token changed meanwhile is the one sent, to the engine the student
// signed in to. Unpaired, they go to the anonymous door of the configured address — the default
// one, unless the student changed it — with no token: an install that never pairs, or that fails
// before it does, is otherwise never heard of. Nothing identifying is added for it — no install
// id, no account —: the same body, and reports that cannot be linked to one another. An address
// the agent would refuse for its API is refused here too, and nothing leaves. No agent header and
// no cookie on either door: who speaks is in `meta.app`. Reset on a 2xx (the receiver answers
// 202); dropped on a 400 or 413 (resending the same body will not mend it); kept for next time on
// anything else — a 401, a 429, a 5xx, the 404 of an engine with no receiver — and on no answer at
// all. None of this call's own failures is counted: an unreachable engine would otherwise grow the
// counter that says it is unreachable. Nor does its 401 sign the agent out or set the auth_error
// status: the next API call finds that out, and the counters leave once the token is gone
// (anonymously) or with the next pairing's.
async function flushTelemetry() {
    if (!(await telemetryConsented())) return;
    // The attempt is claimed under the lock, then the lock is let go for the request.
    const pending = await withTelemetryLock(async () => {
        const { telemetry = {}, telemetryFaults: kept, telemetryAt = 0 } = await stored(['telemetry', 'telemetryFaults', 'telemetryAt']);
        const now = Date.now();
        // A clock set back is not a reason to wait until it catches up again.
        if (telemetryAt && now >= telemetryAt && now - telemetryAt < TELEMETRY_FLUSH_MS) return null;
        // Due: the readings first, so that a stuck queue alone is something to say.
        const words = readings(await getState(), await takeEngineClock(), now);
        // A reading is a state, worth 1 at most in a report: it replaces the one a report that did
        // not leave still holds, instead of adding to it.
        const before = JSON.stringify(telemetry);
        for (const name of TELEMETRY_SAMPLED) delete telemetry[name];
        for (const name of words) telemetry[name] = 1;
        if (JSON.stringify(telemetry) !== before) await chrome.storage.local.set({ telemetry });
        const events = telemetryEvents(telemetry);
        if (!events) return null;
        await chrome.storage.local.set({ telemetryAt: now });
        return { events, faults: telemetryFaults(kept) };
    });
    if (!pending) return;
    const { events, faults } = pending;
    const body = telemetryBody(events, faults, await hostContext());
    // The token as it is now: signed out (or re-paired) while the attempt was being claimed.
    const current = await getConfig();
    const signed = hasAuth(current);
    /** @type {Record<string, string>} */
    const headers = { 'Content-Type': 'application/json' };
    if (signed) headers.Authorization = `Bearer ${current.token}`;
    let res;
    try {
        // `engineBase` throws on an address the agent refuses: kept, and nothing leaves.
        res = await fetch(engineBase(current.engineUrl) + (signed ? TELEMETRY_PATH : TELEMETRY_ANONYMOUS_PATH), {
            method: 'POST',
            headers,
            credentials: 'omit',
            redirect: 'error',
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
    } catch (_) {
        return; // kept, and not counted
    }
    if ((res.status >= 200 && res.status < 300) || res.status === 400 || res.status === 413) await forgetSent(events, faults);
}

// Firefox files these counters under `technicalAndInteraction`, the one category of its
// `data_collection_permissions` that may only be **optional**: the student opts in, at install
// or later from the add-on's permissions in about:addons, and until then nothing leaves (the
// counters still count, on the machine). The rule is read from the manifest, which the Firefox
// package alone keeps `browser_specific_settings` in: Chrome, Edge, Opera and Safari have no
// such category and send. A host that cannot answer is read as a refusal — sending without the
// consent a store requires is the one wrong answer here.
async function telemetryConsented() {
    /** @type {any} */
    const manifest = chrome.runtime.getManifest?.() || {};
    const declared = manifest.browser_specific_settings?.gecko?.data_collection_permissions?.optional || [];
    if (!declared.includes('technicalAndInteraction')) return true;
    try {
        // `data_collection` is Firefox's, and @types/chrome does not know it.
        return await chrome.permissions.contains(/** @type {any} */ ({ data_collection: ['technicalAndInteraction'] }));
    } catch (_) {
        return false;
    }
}

// `installed` and `updated` come from the browser itself rather than from a version kept in
// storage: `onInstalled` says which of the two happened and from which version, and it is the
// one source that also gets right the installs already out there the day this ships — they hold
// no stored version, and would otherwise all read as new installs. A reload of the same version
// (an unpacked extension during development) is neither.
function noteInstalled(details) {
    if (details.reason === 'install') return countEvent('installed');
    const version = (chrome.runtime.getManifest?.() || {}).version;
    if (details.reason === 'update' && details.previousVersion !== version) return countEvent('updated');
    return Promise.resolve();
}

// `started` is the extension starting, not the worker waking: the worker is woken by every
// alarm and every message, many times a minute. `chrome.storage.session` lasts as long as the
// browser runs and is cleared when the extension is disabled, reloaded or updated, which are
// exactly the starts there are — including an extension switched back on, which neither
// `onStartup` nor `onInstalled` announces.
async function noteStarted() {
    const { telemetryStarted } = await chrome.storage.session.get('telemetryStarted');
    if (telemetryStarted) return;
    await chrome.storage.session.set({ telemetryStarted: true });
    await countEvent('started');
}

// The worker's own uncaught exceptions. This scope runs nothing but the extension's code — the
// service worker on Chrome and Safari, the background page on Firefox — so whatever reaches it
// is ours. The content scripts and the pages report theirs by message (CERTIMENS_RUNTIME_ERROR):
// a content script must not listen for a page's errors, which are the page's.
if (typeof addEventListener === 'function') {
    addEventListener('error', (/** @type {any} */ event) => { countRuntimeError(...errorStrings(event?.error)); });
    addEventListener('unhandledrejection', (/** @type {any} */ event) => { countRuntimeError(...errorStrings(event?.reason)); });
}

// --- 2. ENGINE API ---
// The engine authenticates every request with an API token (Bearer), obtained by pairing and
// kept in place of a password.
function trimUrl(url) {
    return url.replace(/\/+$/, '');
}

// The engine's address, checked on the way out. Every call this worker makes to an engine goes
// through here, and that is the point: the address comes from the student, it may have been
// stored before this rule existed, and a `CERTIMENS_PAIR_START` names one of its own. The pages
// refuse it earlier and with a sentence on screen (`requestEngineAccess`); this is the floor
// under them, and the only check the worker's own callers — the retry alarm finishing a pairing,
// a drain — ever meet.
function engineBase(engineUrl) {
    // The code is what lets `errorText` hand this sentence straight to the student rather
    // than folding it into "engine unreachable", which is how a status 0 reads by default.
    if (!engineUrlAllowed(engineUrl)) throw new HttpError(0, t('error.engineUrlInsecure'), 'engine_url_refused');
    return trimUrl(engineUrl);
}

// Refusals the agent words itself instead of passing on the engine's sentence. The engine names
// the rule it applied and answers in English — the only language its fallback messages have —
// so a code it can act on is reworded here, once, for every call that may meet it.
// What a write on an exam copy is answered while the sitting holds it — a `403` each, and a
// **state of the exam**, not a failure of this agent nor a refusal to investigate: said to the
// student, and never counted (`error.rejected`).
const EXAM_HOLD = new Set(['exam_locked', 'exam_paused', 'exam_not_started']);

const REWORDED = {
    deadline_passed: 'error.deadlinePassed',
    // A timed exam whose time is up: the copy is closed the same way, for a reason the teacher
    // does not reopen by pushing a date.
    exam_time_over: 'error.examTimeOver',
    // The three states of an exam that hold a copy without closing it: its author is locked
    // out, the room's clock is paused, or it has not been started (`EXAM_HOLD`).
    exam_locked: 'error.examLocked',
    exam_paused: 'error.examPaused',
    exam_not_started: 'error.examNotStarted',
    // A name the student chose, and already gave to another of their documents: said, never
    // worked around — renaming behind somebody is how two documents end up with names nobody
    // chose. A document created with nobody watching takes a free name instead (`freeName`).
    document_name_taken: 'error.nameTaken',
    // Closed by its author: nothing goes into it any more, and nothing reopens it.
    document_closed: 'error.documentClosed',
    // The two ends of a pairing that will not complete. Passed on as they come, the student
    // would read the engine's English sentence at the one moment they are waiting on a screen.
    device_code_expired: 'pair.expired',
    device_denied: 'pair.denied',
};

// Answers the agent reads as ordinary, and which are therefore not counted as refusals (docs/
// moteur.md, "Ce que l'agent dit de lui-même"). A pairing poll waiting is RFC 8628 wording "not
// yet" and "not so fast" as 4xx — the protocol working, not the engine refusing anything; a 429
// on that poll says the same from the layer in front. Counted, they would add a few dozen
// `error.rejected` to every pairing. Callers that look a document up name their own (`ordinary`
// below): a 404 there is "deleted", a 403 "somebody else's", and both are answers.
const PAIRING_WAIT_CODES = new Set(['device_authorization_pending', 'device_slow_down']);
const PAIRING_WAIT = (status, code) => PAIRING_WAIT_CODES.has(code) || status === 429;
// A document looked up that the engine no longer has, or that is not this account's.
// The engine that does not open its sign-out to an agent's token.
const OLD_ENGINE = (status, code) => status === 403 && code === 'agent_scope_forbidden';
// A token just revoked: refused, or no longer in the list.
const TOKEN_GONE = (status) => status === 401 || status === 404;
const DOCUMENT_GONE = (status) => status === 403 || status === 404;

// JSON body of an engine response, or an HttpError carrying its error message.
//
// What answers at the engine's address is not always the engine: a captive portal, a proxy, a
// misconfigured front answers in HTML. That is counted `error.not_json`, **instead** of what the
// status would have counted — a 502 page from a proxy says nothing of the engine — except for a
// 429, which is `error.rate_limited` whatever its body. A 2xx in HTML
// is read as no answer at all (status 0): the engine was not reached, and the windows queued
// behind it are stamped `offline`, which is what they are.
/** @param {(status: number, code: string) => boolean} [ordinary] */
async function readResponse(res, ordinary = () => false) {
    if (!res.ok) {
        let message = res.statusText;
        let code = '';
        let parsed = false;
        try {
            const body = await res.json();
            parsed = !!body && typeof body === 'object';
            message = body?.error || message;
            code = body?.code || '';
        } catch (_) { /* non-JSON body */ }
        // A 429 first: the layer in front of the engine answers its own, often not in JSON, and
        // it says "slow down" whatever its body. Then a body that is not the engine's.
        if (!ordinary(res.status, code) && !EXAM_HOLD.has(code)) {
            await countEvent(res.status === 429 || parsed ? refusalEvent(res.status) : 'error.not_json');
        }
        const refusal = new HttpError(res.status, Object.hasOwn(REWORDED, code) ? t(REWORDED[code]) : message, code);
        refusal.notJson = res.status !== 429 && !parsed;
        // "Not now, and here is when": read off the two answers that may say so. The layer in
        // front of the engine answers a 429 of its own that may carry no header at all.
        if (res.status === 429 || res.status === 503) refusal.retryAfter = retryAfterMs(res.headers.get('Retry-After'));
        throw refusal;
    }
    // The metrics 201 answers a plain-text body ("Created"): only JSON is read, and
    // a page — what a portal answers in the engine's place — is no answer.
    const type = res.headers.get('Content-Type') || '';
    if (type.includes('text/html')) throw await notJson();
    if (!type.includes('application/json')) return null;
    try {
        return await res.json();
    } catch (_) {
        throw await notJson();
    }
}

// A 2xx whose body is not the JSON it announced: counted, and thrown as a call that reached
// nobody.
async function notJson() {
    await countEvent('error.not_json');
    return new HttpError(0, t('error.networkError'), 'not_json');
}

// Every call the agent's work makes to the engine — pairing, documents, measurements,
// assignments — leaves through here: a call that got no answer at all is counted, then thrown
// exactly as `fetch` threw it, so nothing downstream reads it differently. The Google Docs
// export does not come here (it is not the engine), and neither does the telemetry send, whose
// own failures are not counted (see SELF-TELEMETRY).
//
// None of them waits for ever: `fetch` has no limit of its own, a captive portal holds a
// connection for minutes, and the queue's lock is held across the call — in a worker the
// browser stops after thirty seconds of nothing else happening.
//
// A browser's `fetch` says one thing of a call that failed: whether it was the delay
// (`TimeoutError`). That one is counted on top of `network.failure`; DNS, TLS and a refused
// connection all read the same `TypeError` here, and are not told apart.
//
// None follows a redirect: these calls carry the token or a device code, and the address they go
// to is the one the student granted, checked by `engineBase` — not one an answer names. A redirect
// is a call that failed.
//
// The answer's `Date` is noted on the way (see `noteEngineClock`).
async function engineFetch(url, init, timeout = REQUEST_TIMEOUT_MS) {
    let res;
    try {
        res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeout) });
    } catch (err) {
        await countEvent('network.failure');
        if (err?.name === 'TimeoutError') await countEvent('network.timeout');
        throw err;
    }
    await noteEngineClock(res);
    return res;
}

/**
 * @param {any} config
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @param {(status: number, code: string) => boolean} [ordinary]
 * @param {number} [timeout]
 */
async function api(config, method, path, body, ordinary = undefined, timeout = REQUEST_TIMEOUT_MS) {
    return readResponse(await engineFetch(engineBase(config.engineUrl) + path, {
        method,
        headers: {
            'Authorization': `Bearer ${config.token}`,
            'Content-Type': 'application/json',
            [AGENT_HEADER]: agentDeclaration(),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    }, timeout), ordinary);
}

// --- PAIRING (device authorization) ---
//
// The agent never asks for a password. It asks the engine for a pair of codes, shows the short
// one, and polls with the long one until somebody confirms it in their Certimens space — where
// they sign in however they normally do. The agent then receives an API token, exactly the one it
// used to create for itself.
//
// Two reasons it is done this way. An account that signs in through Google, through an
// establishment's provider or from a Moodle launch **has no password at all**, so there was
// nothing to type. And a password field inside a browser extension is the exact shape a
// counterfeit agent would take: better not to teach the gesture.

// The address the engine says to open is checked by `verificationUri` (rules.js).

// Opens an authorization and returns what to show: { deviceCode, userCode, verificationUri,
// verificationUriComplete, expiresAt }.
async function startPairing(engineUrl) {
    const url = engineBase(engineUrl);
    const res = await readResponse(await engineFetch(url + '/api/auth/device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client: t('pair.clientBrowser') }),
    }));
    // A 2xx that carries no JSON object, or no codes: what answered is not the engine.
    if (!plain(res) || typeof res.device_code !== 'string' || typeof res.user_code !== 'string') throw await notJson();
    return {
        engineUrl: url,
        deviceCode: res.device_code,
        userCode: res.user_code,
        verificationUri: verificationUri(res.verification_uri, url),
        verificationUriComplete: verificationUri(res.verification_uri_complete || res.verification_uri, url),
        // Seconds on the wire, an instant here: the popup may be reopened at any moment and has
        // to know whether the code is still worth showing.
        // Bounded: a validity of a year would be a code asked about for a year. The interval
        // the engine asks for is not kept — here the asking is done by the retry alarm and by
        // the popup opening, both far slower than it; the four other agents, which schedule
        // their own, do widen it when told to slow down.
        expiresAt: Date.now() + clamp(res.expires_in, PAIRING_EXPIRES_S, 600) * 1000,
    };
}

// Asks once whether the pairing has been confirmed. Returns the API token — and its id and the
// account's, '' from an engine that does not give them — or null while the answer is "not yet" — every other refusal throws, because they each mean something the student
// has to be told: the code expired, or somebody refused it.
async function pollPairing(pairing) {
    let res;
    try {
        res = await readResponse(await engineFetch(engineBase(pairing.engineUrl) + '/api/auth/device/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ device_code: pairing.deviceCode }),
        }), PAIRING_WAIT);
    } catch (err) {
        // Nobody has confirmed yet, or we asked again too soon: both are "keep waiting". A 429
        // says the same thing from the layer in front of the engine — the exchange is alive on
        // the other side, and this agent is one caller too many on this address.
        if (err instanceof HttpError
            && (err.code === 'device_authorization_pending' || err.code === 'device_slow_down' || err.status === 429)) {
            // A limiter that says how long to stay away is obeyed: the next poll — the alarm's,
            // or a window opening — is skipped until then (`advancePairingOnce`).
            if (err.status === 429 && err.retryAfter) pairing.retryAt = Date.now() + err.retryAfter;
            return null;
        }
        throw err;
    }
    // A 2xx without a token is not the engine's answer (a portal's page read as "ok"): thrown as
    // a call that reached nobody, which ends this pairing with the network's sentence.
    if (!plain(res) || typeof res.token !== 'string' || !res.token) throw await notJson();
    const id = (value) => (typeof value === 'string' && ENGINE_ID.test(value) ? value : '');
    return { token: res.token, tokenId: id(res.token_id), userId: id(res.user_id) };
}

// Creates the document's engine document if needed. editorTitle is the document title in
// the editor at that moment: it serves as the reference for detecting a later rename, even if the
// file was given another name in the popup.
//
// `chosen`: the name was typed by the student in the popup. A name the account already holds is
// then *said* (409 `document_name_taken`, reworded). Otherwise the document is being created
// from a sealed window, with nobody watching, and takes a free name made from the title — read
// as a refusal of the window, that 409 threw away every measurement of the document: after
// signing out and in again, or on a second machine, the title is one the account already has.
async function ensureDocument(config, engineIds, item, editorTitle = item.documentName, chosen = false) {
    if (engineIds[item.documentId]) return engineIds[item.documentId];
    const file = await createDocument(config, item.documentName, chosen);
    engineIds[item.documentId] = file.id;
    const { syncedTitles = {} } = await stored('syncedTitles');
    syncedTitles[item.documentId] = editorTitle;
    await chrome.storage.local.set({ engineIds, syncedTitles });
    return file.id;
}

function clipName(name) {
    return String(name).slice(0, DOCUMENT_NAME_MAX);
}

// A name the account does not hold yet, made from one it does: the name, and the second the
// document was created at.
function freeName(name, now = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = ` (${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} `
        + `${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())})`;
    return name.slice(0, DOCUMENT_NAME_MAX - stamp.length) + stamp;
}

// --- A CLOSED DOCUMENT ---
// The author of a personal document closes it to read its report. From then on the engine takes
// neither a window nor a deposit (409 `document_closed`), for good: what waited for it is dropped
// and nothing is queued for it again. Tied to the engine document, so that the one a deleted
// document is replaced by starts open.
function isClosed(state, documentId) {
    const engineId = state.engineIds[documentId];
    return !!engineId && state.closed[documentId] === engineId;
}

const closedRefusal = (err) => err instanceof HttpError && err.status === 409 && err.code === 'document_closed';

// Called with the queue's lock held, on the state it was read in. Compacts the queue: the cursor
// is a position in an array that has just lost entries.
async function markClosed(state, documentId) {
    state.closed[documentId] = state.engineIds[documentId];
    state.queue = state.queue.slice(state.queueSent).filter((item) => item?.documentId !== documentId);
    state.queueSent = 0;
    await chrome.storage.local.set({ closed: state.closed, queue: state.queue, queueSent: 0 });
}

// The same, from outside a drain: a deposit refused, a document read closed.
function noteClosed(documentId, engineId) {
    return withLock(async () => {
        const state = await getState();
        if (state.engineIds[documentId] === engineId && !isClosed(state, documentId)) await markClosed(state, documentId);
    });
}

// Tells the page whether its document is closed, so that its sensor stops counting — or starts
// again, when the closed engine document was deleted and another one takes its place. Answered to
// the tab that spoke, or that the popup was opened on, and with the document it named: a sensor
// learns nothing of the other documents.
async function tellClosed(documentId, tabId) {
    if (!Number.isInteger(tabId)) return;
    const closed = isClosed(await getState(), documentId);
    await Promise.resolve(chrome.tabs.sendMessage(tabId, { type: 'CERTIMENS_DOC_CLOSED', documentId, closed })).catch(() => {});
}

// Whatever this throws is marked `creation`: it says nothing of the window that was waiting for
// the document, which stays in the queue.
async function createDocument(config, name, chosen) {
    const clipped = clipName(name);
    try {
        try {
            return await api(config, 'POST', '/api/documents', { name: clipped });
        } catch (err) {
            // Taken: the same name, dated. Refused for itself (a control character in a page's
            // title): a neutral one, or every window of that document would wait on its title.
            if (chosen || !(err instanceof HttpError)) throw err;
            if (err.code === 'document_name_taken') name = freeName(clipped);
            else if (err.status === 400 && !err.notJson) name = freeName(NEUTRAL_NAME);
            else throw err;
        }
        return await api(config, 'POST', '/api/documents', { name });
    } catch (err) {
        if (err instanceof HttpError) err.creation = true;
        throw err;
    }
}

// Propagates to the engine any documents renamed in the editor (Google Docs, Word Online).
// The name chosen in the popup is kept as long as the document title doesn't change.
async function syncTitles(config, state) {
    for (const [documentId, title] of Object.entries(state.titles)) {
        const engineId = state.engineIds[documentId];
        if (!engineId || state.syncedTitles[documentId] === title) continue;
        try {
            await api(config, 'PUT', `/api/documents/${engineId}`, { name: clipName(title) });
        } catch (err) {
            // A refusal of this very rename is final: a 404 is a file deleted, recreated on the
            // next send; `deadline_passed` a copy frozen; a 409 a name already taken. Noting it
            // as synced anyway is what stops it being retried at every drain, and the sending
            // status going red over a refusal nobody here can act on. A rename made after the
            // teacher pushes the deadline does go through; this one stays as it was when the
            // window shut. What is not final says nothing of the rename: no answer, a token
            // refused, a limiter, an engine that failed.
            if (!lastingRefusal(err)) throw err;
        }
        state.syncedTitles[documentId] = title;
        await chrome.storage.local.set({ syncedTitles: state.syncedTitles });
    }
}

// Document title seen by the content script (on open, then on every change). Of a session only:
// with nobody signed in it would wait for whichever account pairs next. The page chooses both
// strings, so both are bounded, and so is how many are kept: past TITLES_MAX, the documents
// opened and never written in go first.
function noteTitle(documentId, title) {
    if (typeof documentId !== 'string' || documentId.length > DOCUMENT_ID_MAX || !documentId || !title) return Promise.resolve();
    return withLock(async () => {
        if (!hasAuth(await getConfig())) return;
        const { titles, engineIds, queue } = await getState();
        const name = clipName(title);
        if (titles[documentId] === name) return;
        titles[documentId] = name;
        if (Object.keys(titles).length > TITLES_MAX) {
            const written = new Set([documentId, ...Object.keys(engineIds), ...queue.map((item) => item?.documentId)]);
            for (const id of Object.keys(titles)) if (!written.has(id)) delete titles[id];
            if (Object.keys(titles).length > TITLES_MAX) delete titles[documentId];
        }
        await keep({ titles });
    }).then(() => drain());
}

// Asks once whether a pairing in flight has been confirmed, and completes it if so. Returns the
// account when it just connected, and null otherwise — including when there is nothing in
// flight, which is the ordinary case.
//
// Every failure clears the pairing rather than retrying forever: the code expired, somebody
// refused it, or the engine is unreachable with a code that will have expired before it comes
// back. The student asks for a new code, which costs them one click.
//
// **One at a time.** The alarm, the popup opening and the options page coming back to the
// front all ask, sometimes together: two polls of one code drew a "too often" from the engine,
// and the loser's refusal cleared a pairing the winner was completing — "code expired" on one
// page while the other signed in.
/** @type {Promise<any> | null} */
let pairingAdvance = null;
function advancePairing() {
    pairingAdvance ??= advancePairingOnce().finally(() => { pairingAdvance = null; });
    return pairingAdvance;
}

async function advancePairingOnce() {
    const { pairing } = await stored('pairing');
    if (!pairing) return null;
    // A code that ran out no longer matters once its token is held: only adoption is left.
    if (!pairing.token && Date.now() >= (pairing.expiresAt ?? 0)) {
        // Said rather than swallowed: a card that silently goes back to its button leaves the
        // student holding a code nobody wants any more, with nothing to tell them so.
        return endPairing(pairing, new HttpError(0, t('pair.expired'), 'device_code_expired'));
    }
    let { token, tokenId = '', userId = '' } = pairing;
    if (!token) {
        // The engine's limiter asked for a delay (429, Retry-After): not asked again before it.
        if (stillWaiting(pairing.retryAt)) return null;
        let issued;
        try {
            issued = await pollPairing(pairing);
        } catch (err) {
            return endPairing(pairing, err);
        }
        if (!issued) {
            // The delay outlives this worker, which may be stopped before the next alarm: kept
            // with the pairing.
            if (stillWaiting(pairing.retryAt)) await updatePairing(pairing, { retryAt: pairing.retryAt });
            return null;
        }
        ({ token, tokenId, userId } = issued);
        // Kept with the pairing until it is adopted: the engine hands a token out once, and
        // the two calls that adopt it can fail for a reason that has nothing to do with it.
        // Dropped here, it stayed alive at the engine with nobody left to revoke it.
        if (!await updatePairing(pairing, { token, tokenId, userId })) {
            // Cancelled, signed out or replaced while the engine was answering: this token is
            // nobody's any more.
            await revokeToken({ engineUrl: pairing.engineUrl, token, tokenId });
            return null;
        }
    }
    try {
        return await adoptToken(pairing.engineUrl, /** @type {string} */ (token), { tokenId, userId, pairing });
    } catch (err) {
        // Only the engine saying this token is not one ends it. No answer, a 429 from the
        // limiter or a 5xx say nothing of the token: it is asked again at the next turn. Let
        // go of there, it stayed alive at the engine for 180 days with nobody able to revoke it.
        if (!(err instanceof HttpError) || (err.status !== 401 && err.status !== 403)) return null;
        return endPairing(pairing, err);
    }
}

// Whether the pairing a step started from is still the one in flight. Everything a step does
// after an answer is asked this first, under the queue's lock: a cancel, a sign-out or a new code
// may have come while the engine was answering, and the student's last gesture is the one that
// counts.
async function pairingStands(pairing) {
    const { pairing: current } = await stored('pairing');
    return !!current && current.deviceCode === pairing.deviceCode;
}

// Adds to the pairing in flight; false when it is no longer that one, and nothing is written.
function updatePairing(pairing, fields) {
    return withLock(async () => {
        if (!await pairingStands(pairing)) return false;
        await chrome.storage.local.set({ pairing: { ...pairing, ...fields } });
        return true;
    });
}

// A pairing that failed: forgotten, and the reason thrown — unless it had already been ended,
// which leaves nobody to tell.
async function endPairing(pairing, reason) {
    const ended = await withLock(async () => {
        if (!await pairingStands(pairing)) return false;
        await chrome.storage.local.remove('pairing');
        return true;
    });
    if (ended) throw reason;
    return null;
}

// Puts a pairing in place of the one in flight, or nothing (a cancel). A token the old one
// already held was never adopted, and is revoked rather than left alive with nobody to end it.
/** @param {CertimensPairing | null} [pairing] */
async function replacePairing(pairing = null) {
    const previous = await withLock(async () => {
        const { pairing: current } = await stored('pairing');
        if (pairing) await chrome.storage.local.set({ pairing });
        else await chrome.storage.local.remove('pairing');
        return current;
    });
    dropHeldToken(previous);
}

// Not waited for: the student's gesture is done, and the engine may be out of reach.
function dropHeldToken(pairing) {
    if (pairing?.token) revokeToken(pairing).catch(logFailure);
}

// What the popup is allowed to see of a pairing: everything but the device code, which is this
// agent's own credential and has no business in a page. Named field by field rather than by
// removing one, so a field added to a pairing later is not published by default.
function publicPairing(pairing) {
    return {
        userCode: pairing.userCode,
        verificationUri: pairing.verificationUri,
        verificationUriComplete: pairing.verificationUriComplete,
        expiresAt: pairing.expiresAt,
    };
}

// Stores a token just obtained and reads back who it belongs to. It is the second half of a
// pairing, and the only place a session begins.
//
// `pairing` is the one the token came from: the session only opens if it is still in flight.
// Returns the account, or null when it was not.
/**
 * @param {string} engineUrl
 * @param {string} token
 * @param {{ tokenId?: string, userId?: string, pairing?: CertimensPairing | null }} [from]
 */
async function adoptToken(engineUrl, token, from = {}) {
    const { tokenId = '', userId = '', pairing = null } = from;
    const url = engineBase(engineUrl);
    const me = await readMe(url, token);
    // One id, whichever of the two answers gave it.
    const accountId = String(me.id || userId);
    const tokens = await api({ engineUrl: url, token }, 'GET', '/api/auth/tokens');
    // The id of this very token, so logging out revokes it rather than leaving it live.
    const id = tokenId || newestTokenId(tokens);
    return finishLogin(url, me, { token, tokenId: id, accountId, tokenExpiresAt: tokenExpiry(tokens, id) }, pairing);
}

// The id of a token just issued, from an engine that did not give it with the token: the newest
// of the account's list. A guess: another agent may have paired in between.
function newestTokenId(tokens) {
    return (Array.isArray(tokens) && tokens[0]?.id) || '';
}

// Revokes the token itself, and says whether it is dead. Only the engine's 204 says so: a page
// answered in its place, a limiter, an engine that failed or no answer at all leave a token that
// may still be valid, and the student is told.
async function revokeToken(config) {
    if (!config.token) return false;
    try {
        const res = await engineFetch(engineBase(config.engineUrl) + '/api/auth/logout', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${config.token}`, [AGENT_HEADER]: agentDeclaration() },
        });
        if (res.status === 204) return true;
        await readResponse(res, OLD_ENGINE);
        return false;
    } catch (err) {
        return err instanceof HttpError && OLD_ENGINE(err.status, err.code) ? revokeById(config) : false;
    }
}

// The same against an engine that does not let an agent sign out: the token is deleted by its id.
// The id may be another agent's (`newestTokenId`), so a deletion acknowledged proves nothing —
// the token is then presented, and only its refusal, in the engine's own words, counts.
async function revokeById(config) {
    const refused = (err) => err instanceof HttpError && err.status === 401 && !err.notJson;
    try {
        const id = config.tokenId || newestTokenId(await api(config, 'GET', '/api/auth/tokens'));
        if (!id) return false;
        await api(config, 'DELETE', `/api/auth/tokens/${id}`, undefined, TOKEN_GONE);
    } catch (err) {
        if (refused(err)) return true;
        if (!(err instanceof HttpError) || err.status !== 404 || err.notJson) return false;
    }
    try {
        await api(config, 'GET', '/api/auth/me', undefined, TOKEN_GONE);
        return false;
    } catch (err) {
        return refused(err);
    }
}

// What the revoked token authorised on this installation, as opposed to the token itself.
// Revoking ends what the credential can do at the engine; this is what ends what it left behind
// here — a map, the titles it synced and a queued window all outlive it otherwise, and the next
// account to pair inherits them and sends them under its own bearer.
//
// Every key of types/storage.d.ts is either here or named as kept by the test of the sign-out:
// a key added later has to be put on one side.
//
// `sites` is deliberately not in the list: those are host permissions the student granted through
// the browser's own consent dialog, and taking them back is a visible gesture of its own, not a
// side effect of signing out.
const ACCOUNT_KEYS = ['engineIds', 'titles', 'syncedTitles', 'queue', 'queueSent', 'setAside', 'closed', 'status',
    'proposedSites', 'debugLog', 'pairing'];
const ACCOUNT_SESSION_KEYS = ['prompted', 'storageFailed', 'tokenLeft'];

async function clearAccountState() {
    await chrome.storage.local.remove(ACCOUNT_KEYS);
    await chrome.storage.session.remove(ACCOUNT_SESSION_KEYS);
    // Said to the open pages, which hold a session and may hold a document closed under the
    // account that ends (content.js, `followAccount`).
    const { accountEpoch } = await stored('accountEpoch');
    await chrome.storage.local.set({ accountEpoch: (accountEpoch || 0) + 1 });
    // A suspension is one student's choice about their own measurement. The next account
    // must not start silently suspended by it.
    await chrome.storage.local.set({ paused: false });
}

// Whether the account pairing now is the one this installation already holds the documents of.
// By its id where both are known, by the e-mail otherwise. What cannot be told is a different
// account: clearing the state of the same one costs it a document list, keeping another's hands
// it over. The same address on another engine is another account too.
function sameAccount(previous, engineUrl, me, accountId) {
    if (trimUrl(previous.engineUrl) !== trimUrl(engineUrl)) return false;
    if (previous.accountId && accountId) return previous.accountId === accountId;
    return !!previous.email && previous.email === me.email;
}

// Whether a window belongs to the session open now: one begun before this account paired was
// written under another, or under none. A clock set back since then says nothing either way.
function ofThisSession(config, window) {
    if (!hasAuth(config)) return false;
    const since = config.accountSince;
    return !(whole(since) && since <= Date.now() && window.at < since);
}

async function finishLogin(engineUrl, me, credential, pairing) {
    // Pairing a different account on the same installation is a sign-out that nobody pressed:
    // what still waits is tried once more under the token that measured it, then cleared.
    const before = await getConfig();
    if (hasAuth(before) && !sameAccount(before, engineUrl, me, credential.accountId) && pendingCount(await getState()) > 0) await drain(true);
    // Under the lock, like every write to the queue: a send in flight would otherwise write its
    // cursor back over what is cleared.
    const previous = await withLock(() => finishLoginLocked(engineUrl, me, credential, pairing));
    if (!previous) {
        await revokeToken({ engineUrl, ...credential });
        return null;
    }
    // The token this one replaces is revoked rather than left behind: pairing again while
    // connected is offered by the options page. One that stays alive is said (CERTIMENS_PAIR_STATE).
    if (previous.token && previous.token !== credential.token && !await revokeToken(previous)) {
        await chrome.storage.session.set({ tokenLeft: true });
    }
    return me;
}

// Returns the configuration it replaced, or null when the pairing no longer stands.
async function finishLoginLocked(engineUrl, me, { token, tokenId, accountId, tokenExpiresAt }, pairing) {
    if (pairing && !await pairingStands(pairing)) return null;
    const previous = await getConfig();
    const same = sameAccount(previous, engineUrl, me, accountId);
    if (!same) {
        // Said to the open pages before the next session is: each seals its window and starts
        // another session, whose id is not the previous account's.
        await chrome.storage.local.set({ signedIn: false });
        await clearAccountState();
    }
    await chrome.storage.local.set({
        // Not a credential: it says a session exists, not whose. The content scripts read it to
        // know whether what they are about to count belongs to anyone.
        signedIn: true,
        config: {
            engineUrl: trimUrl(engineUrl), email: me.email || '',
            // '' from an engine that does not give it: the e-mail then says who this is.
            accountId,
            // When this account's session began here (see `ofThisSession`).
            accountSince: same ? previous.accountSince : Date.now(),
            // The engine always computes a display name, and falls back to the e-mail itself
            // when the account has no first or last name. An engine too old to send it leaves
            // this empty, and the windows fall back to the e-mail on their own.
            displayName: me.display_name || '', token, tokenId, language: me.language || '',
            // When this token expires ('' when it does not): the popup warns before it does.
            // Always written, so a pairing made by this build is never read as "never asked".
            tokenExpiresAt,
            // The account is exempt from measurement: nothing of it is queued (see `enqueue`).
            exempt: me.measurement_exempt === true,
        },
        // This account's own list, over the previous one's.
        proposedSites: proposedBy(me),
    });
    await chrome.storage.local.remove('pairing');
    // Clears any auth_error before the next send — and a delay the engine had asked for.
    await setStatus({ state: 'idle' });
    return previous;
}

// Explicit (popup) creation of a document's engine document; no-op if it already exists.
function createFileFor(documentId, documentName, editorTitle) {
    return withLock(async () => {
        const config = await getConfig();
        const { engineIds } = await getState();
        const existed = !!engineIds[documentId];
        const engineId = await ensureDocument(config, engineIds, { documentId, documentName }, editorTitle || documentName, true);
        return { engineId, existed };
    });
}

// --- A WINDOW, FROM THE SENSOR TO THE ENGINE ---

function whole(value) {
    return Number.isInteger(value) && value >= 0;
}

function plain(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Whether a queue entry is a window this build can send: a session, and a window carrying
// everything the body makes mandatory. It is asked twice — of what a page hands over, which is
// about to go into a request made with the student's token, and of what the queue gives back,
// which may have been written by an older build in another shape. Either way the answer to
// "no" is the same: the entry is dropped, never repaired and never sent as something else.
//
// It checks the frame, not the figures: what a run or a histogram may hold is the engine's
// rule to apply, and a window it refuses is dropped by `drain` like any other refusal.
function sendable(item) {
    if (!plain(item) || typeof item.session !== 'string' || !SESSION_ID.test(item.session)) return false;
    const window = item.window;
    if (!plain(window)) return false;
    if (!whole(window.seq) || !whole(window.at) || !whole(window.mono) || !whole(window.ms)) return false;
    if (!WHY.has(window.why) || !whole(window.active)) return false;
    if (!Array.isArray(window.runs) || window.runs.length === 0 || !window.runs.every(Array.isArray)) return false;
    if (!plain(window.counts) || !plain(window.sum)) return false;
    // A block that is there is whole: `toWindow` copies its histogram and must find one.
    if (window.flight !== undefined && !(plain(window.flight) && Array.isArray(window.flight.bins))) return false;
    if (window.dwell !== undefined && !(plain(window.dwell) && Array.isArray(window.dwell.bins))) return false;
    if (window.text !== undefined && !(plain(window.text) && whole(window.text.len))) return false;
    return SUM_KEYS.every((key) => whole(window.sum[key]));
}

// What the queue keeps of the sensor's message: where the window goes, and the window. Null
// when the message is not a window in full.
function sealedWindow(message) {
    const { documentId, documentName, session, window } = message;
    const item = { documentId, documentName: typeof documentName === 'string' ? clipName(documentName) : null, session, window };
    // The routing fields are checked like the window: they go into storage and into a request
    // made with the student's token, and a message is the one input nobody else has checked.
    // A timeline longer than the engine takes is refused there; it is not stored here first.
    return typeof documentId === 'string' && documentId.length <= DOCUMENT_ID_MAX
        && item.documentName !== null && sendable(item) && window.runs.length <= WINDOW_RUNS_MAX
        ? item : null;
}

// One window of the body, rebuilt key by key from what the queue gave back, in the one order
// the engine reads: `seq`, `at`, `mono`, `ms`, `why`, `offline` only when it is true, `active`,
// `runs`, `counts`, then the blocks this window has — an absent block is left out, never sent
// empty or null — and `sum` last. Changing this shape is a change of contract, settled on the
// engine's side first.
//
// A window measured and a window drained from the queue must leave as the same bytes.
function toWindow(item) {
    const from = item.window;
    /** @type {Record<string, any>} */
    const window = { seq: from.seq, at: from.at, mono: from.mono, ms: from.ms, why: from.why };
    if (item.offline) window.offline = true;
    window.active = from.active;
    window.runs = from.runs.map((run) => [...run]);
    window.counts = Object.fromEntries(COUNT_KEYS
        .filter((key) => typeof from.counts[key] === 'number')
        .map((key) => [key, from.counts[key]]));
    if (from.flight) {
        window.flight = { med: from.flight.med, mad: from.flight.mad, bins: [...from.flight.bins] };
    }
    if (from.dwell) window.dwell = { bins: [...from.dwell.bins], rollover: from.dwell.rollover };
    if (from.text) {
        window.text = { len: from.text.len };
        // How far the text moved since the previous reading: all four figures or none.
        if (TEXT_SPAN_KEYS.every((key) => whole(from.text[key]))) {
            for (const key of TEXT_SPAN_KEYS) window.text[key] = from.text[key];
            // Present only when the sensor computed it.
            if (whole(from.text.kept)) window.text.kept = from.text.kept;
        }
    }
    window.sum = Object.fromEntries(SUM_KEYS.map((key) => [key, from.sum[key]]));
    return window;
}

// The body: windows of **one** session, by increasing `seq`. `sent` is this machine's clock at
// the moment of this attempt, in milliseconds — it is written again on every one.
function toEnvelope(items) {
    return {
        session: items[0].session,
        sent: Date.now(),
        windows: items.map(toWindow),
    };
}

// Sends windows that leave together: one, or a batch that `nextBatch` put together.
async function pushWindows(config, state, items) {
    const item = items[0];
    // Two attempts: the first, and one more for a document recreated after a 404.
    for (let attempt = 0; attempt < 2; attempt++) {
        const known = !!state.engineIds[item.documentId];
        const engineId = await ensureDocument(config, state.engineIds, item);
        // The title the document was just created under is the one already synced: the drain
        // holds the map as it was read, and without this the rename pass that follows asked the
        // engine to rename a document to the name it had been given a moment before.
        if (!known && state.syncedTitles) state.syncedTitles[item.documentId] = item.documentName;
        try {
            await api(config, 'POST', `/api/documents/${engineId}/metrics`, toEnvelope(items));
            return;
        } catch (err) {
            // Only a 404 the engine wrote says the document is gone. A proxy's or a portal's page
            // (`notJson`) says nothing of it: forgetting the document on that word opened a
            // second one as soon as the engine was back, and orphaned the first.
            if (err.status !== 404 || err.notJson || attempt > 0) throw err;
            // file deleted on the engine side: we recreate one for this document
            delete state.engineIds[item.documentId];
            await chrome.storage.local.set({ engineIds: state.engineIds });
        }
    }
}

// Engine file associated with a document (null if not yet created or deleted on the engine side).
async function docInfo(documentId) {
    const { engineIds } = await getState();
    const engineId = engineIds[documentId];
    if (!engineId) return { engineId: null, file: null };
    try {
        const file = await api(await getConfig(), 'GET', `/api/documents/${engineId}`, undefined, DOCUMENT_GONE);
        if (file?.closed_at) await noteClosed(documentId, engineId);
        return { engineId, file };
    } catch (err) {
        if (err.status !== 404 || err.notJson) throw err;
        // A 404 is also what a token that died answers here: this read serves public documents,
        // so the engine takes a caller it cannot name for a stranger instead of refusing them.
        // Forgetting the document on that word alone opened a second one at the next pairing.
        // A call that does require the token says which it is, and its 401 is thrown as it comes.
        const config = await getConfig();
        noteExempt(await api(config, 'GET', '/api/auth/me'), config.token).catch(logFailure);
        await withLock(async () => {
            const state = await getState();
            delete state.engineIds[documentId];
            delete state.closed[documentId];
            await chrome.storage.local.set({ engineIds: state.engineIds, closed: state.closed });
        });
        return { engineId: null, file: null };
    }
}

// Assignments the student is enrolled in. Submitting a file to an assignment is reserved for
// students: for any other role (teacher, administrator, free account), no assignments.
async function listAssignments() {
    const config = await getConfig();
    const me = await readMe(config.engineUrl, config.token);
    if (me.role !== 'student') return [];
    return api(config, 'GET', '/api/assignments');
}

// --- THE STATEMENT OF THE ASSIGNMENT A DOCUMENT ANSWERS ---
//
// Read on demand, when the student opens it in the popup — never on a timer, never from a sensor.
// The identifiers arrive in a message and go into a path: checked first (see `ENGINE_ID`).
//
// A 404 is an answer here, and so is a 403: the assignment has not started or is gone, the
// engine is one that does not open these reads to an agent's token, or — for the handouts — the
// exam has not started. Neither is counted as a refusal of the agent's work.
function statementId(value) {
    if (!STATEMENT_ID.test(String(value || ''))) throw new HttpError(404, t('statement.unavailable'));
    return value;
}

// What the popup shows of an assignment (`statementOf`, rules.js): text, never markup. The
// handouts are listed apart, and a list refused or missing leaves a statement without them.
async function readStatement(assignmentId) {
    statementId(assignmentId);
    const config = await getConfig();
    const assignment = await api(config, 'GET', `/api/assignments/${assignmentId}`, undefined, DOCUMENT_GONE);
    let attachments = [];
    if (plain(assignment) && assignment.exam_waiting !== true) {
        try {
            attachments = await api(config, 'GET', `/api/assignments/${assignmentId}/attachments`, undefined, DOCUMENT_GONE);
        } catch (err) {
            if (!(err instanceof HttpError) || !DOCUMENT_GONE(err.status)) throw err;
        }
    }
    return statementOf(assignment, attachments);
}

// A handout's bytes, for the popup to hand to the browser's own download. Bounded twice — by
// what the answer announces, then by what it carried — and a page answered in the engine's
// place (a captive portal) is no handout: the engine serves none as HTML.
async function readAttachment(assignmentId, attachmentId) {
    statementId(assignmentId);
    statementId(attachmentId);
    const config = await getConfig();
    const res = await engineFetch(`${engineBase(config.engineUrl)}/api/assignments/${assignmentId}/attachments/${attachmentId}`, {
        method: 'GET',
        headers: { 'Authorization': `Bearer ${config.token}`, [AGENT_HEADER]: agentDeclaration() },
    }, UPLOAD_TIMEOUT_MS);
    if (!res.ok) return readResponse(res, DOCUMENT_GONE);
    if ((res.headers.get('Content-Type') || '').includes('text/html')) throw await notJson();
    if (Number(res.headers.get('Content-Length')) > STATEMENT_MAX_BYTES) throw new HttpError(413, t('statement.tooLarge'));
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > STATEMENT_MAX_BYTES) throw new HttpError(413, t('statement.tooLarge'));
    return toBase64(bytes);
}

// Exports a Google Doc using the student's session. Done here rather than in the tab:
// Google redirects to googleusercontent.com, readable thanks to the extension's host permissions
// but not from the page. An expired session returns the login page (HTML).
async function exportGoogleDoc(documentId, format) {
    if (!/^[a-zA-Z0-9_-]+$/.test(documentId)) throw new HttpError(0, t('error.invalidGoogleDoc'));
    // Firefox (and Chrome when site access is restricted) doesn't automatically grant the manifest
    // hosts: without them, the export redirect is blocked by CORS.
    if (!(await chrome.permissions.contains({ origins: GOOGLE_EXPORT_ORIGINS }))) {
        throw new HttpError(0, t('error.exportPermission'));
    }
    let res;
    try {
        res = await fetch(`https://docs.google.com/document/d/${documentId}/export?format=${format}`,
            { credentials: 'include', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (err) {
        throw new HttpError(0, t('error.exportBlocked', { message: err.message }));
    }
    if (!res.ok) throw new HttpError(0, t('error.exportRefused', { status: res.status }));
    if ((res.headers.get('Content-Type') || '').includes('text/html')) {
        throw new HttpError(0, t('error.exportExpired'));
    }
    return res;
}

// The text of the document, less line breaks, and its character count (like the engine's .docx
// count). The count is what a measurement window carries. The text is what the sensor compares
// with the previous export, to say how far the text moved between the two: three lengths, of
// which nothing of the text survives.
async function googleDocReading(documentId) {
    const text = (await (await exportGoogleDoc(documentId, 'txt')).text()).replace(/[\r\n\uFEFF\u200B]/g, '');
    return { volume: codePoints(text), text };
}

// Code points, exactly as `[...text].length` counts them, without the array of one element per
// character that spreading a whole document allocates every thirty seconds. The sensor holds the
// same function (content.js, COUNTING CHARACTERS), which does not load this file.
function codePoints(text) {
    let count = text.length;
    if (!/[\uD800-\uDBFF]/.test(text)) return count;
    for (let i = 0; i < text.length - 1; i++) {
        const unit = text.charCodeAt(i);
        if (unit >= 0xd800 && unit <= 0xdbff) {
            const low = text.charCodeAt(i + 1);
            if (low >= 0xdc00 && low <= 0xdfff) {
                count--;
                i++;
            }
        }
    }
    return count;
}

// Whether the frame asking is the very document it asks about. The size of a Google Doc is
// answered to any sensor; its **text** only goes back to the page that already displays it —
// a sensor also runs in the pages a student added, and none of them has any business reading
// a document open in another tab.
function showsGoogleDoc(sender, documentId) {
    const shown = (sender?.url || '').match(/^https:\/\/docs\.google\.com\/document\/d\/([a-zA-Z0-9-_]+)/);
    return !!shown && shown[1] === documentId;
}

// Sends a document's .docx to its engine document (replaces the already-sent document): the
// content comes from the popup (chosen file, Word Online), otherwise from the Google Docs export.
async function uploadDocx({ documentId, document }) {
    const { engineIds } = await getState();
    const engineId = engineIds[documentId];
    if (!engineId) throw new HttpError(404, t('error.noFile'));
    if (!document) {
        // Only Google Docs can be exported from here, and its ids are the only ones with no
        // prefix: every other editor names itself (`word:`, `overleaf:`) because it cannot.
        if (documentId.includes(':')) throw new HttpError(0, t('error.pickDocx'));
        document = toBase64(new Uint8Array(await (await exportGoogleDoc(documentId, 'docx')).arrayBuffer()));
    }
    if (document.length > MAX_UPLOAD_BASE64) throw new HttpError(413, t('error.tooLarge'));
    try {
        return await api(await getConfig(), 'PUT', `/api/documents/${engineId}`, { document }, undefined, UPLOAD_TIMEOUT_MS);
    } catch (err) {
        if (closedRefusal(err)) await noteClosed(documentId, engineId);
        throw err;
    }
}

// An engine document id, as it goes into a path. Every id this agent handles was given to it by
// the engine and kept in `engineIds` — but this one arrives in a message, and a message is the
// one thing here whose shape nobody else has checked. A slash or a `..` in it would not be an id
// any more: it would be a different route, called with the student's token. The agents that read
// an id from somewhere other than their own storage share this shape, and `make check` compares
// them: the Word and LibreOffice agents read one out of the document itself.
const ENGINE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function engineDocumentId(value) {
    if (!ENGINE_ID.test(String(value || ''))) throw new HttpError(0, t('error.noFile'));
    return value;
}

// The engine silently ignores an assignment the student isn't enrolled in: we detect it.
async function submitDocument(engineId, assignmentId) {
    engineDocumentId(engineId);
    const file = await api(await getConfig(), 'PUT', `/api/documents/${engineId}`, { assignment_id: assignmentId });
    if (file.assignment_id !== assignmentId) throw new HttpError(403, t('error.notEnrolled'));
    return file;
}

// Document opened without an engine document: we open the popup (once per document and per browser
// session) so the student creates their file and picks the assignment.
async function promptUnknownDocument(documentId, tab) {
    const config = await getConfig();
    const { engineIds, status } = await getState();
    if (!hasAuth(config) || status.state === 'auth_error' || engineIds[documentId]) return;
    const { prompted = [] } = await sessionStored('prompted');
    if (prompted.includes(documentId) || !hasAuth(await getConfig())) return;
    await chrome.storage.session.set({ prompted: [...prompted, documentId] });
    try {
        await chrome.action.openPopup({ windowId: tab.windowId });
    } catch (_) {
        // browser that refuses to open without a click (Firefox, Chrome < 127): badge on the tab
        await chrome.action.setBadgeText({ tabId: tab.id, text: 'NEW' });
        // Slate: this badge is a call to action, and slate is what actions are made of.
        await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#1e293b' });
    }
}

// --- SITES ADDED BY THE STUDENT ---
//
// Every establishment has its own Moodle, its own Canvas, its own wiki: no manifest can name
// them, and asking for `https://*/*` up front would be asking every student for access to the
// whole web to serve a few. So the student adds the address themselves, from the options page —
// which is where the browser asks them for the permission, a request needing a user gesture
// that a service worker does not have — and this registers the content script for it.
//
// What is registered persists across restarts: this function reconciles, it does not install.
const SITE_SCRIPT_ID = 'certimens-sites';

//
// One at a time: the handler that changes the list calls this, and so does the storage listener
// that sees the list change. Two passes interleaved both unregistered, then both registered —
// and the second registration is refused, with the same id.
let siteScriptsSync = Promise.resolve();
function syncSiteScripts() {
    const run = siteScriptsSync.then(syncSiteScriptsOnce, syncSiteScriptsOnce);
    siteScriptsSync = run.catch(() => {});
    return run;
}

async function syncSiteScriptsOnce() {
    // Dynamic registration is Chrome 96+, Firefox 102+, Safari 16.4+. An older host keeps the
    // three editors of the manifest and simply has no sites: nothing here throws.
    if (!chrome.scripting || !chrome.scripting.registerContentScripts) return;
    const { sites = [] } = await stored('sites');
    // A permission revoked from the browser's own settings leaves the address in the list; it
    // must not leave a script registered for it.
    const granted = [];
    for (const match of sites) {
        if (await chrome.permissions.contains({ origins: [match] })) granted.push(match);
    }
    const registered = await chrome.scripting.getRegisteredContentScripts();
    if (registered.some((script) => script.id === SITE_SCRIPT_ID)) {
        await chrome.scripting.unregisterContentScripts({ ids: [SITE_SCRIPT_ID] });
    }
    if (granted.length === 0) return;
    await chrome.scripting.registerContentScripts([{
        id: SITE_SCRIPT_ID,
        matches: granted,
        js: ['content.js'],
        // Not every frame: the rich editors of Moodle and Canvas put their body in a
        // same-origin iframe, which the sensor attaches to itself. Injecting there as well
        // would put two sensors on the same keystrokes.
        allFrames: false,
        runAt: 'document_idle',
        persistAcrossSessions: true,
    }]);
}

// --- SITES THE SCHOOL PROPOSES ---
//
// A third source, beside the editors the manifest names and the addresses the student adds: the
// school tells the engine where its students write — its Moodle, its Canvas, its wiki — and the
// agent reads that list to **propose** those addresses.
//
// It proposes and never grants. `chrome.permissions.request` only answers to a gesture, which a
// service worker does not have and which no server will ever have either: the student confirms
// each origin in their browser's own dialog, from the options page. What this removes is the
// typing — which is where a student gets it wrong — and nothing else. The student is still free
// to add an address nobody proposed, and to refuse every one of these.
//
// An engine that does not know the route is an engine that proposes nothing: the refusal is
// swallowed and the last list read is kept, so a school's addresses do not disappear from the
// page because the network did.
const PROPOSED_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// The list rides on `/api/auth/me` rather than on a route of its own, because an agent knows an
// account and never a school. So it costs no call at all: every `me` this agent already makes —
// the one that ends a pairing, the one behind the assignment list, the one the options page
// triggers — refreshes it on the way past. `refreshProposedSites` only exists for the days an
// agent asks nothing else.
//
// Only for the token the answer was asked with, like the exemption below: an answer that comes
// after a sign-out is nobody's.
async function noteProposedSites(me, token) {
    const { config } = await stored('config');
    if (!config || config.token !== token) return;
    await chrome.storage.local.set({ proposedSites: proposedBy(me) });
}

function proposedBy(me) {
    return {
        // Only what this agent can actually ask a browser for. The list comes from a server,
        // and `https://*/*` or a `javascript:` in it would be a request for something the
        // student never agreed to read in a permission dialog.
        sites: (Array.isArray(me?.writing_sites) ? me.writing_sites : []).map(proposedMatch).filter(Boolean).slice(0, 16),
        at: Date.now(),
    };
}

// The account behind a token, and what its school proposes, which arrive together. Every read of
// `me` goes through here: one that skipped it would leave the list a day stale for no reason.
async function readMe(engineUrl, token) {
    const me = await api({ engineUrl, token }, 'GET', '/api/auth/me');
    await noteProposedSites(me, token);
    noteExempt(me, token).catch(logFailure);
    return me;
}

// Whether the account is exempt from measurement, which rides on `/api/auth/me` like the
// proposed sites and is refreshed the same way: by every `me` this agent already reads, and by
// no call of its own. For an exempt account the engine answers 201 to a push and throws it
// away, so the agent stops queueing instead (see `enqueue`) — and starts again the day a `me`
// stops saying so.
//
// Under the queue's lock, the configuration read again inside it, and only for the token the
// answer was asked with: a sign-out or another pairing may have happened while the engine was
// answering, and writing the old configuration back would bring a revoked token back with it.
// Not awaited by the read that noticed: the lock may be held across a send.
function noteExempt(me, token) {
    const exempt = !!me && me.measurement_exempt === true;
    return withLock(async () => {
        const { config } = await stored('config');
        if (!config || !config.token || config.token !== token || !!config.exempt === exempt) return;
        await chrome.storage.local.set({ config: { ...config, exempt } });
    });
}

// An install paired before the expiry was kept holds a `tokenId` and no `tokenExpiresAt`: the
// list is read again, **once**, when a window next asks for the state. Once per answer, that is:
// an engine that could not be asked leaves the question open, for the next run of this worker
// rather than the next refresh — the options page asks for the state every five seconds. A
// refusal that is an answer (an engine too old for the route) is remembered as "no date".
//
// Never awaited by the window that triggered it: the warning shows at its next opening, and a
// popup must not wait on the engine to draw itself.
let expiryAsked = false;
async function learnTokenExpiry() {
    const config = await getConfig();
    if (expiryAsked || !hasAuth(config) || !config.tokenId || config.tokenExpiresAt !== undefined) return;
    expiryAsked = true;
    let tokens = null;
    try {
        tokens = await api(config, 'GET', '/api/auth/tokens');
    } catch (err) {
        if (!lastingRefusal(err)) return;
    }
    await withLock(async () => {
        const { config: current } = await stored('config');
        if (!current || current.token !== config.token || current.tokenExpiresAt !== undefined) return;
        await chrome.storage.local.set({ config: { ...current, tokenExpiresAt: tokenExpiry(tokens, current.tokenId) } });
    });
}

async function refreshProposedSites(force = false) {
    const config = await getConfig();
    if (!hasAuth(config)) return;
    const { proposedSites } = await stored('proposedSites');
    if (!force && proposedSites && Date.now() - proposedSites.at < PROPOSED_MAX_AGE_MS) return;
    try {
        await readMe(config.engineUrl, config.token);
    } catch (_) {
        // An engine out of reach, or one too old to carry the field: neither is worth a word to
        // the student, and neither is a reason to forget what the school proposed yesterday. A
        // `me` that answers without the field, on the other hand, is a school proposing nothing
        // — that is an answer, and it is recorded as one.
    }
}

// One proposed address, as the match pattern the permission will be asked for — or null when it
// is not an address this agent may ask for at all.
function proposedMatch(raw) {
    try {
        const url = new URL(String(raw));
        // https only, and the origin exactly: a wildcard host would have the student grant a
        // whole domain, and a path would promise a narrowing a permission cannot honour.
        if (url.protocol !== 'https:' || url.hostname.includes('*')) return null;
        return url.origin + '/*';
    } catch (_) {
        return null;
    }
}

// A permission taken back from the browser's own settings: the address leaves the list, which is
// what unregisters the script and stops the sensor in the pages already open.
async function dropRevokedSites() {
    const { sites = [] } = await stored('sites');
    const held = [];
    for (const match of sites) if (await chrome.permissions.contains({ origins: [match] })) held.push(match);
    if (held.length < sites.length) await setSites(held);
}

async function setSites(sites) {
    await chrome.storage.local.set({ sites });
    await syncSiteScripts();
    return { sites };
}

// --- 3. QUEUE ---
// `reached` says whether the engine answered at all. An answer that is an error still keeps the
// queue waiting, but it is not an outage: only a window that waited for want of a network may
// say `offline`, and only those may leave together (see `enqueue` and `nextBatch`).
//
// `retryAt` is the instant before which the engine asked not to be called again (a 429 or a 503
// with a readable `Retry-After`), on the wall clock. It lives in the stored status because this
// worker may be stopped at any moment: the alarm that wakes the next one reads it there.
//
// Only a 401 the engine wrote says anything of the token: a proxy asking for its own sign-in
// answers one too, and the queue waits behind it like behind any other wall.
function failureStatus(err) {
    if (err.status === 401 && !err.notJson) return { state: 'auth_error', message: t('sync.auth_error') };
    /** @type {CertimensStatus} */
    const status = { state: 'offline', message: err.message, reached: !!err.status };
    if (err.retryAfter) status.retryAt = Date.now() + err.retryAfter;
    return status;
}

// Writes something that grows with what the student does. The browser may refuse it (the area is
// full, the disk is): what was to be kept is lost, and the windows say so until a write passes.
async function keep(values) {
    try {
        await chrome.storage.local.set(values);
    } catch (err) {
        logFailure(err);
        await chrome.storage.session.set({ storageFailed: true });
        return false;
    }
    const { storageFailed } = await sessionStored('storageFailed');
    if (storageFailed) await chrome.storage.session.remove('storageFailed');
    return true;
}

// A window written while the engine was out of reach is stamped here, once, at the moment it
// is queued — not when it finally leaves. What tells us is our own last attempt, not
// navigator.onLine: a captive portal answers the link layer and never the engine, and the
// four other agents have no such API to begin with. An engine that answered that attempt with
// an error was reached: what queues behind it is not stamped, and leaves one window at a time.
function enqueue(item) {
    return withLock(async () => {
        const config = await getConfig();
        // A window measured with nobody signed in belongs to no account, and the queue would
        // hold it for whichever account pairs next, which would then send it under its own
        // bearer. The content scripts stop counting on the same signal; this is the side that
        // does not depend on a page having seen it yet.
        if (!ofThisSession(config, item.window)) return;
        // Nor is a window of an account exempt from measurement kept: the engine would answer
        // 201 and throw it away, and the popup would read "up to date" over measurements nobody
        // holds. The sensors are not told — the exemption is the engine's to lift, and the next
        // `me` that stops saying it is all it takes to start again.
        if (config.exempt) return;
        const state = await getState();
        if (isClosed(state, item.documentId)) return;
        // The queue is rewritten here anyway, so this is where it is compacted: what has already
        // been pushed is dropped and the cursor goes back to zero. One write per measured
        // window, which is what it has always cost.
        const pending = state.queue.slice(state.queueSent);
        const unreachable = state.status.state === 'offline' && !state.status.reached;
        pending.push(unreachable ? { ...item, offline: true } : item);
        if (!await keep({ queue: pending.slice(-MAX_QUEUE), queueSent: 0 })) {
            await countEvent('queue.dropped');
            return;
        }
        // The oldest windows that a full queue has just pushed out, lost for good.
        await countEvent('queue.dropped', pending.length - MAX_QUEUE);
    });
}

// The windows that leave in the next request. A live window leaves alone. What waited out an
// outage leaves in batches: the windows that follow the head in the queue, as long as they
// were sealed by the same session of the same document, each stamped `offline`, with a `seq`
// that goes up — and no more than BATCH_MAX_WINDOWS of them. A batch holding one window that
// is not `offline` would be flagged by the engine, so one such window ends the batch. Only
// neighbours are batched: the cursor that keeps a window from leaving twice is a position in
// the queue.
function nextBatch(state, alone) {
    const head = state.queue[state.queueSent];
    const batch = [head];
    if (alone || !head.offline) return batch;
    for (let i = state.queueSent + 1; i < state.queue.length && batch.length < BATCH_MAX_WINDOWS; i++) {
        const next = state.queue[i];
        if (!sendable(next) || !next.offline || next.documentId !== head.documentId
                || next.session !== head.session || !(next.window.seq > batch[batch.length - 1].window.seq)) break;
        batch.push(next);
    }
    return batch;
}

// The documents the engine lastingly refuses to create, out of the way of the others: their
// windows are moved to the tail of the queue, in their order, at most ASIDE_MAX_WINDOWS of them
// (the oldest go). Returns the position the drain stops at. The queue is only written when
// something moved. A document that exists by now — created by hand from the popup — is not aside.
async function putAside(state) {
    const isAside = (item) => !!item && Object.hasOwn(state.setAside, item.documentId) && !state.engineIds[item.documentId];
    const waiting = state.queue.slice(state.queueSent);
    const aside = waiting.filter(isAside);
    const others = waiting.length - aside.length;
    const excess = aside.length - ASIDE_MAX_WINDOWS;
    if (excess <= 0 && !waiting.slice(0, others).some(isAside)) return state.queueSent + others;
    state.queue = [...waiting.filter((item) => !isAside(item)), ...aside.slice(-ASIDE_MAX_WINDOWS)];
    state.queueSent = 0;
    await chrome.storage.local.set({ queue: state.queue, queueSent: 0 });
    await countEvent('queue.dropped', excess);
    return others;
}

// `asked`: a person asked for this attempt ("send now", or a sign-out about to clear the queue).
// It is the same drain — the same lock, the same answers read the same way — except that it does
// not wait out a delay the engine asked for. Strictly `true`, and never handed bare to a
// `.then()`, which would pass it whatever the promise before resolved to.
function drain(asked = false) {
    return withLock(async () => {
        const [config, state] = await Promise.all([getConfig(), getState()]);
        if (!hasAuth(config)) {
            await setStatus({ state: 'unconfigured' });
            return;
        }
        // The engine said when to come back (Retry-After): the alarm, a window just sealed, a
        // title that changed all find the status as it stands and leave it there.
        if (asked !== true && stillWaiting(state.status.retryAt)) return;
        // The documents set aside whose turn has not come back; a person asking asks for all.
        const before = JSON.stringify(state.setAside);
        for (const [id, { until }] of Object.entries(state.setAside)) {
            if (asked === true || !(until > Date.now() && until - Date.now() <= ASIDE_RETRY_MS)) delete state.setAside[id];
        }
        let end = await putAside(state);
        // Set when the engine refused a batch: its windows are then sent one at a time, until
        // the one it refuses has been found and dropped.
        let alone = false;
        while (state.queueSent < end) {
            // An entry that is not a window of the body — queued by a build that sealed
            // another shape — is dropped where it stands: there is one body, and nothing is
            // translated into it.
            if (!sendable(state.queue[state.queueSent])) {
                state.queueSent++;
                await chrome.storage.local.set({ queueSent: state.queueSent });
                continue;
            }
            const batch = nextBatch(state, alone);
            try {
                await pushWindows(config, state, batch);
            } catch (err) {
                // The document, not the window: everything that waits for it goes at once, and
                // the other documents' windows go on leaving.
                if (closedRefusal(err) && !err.creation) {
                    alone = false;
                    await markClosed(state, batch[0].documentId);
                    end = await putAside(state);
                    continue;
                }
                // Neither a 400 nor a 409 says anything of the window when it is the *document*
                // that could not be created (`creation`): the window waits. Nor does one the
                // engine did not write (`notJson`, a proxy's page): it waits as if unanswered.
                // A 413 is final whatever its body — the front of the engine bounds a body's size,
                // and answers in HTML too: resending will not shrink it.
                const final = err.status === 413 || ((err.status === 400 || err.status === 409) && !err.notJson);
                if (final && !err.creation) {
                    // A refusal names one window, and a batch would take the others down with
                    // it: they are sent again one by one.
                    if (batch.length > 1) {
                        alone = true;
                        continue;
                    }
                    alone = false;
                    // measurement rejected by the engine: resending it would block the queue forever
                    // — and so would a number the engine already holds for another window (409).
                    // The window is named by its number and its date, never by the item: its
                    // title is the student's, and for a site they added `documentId` is the
                    // page's address, query string and all — neither is something to leave in
                    // a console. Nor is the refusal's sentence, which may quote the name.
                    console.warn('Certimens: measurement rejected', err.status, err.code,
                        batch[0].window.seq, new Date(batch[0].window.at).toISOString());
                    // Lost for good, and the student never sees it: the one place it is said.
                    await countEvent(windowRefusalEvent(err));
                } else if (err.creation && lastingRefusal(err) && !err.notJson) {
                    // The document is refused, not the window: its windows wait, and the other
                    // documents' go on leaving.
                    alone = false;
                    state.setAside[batch[0].documentId] = { until: Date.now() + ASIDE_RETRY_MS, message: err.message };
                    await chrome.storage.local.set({ setAside: state.setAside });
                    end = await putAside(state);
                    continue;
                } else {
                    await setStatus(failureStatus(err));
                    return;
                }
            }
            // The cursor moves before the next send, so nothing is ever pushed twice — and it is
            // a number, so this write does not grow with the queue behind it.
            state.queueSent += batch.length;
            await chrome.storage.local.set({ queueSent: state.queueSent });
        }
        // Everything waiting has left: the array goes with it, in one write — but for the
        // documents set aside, which are remembered as long as something of theirs waits.
        if (state.queueSent > 0) {
            state.queue = state.queue.slice(state.queueSent);
            state.queueSent = 0;
            await chrome.storage.local.set({ queue: state.queue, queueSent: 0 });
        }
        const waiting = new Set(state.queue.map((item) => item?.documentId));
        for (const id of Object.keys(state.setAside)) if (!waiting.has(id)) delete state.setAside[id];
        if (JSON.stringify(state.setAside) !== before) await chrome.storage.local.set({ setAside: state.setAside });
        try {
            await syncTitles(config, state);
        } catch (err) {
            await setStatus(failureStatus(err));
            return;
        }
        // An exempt account is never "synced": nothing of it is sent, and the popup says so.
        await setStatus({ state: config.exempt ? 'idle' : 'synced' });
    });
}

// --- 4. BADGE ---
// The badge carries a state, not the brand: it uses the verdict colors, which sit outside the
// brand guidelines, rather than the slate and gold of the rest of the UI. Blue / amber / claret
// and not green / orange / red — ui.css says why, and these are the same three values.
async function refreshBadge() {
    const state = await getState();
    const { status, paused } = state;
    const queued = pendingCount(state);
    let text = 'ON';
    let color = '#1d4ed8';
    if (paused) {
        // Slate, not a verdict colour: a pause is a choice the student made, not a problem — but
        // it must be visible on every tab, all the time.
        text = 'II';
        color = '#1e293b';
    } else if (status.state === 'unconfigured' || status.state === 'auth_error') {
        text = 'OFF';
        color = '#881337';
    } else if (queued > 0) {
        text = String(Math.min(queued, 999));
        color = '#b45309';
    }
    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color });
}

// --- 5. DEBUG MODE ---
// Switched on from the options page: the last measurement windows are kept, so what the sensor
// counts can be compared with what the engine displays. Counters only, never any text.
const DEBUG_LOG_MAX = 30;
const KEYSTROKE_RUNS = new Set(['type', 'erase', 'nav', 'other']);

// A window as the debug journal shows it: a handful of figures a tester can check by hand.
// The first three are read from the runs the way the engine reads them; nothing here is sent.
function debugValues(window) {
    const runs = window.runs;
    const count = (kind) => runs.filter((run) => run[0] === kind).length;
    /** @type {Record<string, number>} */
    const values = {
        keystrokes_total: runs.reduce((sum, run) => sum + (KEYSTROKE_RUNS.has(run[0]) ? run[1] : 0), 0),
        paste_events: count('paste'),
        self_paste_events: count('self'),
        immediate_corrections: window.counts.corrections,
        deferred_reformulations: window.counts.reformulations,
        macro_revisions: window.counts.revisions,
        navigation_jumps: window.counts.jumps,
        focus_losses: window.counts.exits,
        injected_chars_after_return: window.counts.back_chars,
        effective_time_ms: window.active,
    };
    if (window.flight) {
        values.flight_median_ms = window.flight.med;
        values.flight_mad_ms = window.flight.mad;
    }
    if (window.text) values.real_volume_chars = window.text.len;
    return values;
}

// Under the queue's lock and for a session only, like `enqueue`: a sign-out empties the journal,
// and the window it seals in every open page arrives after it did.
function debugRecord(item, reason) {
    return withLock(async () => {
        const { debug, debugLog = [] } = await stored(['debug', 'debugLog']);
        if (!debug || !ofThisSession(await getConfig(), item.window)) return;
        // The title is kept for the options page, where the student reads their own journal;
        // the console is given the figures only.
        const entry = { documentName: item.documentName, reason, values: debugValues(item.window) };
        console.log('Certimens:', { reason, values: entry.values });
        await chrome.storage.local.set({ debugLog: [...debugLog, { at: new Date().toISOString(), ...entry }].slice(-DEBUG_LOG_MAX) });
    });
}

// --- 6. PROBLEM REPORT ---
// "Signaler un problème" opens the help form of the Certimens space, prefilled with what this
// worker knows of the agent (report.js builds the block; docs/moteur.md says what goes in it).
// Built here and not in a page: the configuration, the queue, the status and the counters all
// live in this worker's storage, and a page handed the configuration would be handed the token.

// The browser and its major version, as the browser names itself — never a guess. Firefox
// answers `getBrowserInfo`; Chromium names its brands (UA client hints), where the GREASE entry
// ("Not A;Brand") is noise and "Chromium" is only kept when nothing more precise is there
// (Chrome, Edge, Opera and Brave all list it); Safari has neither, and its user agent says
// `Version/18.2 … Safari/…`. A user agent that matches none of these is left unnamed. Only the
// name and the major version come out of here: the user agent string itself never leaves this
// function. Read by the problem report and by the telemetry's host context.
/** @returns {Promise<{ name: string, major: string } | null>} */
async function browserIdentity() {
    const major = (version) => String(version || '').split('.')[0];
    try {
        /** @type {any} */
        const runtime = /** @type {any} */ (globalThis).browser?.runtime || chrome.runtime;
        if (typeof runtime.getBrowserInfo === 'function') {
            const info = await runtime.getBrowserInfo();
            if (info?.name && major(info.version)) return { name: String(info.name), major: major(info.version) };
        }
    } catch (_) { /* not Firefox, or it would not say */ }
    const nav = typeof navigator === 'undefined' ? null : /** @type {any} */ (navigator);
    const brands = (nav?.userAgentData?.brands || [])
        .filter((entry) => entry && entry.brand && !/not.?a.?brand/i.test(entry.brand));
    const named = brands.find((entry) => entry.brand !== 'Chromium') || brands[0];
    if (named && major(named.version)) return { name: String(named.brand), major: major(named.version) };
    const agent = String(nav?.userAgent || '');
    // Named as the client hints of the same browser would name it.
    /** @type {Array<[RegExp, string]>} */
    const known = [[/\bEdg\/(\d+)/, 'Microsoft Edge'], [/\bOPR\/(\d+)/, 'Opera'], [/\bFirefox\/(\d+)/, 'Firefox'],
        [/\bChrome\/(\d+)/, 'Google Chrome'], [/\bVersion\/(\d+)[\d.]* (?:Mobile\/\S+ )?Safari\//, 'Safari']];
    for (const [pattern, name] of known) {
        const found = pattern.exec(agent);
        if (found) return { name, major: found[1] };
    }
    return null;
}

// The report's spelling of it: `Chrome 141`, `Edge 140`, `Firefox 128`, or null.
const BRAND_NAMES = { 'Google Chrome': 'Chrome', 'Microsoft Edge': 'Edge' };

async function browserName() {
    const identity = await browserIdentity();
    return identity ? `${BRAND_NAMES[identity.name] || identity.name} ${identity.major}` : null;
}

// The system as the browser names it: `linux x86-64`, `win x86-64`, `mac arm`.
async function platformName() {
    try {
        const info = await chrome.runtime.getPlatformInfo();
        return [info?.os, info?.arch].filter(Boolean).join(' ') || null;
    } catch (_) {
        return null;
    }
}

// The values of the block, named one by one: like `publicPairing`, a field added to the stored
// state later is not handed over by default. No token, no device code, no e-mail, no document.
async function reportValues() {
    const [config, state, { telemetry }] = await Promise.all([getConfig(), getState(), stored('telemetry')]);
    return {
        agent: agentDeclaration(),
        host: await browserName(),
        os: await platformName(),
        language: currentLanguage(),
        engine: reportEngine(config.engineUrl),
        signed_in: reportFlag(hasAuth(config)),
        paused: reportFlag(state.paused),
        status: reportStatus(state.status),
        queued: pendingCount(state),
        counters: reportCounters(telemetryEvents(telemetry)),
        at: reportTime(new Date()),
    };
}

async function reportLink() {
    const config = await getConfig();
    return reportUrl(config.engineUrl, await reportValues());
}

// --- 7. EVENTS ---
function logFailure(err) {
    console.warn('Certimens:', err);
}

// --- WHOSE DOCUMENT A SENSOR MAY SPEAK FOR ---
// A sensor names the document its windows and its title go to, and that name selects an engine
// document written with the student's token. It runs in a page — one the student added may be
// any page — so the name is held to the page that sent it: a Google Docs id from docs.google.com
// alone, a `word:` or an `overleaf:` id from those editors' hosts, and from anywhere else only
// `site:` followed by that very host. A renderer taken over on an added site can then say what
// it likes of its own address, and nothing of the document open in the next tab. The hosts are
// the ones content.js picks its editor by.
const GOOGLE_DOC_ID = /^[a-zA-Z0-9_-]+$/;

function ownDocument(sender, documentId) {
    if (typeof documentId !== 'string') return false;
    let url;
    try {
        url = new URL(sender?.url || '');
    } catch (_) {
        return false;
    }
    const host = url.hostname;
    if (host === 'docs.google.com') return GOOGLE_DOC_ID.test(documentId);
    if (host === 'overleaf.com' || host.endsWith('.overleaf.com')) return documentId.startsWith('overleaf:');
    if (host.endsWith('.officeapps.live.com') || host.endsWith('.cloud.microsoft')) return documentId.startsWith('word:');
    return documentId.startsWith(`site:${host}/`);
}

// Fire-and-forget messages sent by the content script.
const NOTIFICATIONS = {
    CERTIMENS_METRICS(message, sender) {
        // Checked before it is queued: what a page hands over goes into a request made with
        // the student's token. A message that is not a window in full is dropped.
        const item = sealedWindow(message);
        if (!item) {
            console.warn('Certimens: a page sent something that is not a measurement window, it is dropped.');
            return;
        }
        enqueue(item).then(() => drain()).then(() => tellClosed(item.documentId, sender.tab?.id)).catch(logFailure);
        debugRecord(item, message.reason).catch(logFailure);
    },
    CERTIMENS_DOC_OPENED(message, sender) {
        noteTitle(message.documentId, message.documentName).catch(logFailure);
        if (sender.tab) promptUnknownDocument(message.documentId, sender.tab).catch(logFailure);
        tellClosed(message.documentId, sender.tab?.id).catch(logFailure);
    },
    CERTIMENS_DOC_TITLE(message) {
        noteTitle(message.documentId, message.documentName).catch(logFailure);
    },
    // A sensor that found no editor where its editor should be (content.js, once per page).
    CERTIMENS_SENSOR_UNAVAILABLE() {
        countEvent('sensor.unavailable');
    },
};

// Requests from the popup, the options page and the content script. Each handler returns the
// response fields: the caller gets { ok: true, ...fields } or { ok: false, status, message }.
const REQUESTS = {
    async CERTIMENS_STATUS() {
        const [config, state, { storageFailed }] = await Promise.all([getConfig(), getState(), sessionStored('storageFailed')]);
        const refused = Object.values(state.setAside);
        // An install paired before the token's end date was kept: asked for now, shown next time.
        learnTokenExpiry().catch(logFailure);
        return {
            engineUrl: config.engineUrl,
            email: config.email,
            displayName: config.displayName,
            language: config.language,
            configured: hasAuth(config),
            queued: pendingCount(state),
            // Since when the oldest of them waits, and until when the engine asked to be left
            // alone: what the sending line says beside the count.
            queuedSince: queuedSince(state),
            retryAt: stillWaiting(state.status.retryAt) ? state.status.retryAt : null,
            documents: Object.keys(state.engineIds).length,
            status: state.status,
            paused: state.paused,
            // The documents the engine refuses to create, how many and why; and whether the
            // browser refused to keep the last measurement.
            refused: refused.length ? { count: refused.length, message: refused[0].message } : null,
            storageFailed: !!storageFailed,
            // Named one by one, like everything a page is told: the days left before the token
            // expires when that is worth a warning (never the token, never its id), and whether
            // the account is exempt from measurement.
            tokenExpiresInDays: hasAuth(config) ? tokenDaysLeft(config.tokenExpiresAt) : null,
            exempt: hasAuth(config) && !!config.exempt,
        };
    },
    // "Send now", from the popup or the options page: the drain the alarm runs, at once, and
    // without waiting out a `Retry-After` — a person asked. Answers the state as it is afterwards,
    // so the window that asked redraws from one message.
    async CERTIMENS_SEND_NOW() {
        await drain(true);
        return REQUESTS.CERTIMENS_STATUS();
    },
    // Suspending stops the measurement in every open document; the queue keeps going. The
    // content scripts flush their window when they see the key change.
    async CERTIMENS_SET_PAUSED(message) {
        await chrome.storage.local.set({ paused: !!message.paused });
        await refreshBadge();
        return { paused: !!message.paused };
    },
    async CERTIMENS_WHOAMI() {
        const config = await getConfig();
        const me = await readMe(config.engineUrl, config.token);
        drain();
        return { me };
    },
    // Pairing is driven here, not in the popup: the popup closes the moment the student
    // switches to the tab where they confirm the code, and a flow that died with it would never
    // finish. The state lives in storage and the retry alarm keeps asking.
    async CERTIMENS_PAIR_START(message) {
        const pairing = await startPairing(message.engineUrl);
        await replacePairing(pairing);
        return { pairing: publicPairing(pairing) };
    },
    // Asked by the popup whenever it opens, so coming back to it finishes the pairing at once
    // instead of waiting for the next alarm.
    async CERTIMENS_PAIR_STATE() {
        const me = await advancePairing();
        const { pairing } = await stored('pairing');
        // Whether the token the last pairing replaced is still alive: said once, by the window
        // that asks.
        const { tokenLeft } = await sessionStored('tokenLeft');
        if (tokenLeft) await chrome.storage.session.remove('tokenLeft');
        return { me, pairing: pairing ? publicPairing(pairing) : null, tokenLeft: !!tokenLeft };
    },
    async CERTIMENS_PAIR_CANCEL() {
        await replacePairing();
        return {};
    },
    async CERTIMENS_LOGOUT() {
        const config = await getConfig();
        // What still waits is cleared below, for good: it is tried once more while the token
        // that measured it is still valid, whatever delay the engine had asked for. The page
        // asked the student first (`confirmLogout`) — what this attempt does not get through
        // is what they were told would be lost.
        if (hasAuth(config) && pendingCount(await getState()) > 0) await drain(true);
        // Whether the engine really destroyed the credential, rather than whether we tried. The
        // local wipe happens either way — a token we keep is worse than one we cannot reach —
        // but a student told their token was revoked when it is still live has been told the
        // one thing that would have made them act.
        let revoked = await revokeToken(config);
        // Under the lock, and the token first. The content scripts react to `signedIn` by
        // sealing their open window, whose `enqueue` then finds nobody signed in and keeps
        // nothing; written the other way round, that window read the token still in place,
        // queued itself after the wipe, and waited for whichever account paired next — which
        // sent it under its own bearer. Only the address and the language are kept, so the
        // next pairing starts where this one did rather than from nothing.
        //
        // A pairing in flight ends with the session, or it would open the next one by itself.
        const left = await withLock(async () => {
            const current = await stored(['config', 'pairing']);
            await chrome.storage.local.set({
                signedIn: false,
                config: { engineUrl: config.engineUrl, language: config.language },
            });
            await clearAccountState();
            return current;
        });
        dropHeldToken(left.pairing);
        // A pairing that completed while the token above was being revoked brought another.
        if (left.config?.token && left.config.token !== config.token) {
            revoked = await revokeToken(/** @type {any} */ (left.config)) && revoked;
        }
        await refreshBadge();
        return { revoked };
    },
    // What a sensor needs to know before counting anything (see WHAT A CONTENT SCRIPT MAY READ).
    CERTIMENS_SENSOR_STATE: () => sensorState(),
    // `tabId`: the tab the popup was opened on, whose sensor is told what the engine just said of
    // its document — closed, or not any more.
    async CERTIMENS_DOC_INFO(message) {
        const info = await docInfo(message.documentId);
        await tellClosed(message.documentId, message.tabId);
        return info;
    },
    async CERTIMENS_ASSIGNMENTS() {
        return { assignments: await listAssignments() };
    },
    // The statement of the assignment the open document answers, and one of its handouts: asked
    // by the popup, on a click.
    async CERTIMENS_STATEMENT(message) {
        return { statement: await readStatement(message.assignmentId) };
    },
    async CERTIMENS_STATEMENT_ATTACHMENT(message) {
        return { bytes: await readAttachment(message.assignmentId, message.attachmentId) };
    },
    async CERTIMENS_GDOCS_VOLUME(message, sender) {
        // Asked by the sensor of Google Docs alone: the export is made with the student's Google
        // session, and a site they added has no business having one made.
        if (!(sender?.url || '').startsWith('https://docs.google.com/')) throw new HttpError(0, t('error.invalidGoogleDoc'));
        const { volume, text } = await googleDocReading(message.documentId);
        return showsGoogleDoc(sender, message.documentId) ? { volume, text } : { volume };
    },
    async CERTIMENS_UPLOAD_DOCX(message) {
        return { file: await uploadDocx(message) };
    },
    async CERTIMENS_SUBMIT_FILE(message) {
        return { file: await submitDocument(message.engineId, message.assignmentId) };
    },
    CERTIMENS_CREATE_FILE: (message) => createFileFor(message.documentId, message.documentName, message.editorTitle),
    async CERTIMENS_SITES() {
        const { sites = [], proposedSites } = await stored(['sites', 'proposedSites']);
        return {
            sites,
            // What the school proposes and the student has not taken up yet: one already added
            // is no longer a proposal, it is a site of theirs.
            proposed: (proposedSites?.sites || []).filter((match) => !sites.includes(match)),
        };
    },
    // Asked by the options page when it opens: the school may have named a new address since
    // the daily refresh, and the student is looking at the list right now.
    async CERTIMENS_REFRESH_SITES() {
        await refreshProposedSites(true);
        return REQUESTS.CERTIMENS_SITES();
    },
    // The permission has already been granted by the options page, where the student's click
    // stands for the gesture the browser requires; all that is left here is to register.
    async CERTIMENS_ADD_SITE(message) {
        const { sites = [] } = await stored('sites');
        if (sites.includes(message.match)) return { sites };
        return setSites([...sites, message.match]);
    },
    // Removing drops the permission too: an address taken out of the list must not leave the
    // extension holding access to it.
    async CERTIMENS_REMOVE_SITE(message) {
        const { sites = [] } = await stored('sites');
        // The permission goes whatever happens to the registration: an address taken out of
        // the list and still held is the one outcome this handler exists to prevent.
        try {
            return await setSites(sites.filter((match) => match !== message.match));
        } finally {
            try {
                await chrome.permissions.remove({ origins: [message.match] });
            } catch (_) { /* already gone, or a permission the browser will not give back */ }
        }
    },
    // "Signaler un problème", from the popup or the options page: the help form, in a tab of its
    // own. A window of ours only (see FROM_A_SENSOR): the block describes the agent, and a page a
    // sensor sits in has no business opening tabs on the engine's address.
    async CERTIMENS_REPORT() {
        await chrome.tabs.create({ url: await reportLink() });
        return {};
    },
};

// The requests a sensor is allowed to make, which are two: the volume of a Google Doc,
// read by an export the page itself cannot follow (Google redirects it to googleusercontent.com)
// and which this worker can, holding the host permissions; and the four values it starts
// from, where it can no longer read them from the storage itself.
//
// Everything else in `REQUESTS` belongs to a window of ours. The distinction is not idle:
// `CERTIMENS_PAIR_START` settles **which engine holds the session** — a pairing opened against
// another address, answered by a token, moves the account and everything measured with it — and
// the others end a session, send the copy, or take a site on. A content script runs in a page
// the student added, which is to say anywhere.
// A stack is read no further than this: a dozen frames fit in a fraction of it, and a message is
// only one more message that need not be read.
const MAX_REPORTED_STACK = 8000;

const FROM_A_SENSOR = new Set(['CERTIMENS_GDOCS_VOLUME', 'CERTIMENS_SENSOR_STATE']);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // Nothing on the web can post here today — no `externally_connectable`, and a content
    // script is a world of its own that no page reaches into. This is what keeps that true of
    // the day a key is added to the manifest or a sensor starts reading more of the page than
    // it does: who the caller is is checked here, once, and not in each handler.
    if (sender.id !== chrome.runtime.id) return false;
    // **Not `sender.tab`**: an extension page has one too, the options page being a tab by
    // declaration (`open_in_tab`) and the popup being one whenever it is opened by address.
    // Read that way, this worker answered nothing to its own windows. What tells the two apart
    // is where the sender was loaded from: our own origin, or the page the sensor sits in.
    const ourWindow = (sender.url || '').startsWith(chrome.runtime.getURL(''));

    // An uncaught exception in one of our pages or content scripts, with its type and stack so
    // that `countRuntimeError` keeps where it broke — and nothing else of it. From either side —
    // each reports only its own code's (pages.js, content.js).
    if (message.type === 'CERTIMENS_RUNTIME_ERROR') {
        const text = (/** @type {unknown} */ value) => (typeof value === 'string' ? value.slice(0, MAX_REPORTED_STACK) : '');
        countRuntimeError(text(message.name), text(message.stack));
        return false;
    }
    if (NOTIFICATIONS[message.type]) {
        // The sensor's, and the sensor runs in somebody else's page.
        if (ourWindow) return false;
        // A message that names a document names the one its own page shows (`ownDocument`).
        if ('documentId' in message && !ownDocument(sender, message.documentId)) return false;
        NOTIFICATIONS[message.type](message, sender);
        return false;
    }
    const handler = REQUESTS[message.type];
    if (!handler) return false;
    // Dropped without an answer rather than refused with one: the caller is not a window the
    // student is looking at, so there is nobody to tell.
    if (!ourWindow && !FROM_A_SENSOR.has(message.type)) return false;
    Promise.resolve()
        .then(() => handler(message, sender))
        .then(
            (fields) => sendResponse({ ok: true, ...fields }),
            (err) => sendResponse({ ok: false, status: err.status || 0, code: err.code || '', message: err.message }),
        );
    return true; // async response
});

// The language every message this worker words is in: the account's, the browser's until the
// student logs in. Applied on load rather than from init(), because a service worker is woken by
// an alarm or a message far more often than it is installed or started with the browser — and a
// worker that skipped this would word its refusals in French for an English account.
function applyStoredLanguage() {
    return getConfig().then((config) => setLanguage(config.language, chrome.i18n.getUILanguage()), () => {});
}

chrome.storage.onChanged.addListener((changes, area) => {
    // The sensors' own keys, to the sensors: only those of the area they used to read.
    if (area === 'local') tellSensors(changes).catch(logFailure);
    if (changes.config) applyStoredLanguage().then(() => drain());
    if (changes.paused) refreshBadge();
    if (changes.sites) syncSiteScripts().catch(logFailure);
});

chrome.permissions.onRemoved?.addListener(() => dropRevokedSites().catch(logFailure));

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== RETRY_ALARM) return;
    // The same minute tick carries both: the queue to send, and a pairing to finish. A student
    // who confirmed the code and closed the popup is connected within the minute, without the
    // extension having to hold anything open.
    advancePairing().catch(logFailure);
    refreshProposedSites().catch(logFailure);
    drain();
    // Throttled to TELEMETRY_FLUSH_MS inside: most minutes, this is one storage read.
    flushTelemetry().catch(logFailure);
});

// The alarm everything periodic hangs from. Created at install and at browser start — and
// checked every time the worker wakes, because neither is announced when an extension is
// disabled and enabled again, and Firefox keeps its alarms in memory: without this the queue,
// a pairing in flight and the counters all waited for the next restart of the browser.
function ensureAlarm() {
    return chrome.alarms.get(RETRY_ALARM).then((alarm) => {
        if (!alarm) chrome.alarms.create(RETRY_ALARM, { periodInMinutes: 1 });
    });
}
ensureAlarm().catch(logFailure);

function init() {
    chrome.alarms.create(RETRY_ALARM, { periodInMinutes: 1 });
    // Registrations survive a restart, but not an extension update: reconciling on every start
    // is what keeps a site added months ago still measured.
    syncSiteScripts().catch(logFailure);
    drain();
}

chrome.runtime.onInstalled.addListener((details) => {
    init();
    noteInstalled(details);
    if (details.reason === 'install') chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(init);

applyStoredLanguage();
noteStarted().catch(() => {});
