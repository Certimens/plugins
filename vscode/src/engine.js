// Certimens — VS Code extension, sending to the engine (the counterpart of
// browser/background.js and libreoffice/pythonpath/certimens_agent/engine.py).
//
// Each source file of the project is tied to its own engine document (created on the first window
// that carries real activity via POST /api/documents, then remembered). Measurements go to
// POST /api/documents/:id/metrics, authenticating as the student with an API token (Bearer) created
// at login and kept in the editor's secret storage, never in settings.json — a settings file is
// synchronised, committed and read over the shoulder.
//
// A file only reaches the engine once the student has actually written in it: opening a project
// of four hundred files must not create four hundred documents on the engine.
//
// When offline, windows stay in a persisted queue and are resent every minute.
//
// The client also counts what happens to the agent itself — starts, updates, its own exceptions,
// the engine's refusals, calls left unanswered — and sends those counters, and nothing else, at
// most every fifteen minutes (see `count` and `reportTelemetry`).
//
// A window goes out in the one body the engine reads: an envelope naming the session, and the
// windows as the sensor sealed them (see `envelopeOf`). There is no other shape to fall back
// on — a body the engine refuses is a window given up, never a window sent differently.

const DEFAULT_ENGINE_URL = 'https://monespace.certimens.fr';
// What changed, for the student who finds the extension different from yesterday: the
// Marketplace updates it in the background and says nothing. Declared by each agent in its own
// engine client, and compared by `make check`.
const RELEASE_NOTES_URL = 'https://github.com/certimens/plugins/releases';
// How this agent names itself to the engine, beside the User-Agent it already sets. The header
// is the same in the five agents, and so is the shape of its value; the kind is this one's.
const AGENT_HEADER = 'X-Certimens-Agent';
const AGENT_KIND = 'vscode';
const AGENT_VERSION_MAX = 32;
const RETRY_MS = 60 * 1000;
// Added to the pairing interval each time the engine answers "too often" (RFC 8628 slow_down,
// or the rate limiter in front of it): asking at the same pace would only be refused again.
const SLOW_DOWN_MS = 5 * 1000;
// What the engine says of its own pairing is clamped before it paces a loop: an interval of a
// millisecond would turn the poll into a flood, and a validity of a year into a poll for a year.
const PAIRING_INTERVAL_S = [1, 60];
const PAIRING_EXPIRES_S = [30, 1800];
// How long a call may stay unanswered. `fetch` has no limit of its own that a student would
// outlive — a captive portal holds a connection for minutes — and the queue's lock is held
// across the call. An upload carries megabytes and is given longer.
const REQUEST_TIMEOUT_MS = 30 * 1000;
const UPLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_QUEUE = 5000;
// The most windows one request may carry. Only a queue caught up after an outage is sent in
// batches; a window measured while the engine answers leaves alone.
const BATCH_MAX_WINDOWS = 64;
// The keys of `counts`, in the order they are written. A window read back from the editor's
// store may return its keys in any order, so the order is stated here rather than inherited.
const COUNT_KEYS = ['corrections', 'reformulations', 'revisions', 'jumps', 'exits', 'back_keys', 'back_chars', 'rewrites'];
// The words a window may give for why it was sealed.
const WHY = new Set(['idle', 'volume', 'save', 'focus', 'away', 'end']);
// What a session identifier looks like.
const SESSION_ID = /^[A-Za-z0-9_-]{16,64}$/;

// The keys that belong to an account rather than to the installation, cleared when a session
// ends. `config` is not among them: its engine address and language are kept, so the next
// pairing starts where this one did rather than from nothing.
//
// They live in the **workspace's** store, not the global one. The editor keeps an extension's
// global state as one value shared by every open window, and a window that writes replaces what
// the others hold: a queue kept there was emptied by the window that finished draining while
// another was adding to it. A workspace is open in one window at a time, so its store has one
// writer. What the windows do share is the account, hence `accountEpoch` (see `stale`).
const ACCOUNT_KEYS = ['engineIds', 'names', 'syncedNames', 'queue', 'queueSent', 'status'];
// What the agent counts about itself and sends to the engine's Faro receiver (POST /faro/agents
// with the agent's token, or its anonymous door before pairing) — the contract is
// docs/moteur.md, « Ce que l'agent dit de lui-même ».
// A closed vocabulary, in the order of the table there: what is counted is one of these words,
// never a string formed at run time, and never a message — an exception's text, in a writing
// tool, may quote the student. Of an exception of our own, what leaves beside the count is a
// fault: where it broke (`faultOf`). The five agents declare the same three constants and
// `make check` compares them; a word this agent never produces (`sensor.unavailable`: every
// listener is registered by the editor at activation, there is no page to look for) is
// declared all the same.
const TELEMETRY_EVENTS = [
    'installed', 'updated', 'started',
    'error.runtime', 'error.engine', 'error.rejected', 'error.auth', 'error.rate_limited', 'error.not_json',
    'network.failure', 'network.timeout', 'network.dns', 'network.tls', 'network.refused',
    'queue.dropped', 'queue.backlog_10', 'queue.backlog_100', 'queue.stale_1h', 'queue.stale_1d',
    'window.rejected.future', 'window.rejected.overlap', 'window.rejected.too_long',
    'window.rejected.outdated', 'window.rejected.seq_conflict', 'window.rejected.too_large',
    'window.rejected.invalid',
    'clock.ahead_1m', 'clock.ahead_5m', 'clock.behind_5m',
    'sensor.unavailable',
];
// The words that read a state rather than count an event: sampled when a report is due, worth
// 1 at most in it, and replaced — not added to — by the next sample (`sampleTelemetry`).
const TELEMETRY_SAMPLED = TELEMETRY_EVENTS.filter((event) => /^(?:queue\.(?:backlog|stale)_|clock\.)/.test(event));
// Where a backlog and an age start to say something: a queue of ten windows is an engine out of
// reach for a while, a hundred one out of reach for a day of writing; an hour, then a day.
/** @type {[number, string][]} */
const BACKLOG_STEPS = [[100, 'queue.backlog_100'], [10, 'queue.backlog_10']];
/** @type {[number, string][]} */
const STALE_STEPS = [[24 * 60 * 60 * 1000, 'queue.stale_1d'], [60 * 60 * 1000, 'queue.stale_1h']];
// How far this machine's clock may be from the engine's before it is said: a minute ahead is
// a clock drifting, five minutes ahead is every window refused (`metric_period_future`).
const CLOCK_AHEAD_MS = 60 * 1000;
const CLOCK_FAR_MS = 5 * 60 * 1000;
// What a call left unanswered reads as, by the code Node puts on the cause of the failure
// (`fetch failed`): at most one of these words beside `network.failure`, none when the code
// says nothing — or is not one of these.
/** @type {[RegExp, string][]} */
const NETWORK_CODES = [
    [/^(?:UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|ETIMEDOUT)$/, 'network.timeout'],
    [/^(?:ENOTFOUND|EAI_AGAIN)$/, 'network.dns'],
    [/^(?:ECONNREFUSED|ECONNRESET|EPIPE)$/, 'network.refused'],
    [/^(?:CERT_|DEPTH_ZERO_|SELF_SIGNED|UNABLE_TO_|ERR_TLS_|ERR_SSL_)/, 'network.tls'],
];
// A window given up after a refusal, by the code the engine gave it — a closed table: a code
// this agent does not know falls into `invalid`, it never becomes a word of its own.
const REJECTED_WINDOW = {
    metric_period_future: 'window.rejected.future',
    metric_period_overlap: 'window.rejected.overlap',
    metric_period_too_long: 'window.rejected.too_long',
    field_unknown: 'window.rejected.outdated',
    body_shape_unknown: 'window.rejected.outdated',
    metric_type_unknown: 'window.rejected.outdated',
};
// At most one report every fifteen minutes, on the loop that already drains the queue.
const TELEMETRY_FLUSH_MS = 15 * 60 * 1000;
// Where a count stops: past it the engine would clip it anyway.
const TELEMETRY_MAX_COUNT = 10000;
// The engine's Faro receiver for the agents, beside its API on the same address: the door that
// takes the agent's token, and the one for an agent that holds none — the same body, no
// Authorization, kept apart from the paired reports.
const TELEMETRY_PATH = '/faro/agents';
const TELEMETRY_ANONYMOUS_PATH = '/faro/agents/anonymous';
// The distinct faults kept between two reports, and the frames kept of each: the first ten of a
// broken build say where it breaks, and a dozen innermost frames say where in it. The engine
// bounds what its receiver accepts on its side.
const TELEMETRY_MAX_FAULTS = 10;
const TELEMETRY_MAX_FRAMES = 12;
// The pairing poll's "keep waiting" answers. They are RFC 8628 working as designed, answered every
// five seconds while the student confirms the code: counted as refusals, they would bury the real
// ones.
const PAIRING_PENDING = new Set(['device_authorization_pending', 'device_slow_down']);

// A token is announced as expiring this many days ahead. It lives 180 days and nothing renews it:
// the student who is not told finds the measurement stopped on the day it dies. The five agents
// hold the same number.
const TOKEN_EXPIRY_WARN_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
// What a `Retry-After` may make this client wait, whatever the header says: a second at least,
// fifteen minutes at most. The value comes from a server whose address the student may change.
const RETRY_AFTER_MIN_MS = 1000;
const RETRY_AFTER_MAX_MS = 15 * 60 * 1000;

// The longest name the engine takes for a document.
const DOCUMENT_NAME_MAX = 255;

// « Signaler un problème » — the contract is docs/moteur.md, « Signaler un problème ». The link
// opens the engine's own help form, prefilled: everything rides in the fragment, which a browser
// never sends to a server, and the block is lines `key: value` with these keys, in this order,
// fixed and in English. The five agents declare the same two constants and `make check`
// compares them.
const REPORT_FRAGMENT = '#report';
const REPORT_KEYS = ['agent', 'host', 'os', 'language', 'engine', 'signed_in', 'paused', 'status', 'queued', 'counters', 'at'];
// The block's length before encoding: the engine bounds the whole message, the rest is the
// student's.
const REPORT_MAX = 1500;
// One value's length: eleven of them always fit under REPORT_MAX, so the cap on the block never
// has to take a line away.
const REPORT_VALUE_MAX = 120;

/**
 * Where the windows waiting for the engine are kept: the host's to provide (a file under the
 * workspace's storage folder, `queue-file.js`), this client's to mirror in memory, so that
 * `state()` and `pending()` stay synchronous. Each method is called under the client's lock.
 *
 * Stopped between any two of its writes, a store may make a window go again — the engine takes
 * it for the resend it is — and must never skip one.
 * @typedef {object} QueueStore
 * @property {() => Promise<object[]>} load the windows still waiting, oldest first.
 * @property {(item: object) => Promise<void>} append one window at the tail.
 * @property {(count: number) => Promise<void>} advance `count` more windows at the head have left.
 * @property {(items: object[]) => Promise<void>} rewrite what waits is now `items`, and only them.
 * @property {() => Promise<void>} clear nothing waits any more (a sign-out).
 */

/**
 * The queue kept in the workspace's Memento, under `queue` and `queueSent`: what the client
 * falls back on when the host has no folder to give it (no workspace open, a storage that is
 * not a local path) — and what every queue was before the file.
 *
 * A Memento serialises its whole content on every write, so nothing here is cheaper than
 * rewriting the array; the array is therefore compacted wherever it is rewritten anyway (an
 * append), and `queueSent` is what a send writes. The cursor always goes to zero first: stopped
 * between the two writes, the old array is read from its start and windows go twice, never
 * the new array from the old cursor.
 * @param {{get: Function, set: Function}} local
 * @returns {QueueStore}
 */
function mementoQueue(local) {
    return {
        load: async () => local.get('queue', []).slice(local.get('queueSent', 0)),
        append: async (item) => {
            const sent = local.get('queueSent', 0);
            const waiting = local.get('queue', []).slice(sent);
            waiting.push(item);
            if (sent !== 0) await local.set('queueSent', 0);
            await local.set('queue', waiting);
        },
        advance: (count) => local.set('queueSent', local.get('queueSent', 0) + count),
        rewrite: async (items) => {
            await local.set('queueSent', 0);
            await local.set('queue', items);
        },
        clear: async () => {
            for (const key of ['queueSent', 'queue']) {
                if (local.get(key) !== undefined) await local.set(key, undefined);
            }
        },
    };
}

// A name the account does not hold yet, made from one it does. The engine keeps one living
// document per name and per account, and a document created from a sealed window is created
// with nobody watching: the name is then the agent's to choose, so the agent chooses one that
// is free — the name, and the second it was created at.
function freeName(name, now = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = ` (${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} `
        + `${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())})`;
    return name.slice(0, DOCUMENT_NAME_MAX - stamp.length) + stamp;
}

// The engine caps a request body at 25 MiB; in base64 the source grows by a third.
const MAX_UPLOAD_BASE64 = 24 * 1024 * 1024;
const { t, dateLocale, setLanguage, currentLanguage } = require('./i18n.js');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

// --- WHERE OUR CODE BROKE ---
// A fault, as the telemetry report carries it (docs/moteur.md, « Ce que l'agent dit de
// lui-même »): the exception's type and the frames of its stack that are this extension's own
// files, innermost first, as `function@file.js:line:column`. **Never the message**: an exception
// text in a writing tool can quote what the student wrote. The extension is not minified, so a
// file, a line and a function name are a position in the published source of this build.
//
// A frame of ours keeps its bare file name and never its directory: the extension is installed
// under the student's home, whose path names their account. A frame anywhere else — the editor's,
// another extension's, Node's — is skipped. Only Node's `    at` lines are read: the lines before
// them are the message, which may run over several lines and say anything.
const OWN_DIR = __dirname + path.sep;
const FAULT_TYPE = /^[A-Za-z][A-Za-z0-9]{0,47}$/;
const FAULT_FILE = /^[A-Za-z0-9_-]{1,64}\.(?:js|mjs|cjs)$/;
const FAULT_FUNCTION = /^[A-Za-z_$<][A-Za-z0-9_$.<>]{0,79}$/;
const V8_FRAME = /^\s+at (?:async )?(?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/;

/**
 * @param {unknown} type the exception's `name`
 * @param {unknown} stack the exception's `stack`
 * @param {string} [own] the directory our files live in, with its trailing separator
 * @returns {{ type: string, frames: string[] }}
 */
function faultOf(type, stack, own = OWN_DIR) {
    const frames = [];
    for (const line of (typeof stack === 'string' ? stack : '').split('\n')) {
        if (frames.length >= TELEMETRY_MAX_FRAMES) break;
        const match = V8_FRAME.exec(line);
        if (!match) continue;
        let where = match[2];
        if (where.startsWith('file://')) {
            try {
                where = fileURLToPath(where);
            } catch (_) {
                continue;
            }
        }
        if (!where.startsWith(own)) continue;
        const file = where.slice(own.length);
        if (!FAULT_FILE.test(file)) continue;
        const name = (match[1] || '').replace(/^(?:new |async )/, '');
        frames.push(`${FAULT_FUNCTION.test(name) ? name + '@' : ''}${file}:${match[3]}:${match[4]}`);
    }
    return { type: typeof type === 'string' && FAULT_TYPE.test(type) ? type : 'Other', frames };
}

// A stored frame, `function@file.js:line:column` (the function absent when it had no name of the
// right shape), read back into the fields of a Faro frame. A string of any other shape — written
// by a build that stored something else — is left out rather than sent half-read.
const STORED_FRAME = /^(?:([^@]+)@)?([^@:]+):(\d+)(?::(\d+))?$/;

/**
 * @param {string} frame
 * @returns {{ function?: string, filename: string, lineno: number, colno?: number } | null}
 */
function faroFrame(frame) {
    const match = typeof frame === 'string' ? STORED_FRAME.exec(frame) : null;
    if (!match) return null;
    /** @type {{ function?: string, filename: string, lineno: number, colno?: number }} */
    const out = match[1]
        ? { function: match[1], filename: match[2], lineno: Number(match[3]) }
        : { filename: match[2], lineno: Number(match[3]) };
    if (match[4]) out.colno = Number(match[4]);
    return out;
}

// What runs the agent, as the report's context names it: a software name and version and a
// system family, never a full user-agent string, a path or a machine name. Each value is reduced
// to the receiver's charset and length here rather than trusted, and left out when nothing is left.
const CONTEXT_CHARS = /[^A-Za-z0-9 ._()+-]/g;
const CONTEXT_MAX = 64;

/** @param {unknown} value */
function contextValue(value) {
    return typeof value === 'string' ? value.replace(CONTEXT_CHARS, '').slice(0, CONTEXT_MAX).trim() : '';
}

/** @param {{ type: string, frames: string[] }} fault */
function faultKey(fault) {
    return [fault.type, ...fault.frames].join('\n');
}

/**
 * What a `Retry-After` header asks for, in milliseconds from `now`: a whole number of seconds or
 * an HTTP date, clamped to [RETRY_AFTER_MIN_MS, RETRY_AFTER_MAX_MS]. Anything else — no header,
 * a fraction, a sentence — is null, and the caller keeps its own delay.
 * @param {unknown} value the header as received
 * @param {number} [now] the wall clock, in milliseconds
 * @returns {number | null}
 */
function retryAfterMs(value, now = Date.now()) {
    if (typeof value !== 'string') return null;
    const text = value.trim();
    let ms;
    if (/^\d{1,12}$/.test(text)) {
        ms = Number(text) * 1000;
    } else if (/^[A-Za-z]{3,9},? /.test(text)) {
        // A date starts with the name of a day: `Date.parse` alone would read "1.5" as one.
        ms = Date.parse(text) - now;
    } else {
        return null;
    }
    if (!Number.isFinite(ms)) return null;
    return Math.min(Math.max(ms, RETRY_AFTER_MIN_MS), RETRY_AFTER_MAX_MS);
}

// An RFC 3339 instant the engine sent, in milliseconds — null for anything that is not one.
function instantOf(value) {
    const at = typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isNaN(at) ? null : at;
}

// When the token `tokenId` expires, from the engine's list of this account's tokens: an ISO
// string, or '' when the list does not say — a token that never expires, a list of another shape.
function expiryOf(tokens, tokenId) {
    if (!Array.isArray(tokens) || !tokenId) return '';
    const own = tokens.find((token) => token && token.id === tokenId);
    const at = own ? instantOf(own.expires_at) : null;
    return at === null ? '' : new Date(at).toISOString();
}

// Whole days between two instants **as dates on this machine's calendar**: an expiry is a date
// the student reads, not a duration — a token that dies tomorrow morning dies "tomorrow" at
// eleven at night.
function calendarDays(from, to) {
    const day = (ms) => {
        const date = new Date(ms);
        return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    };
    return Math.round((day(to) - day(from)) / DAY_MS);
}

// What the engine's reading of a document says of what it received (`GET /api/documents/:id`):
// the end of the latest measurement it holds, and whether the document is archived. Every field
// is optional and none is trusted: a date that does not parse is a date that is not there.
function receivedFacts(file) {
    let lastReceived = null;
    const metrics = file && Array.isArray(file.recent_metrics) ? file.recent_metrics : [];
    for (const metric of metrics) {
        const end = metric ? instantOf(metric.end) : null;
        if (end !== null && (lastReceived === null || end > lastReceived)) lastReceived = end;
    }
    return { lastReceived, archived: !!file && instantOf(file.archived_at) !== null };
}

class HttpError extends Error {
    constructor(status, message, code) {
        super(message);
        this.status = status;
        // What a `Retry-After` header asked for, in milliseconds, when the answer carried a
        // readable one (`retryAfterMs`).
        /** @type {number | null} */
        this.retryAfter = null;
        // The engine names the rule that refused the request ({"code", "error"}).
        this.code = code || '';
        // Set when what failed is the creation of a document, not what was to be sent to it.
        this.creation = false;
        // Set when the answer came from the engine's address and was not the engine's JSON: a
        // captive portal, a proxy answering in its place (`error.not_json`).
        this.notJson = false;
    }
}

/**
 * What a call left unanswered says of why, as one word of the vocabulary — or null when the
 * failure does not say. The limit this client puts on a call is a `TimeoutError`; the rest is
 * read from the code Node puts on the cause of `fetch failed` (or on the first of an
 * `AggregateError`'s, when both addresses of a host were tried).
 * @param {unknown} err
 * @returns {string | null}
 */
function networkWord(err) {
    const failure = /** @type {any} */ (err);
    if (failure && (failure.name === 'TimeoutError' || failure.name === 'AbortError')) return 'network.timeout';
    const cause = failure && failure.cause;
    const code = cause && (cause.code || (Array.isArray(cause.errors) && cause.errors[0] && cause.errors[0].code));
    if (typeof code !== 'string') return null;
    const known = NETWORK_CODES.find(([pattern]) => pattern.test(code));
    return known ? known[1] : null;
}

/**
 * The word a window given up after this refusal is counted under.
 * @param {HttpError} err
 */
function rejectedWord(err) {
    if (err.status === 409) return 'window.rejected.seq_conflict';
    if (err.status === 413) return 'window.rejected.too_large';
    return Object.hasOwn(REJECTED_WINDOW, err.code) ? REJECTED_WINDOW[err.code] : 'window.rejected.invalid';
}

// What a failure reads as for the student. A pairing refused — an expired code, a code somebody
// said they had not asked for — is already worded, and says what to do next; read as a 401 it
// would become "wrong credentials", and send them looking for a password nobody asked for.
function errorMessage(err) {
    const refusal = err instanceof HttpError && err.code.startsWith('device_');
    if (err instanceof HttpError && err.status === 401 && !refusal) return t('error.credentials');
    return (err && err.message) || String(err);
}

/**
 * @param {unknown} value
 * @param {number[]} bounds the lowest and the highest value allowed
 * @param {number} fallback what a value that is not a number reads as
 */
const clamp = (value, bounds, fallback) => Math.min(Math.max(Number(value) || fallback, bounds[0]), bounds[1]);

const wholeNumber = (value) => Number.isInteger(value) && value >= 0;

// The refusals that give a window up: not a window of the protocol, a rank the engine already
// holds otherwise, a body past what it reads.
const FINAL_REFUSALS = new Set([400, 409, 413]);

// Whether a queue entry is a window this client can send: it names its session and carries the
// window the sensor sealed, with every block the body requires. Anything else — an entry left
// by a build that queued another shape — is dropped from the queue rather than sent: the
// engine would refuse it, and there is no other body to rebuild it into.
function sendable(item) {
    const window = item && item.window;
    return !!window && typeof item.documentId === 'string'
        && typeof item.session === 'string' && SESSION_ID.test(item.session)
        && wholeNumber(window.seq) && wholeNumber(window.at) && wholeNumber(window.mono)
        && wholeNumber(window.ms) && wholeNumber(window.active) && WHY.has(window.why)
        && Array.isArray(window.runs) && window.runs.length > 0 && window.runs.every(Array.isArray)
        && !!window.counts && typeof window.counts === 'object'
        && !!window.sum && [window.sum.keys, window.sum.chars, window.sum.pastes].every(wholeNumber);
}

function trimUrl(url) {
    return String(url || '').replace(/\/+$/, '');
}

// --- WHERE THE TOKEN MAY TRAVEL ---
//
// The student can point the extension at another engine, and that address decides where an API
// token **that lives for 180 days** is sent. Over `http:` it crosses the network in the clear, and a
// token read once is a token kept. Refusing `http:` outright would break the deployment it
// exists for — an establishment serving its engine on its own intranet — so the rule is about
// the host: plain `http:` is accepted exactly where the request cannot leave the building. A
// single label (`moteur`), but not an all-digit one; localhost and `127.0.0.0/8` or `::1`;
// `*.local`; the private ranges and IPv6 unique local. Everything else must be `https:`.
//
// **The five agents hold this pattern character for character** — `browser/src/constants.js`
// carries the long version of this comment, and `make check` compares the five.
const LOCAL_ENGINE_HOST = /^(?:(?!\d+$)[^.:]+|(?:.+\.)?local|(?:.+\.)?localhost|127\.\d+\.\d+\.\d+|::1|10\.\d+\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+|f[cd][0-9a-f]{2}:.*)$/i;

function engineUrlAllowed(rawUrl) {
    let url;
    try {
        url = new URL(String(rawUrl).trim());
    } catch (_) {
        return false;
    }
    if (url.protocol === 'https:') return true;
    if (url.protocol !== 'http:') return false;
    // `new URL('http://[::1]/')` keeps the brackets in `hostname`; Python's urlparse does not,
    // and the pattern is shared with it.
    return LOCAL_ENGINE_HOST.test(url.hostname.replace(/^\[|\]$/g, ''));
}

// The engine's address, checked on the way out. Every call this client makes goes through here:
// the address comes from the student, through a panel that is a webview and decides nothing,
// and it may have been stored before this rule existed.
function engineBase(engineUrl) {
    // The code is what lets `errorText` hand this sentence straight to the student rather
    // than folding it into "engine unreachable", which is how a status 0 reads by default.
    if (!engineUrlAllowed(engineUrl)) throw new HttpError(0, t('error.engineUrlInsecure'), 'engine_url_refused');
    return trimUrl(engineUrl);
}

// The address the engine says to open, kept only if it is one a browser should follow.
//
// It is a string from a server whose address the student is free to change, and this agent does
// not merely put it in an `href`: it hands it to `vscode.env.openExternal`, which gives an
// unknown scheme to whatever the operating system has registered for it. A refusal falls back to
// the engine's own device page — the pairing is still valid, only the shortcut is lost.
function verificationUri(value, engineUrl) {
    try {
        const url = new URL(value);
        if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
    } catch (_) { /* not an absolute URL at all */ }
    return engineUrl + '/device';
}

// The report block (docs/moteur.md, « Le bloc »): one line per key of REPORT_KEYS, in that
// order, none ever left out — a value missing reads `unknown`, so two reports read line by line.
// A value is one line: a line break or any other control character inside it becomes a space.
// The block stops at REPORT_MAX, and only ever between two lines.
function reportBlock(values) {
    const lines = REPORT_KEYS.map((key) => {
        const raw = values[key];
        const value = raw === undefined || raw === null ? '' : String(raw);
        const flat = value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, REPORT_VALUE_MAX);
        return `${key}: ${flat || 'unknown'}`;
    });
    let block = '';
    for (const line of lines) {
        const next = block ? `${block}\n${line}` : line;
        if (next.length > REPORT_MAX) break;
        block = next;
    }
    return block;
}

// The origin of an address, '' when it is not one.
function originOf(url) {
    try {
        const origin = new URL(String(url).trim()).origin;
        return origin === 'null' ? '' : origin;
    } catch (_) {
        return '';
    }
}

// Refusals the agent words itself instead of passing on the engine's sentence. The engine names
// the rule it applied and answers in English — the only language its fallback messages have —
// so a code it can act on is reworded here, once, for every call that may meet it.
const REWORDED = {
    deadline_passed: 'error.deadlinePassed',
    // A timed exam whose time has run out: the copy is frozen, like one past its deadline.
    exam_time_over: 'error.examTimeOver',
    // A name the student chose, and already gave to another of their documents: said, never
    // worked around — renaming behind somebody is how two documents end up with names nobody
    // chose. A document created with nobody watching takes a free name instead (`freeName`).
    document_name_taken: 'error.nameTaken',
    // The two ends of a pairing that will not complete. Passed on as they come, the student
    // would read the engine's English sentence at the one moment they are waiting on a screen.
    device_code_expired: 'pair.expired',
    device_denied: 'pair.denied',
};

// Whether an assignment's deadline has gone by. The deadline is the door: the engine refuses a
// hand-in past it, and refuses to touch a copy already handed in — until a teacher pushes it,
// which reopens everything at once. Read locally rather than asked for, since the agent already
// holds the date.
function deadlinePassed(deadline) {
    return !!deadline && new Date(deadline) < new Date();
}

// The deadline as the student reads it, in the language the interface is in.
function formatDeadline(iso) {
    return new Date(iso).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' });
}

// Whether a new copy can still be handed in on an assignment of `GET /api/assignments`. Two
// doors: the deadline, read locally, and `mine_can_hand_in`, which only the engine can answer —
// the student is never sent who the work was handed to, so an archived class or a name taken
// off the work shows nowhere else. Compared with `false` on purpose: an answer without the field
// closes nothing. The same rule as the other agents' pickers (browser/src/ui.js).
function assignmentOpen(assignment) {
    return !deadlinePassed(assignment.deadline) && assignment.mine_can_hand_in !== false;
}

// One line of the picker. A passed deadline is said first — it is the door the teacher can
// reopen —, then a door the deadline does not explain, then a timed exam, which is sat in the
// Certimens editor: allowed here, but said. An assignment without a deadline has no date to
// show — `new Date(null)` is the epoch —, and is never overdue.
function assignmentLabel(assignment) {
    const { title, deadline, exam_minutes: minutes } = assignment;
    const date = deadline ? formatDeadline(deadline) : '';
    if (deadlinePassed(deadline)) return t('assignment.overdue', { title, date });
    if (assignment.mine_can_hand_in === false) return t('assignment.closed', { title });
    if (typeof minutes === 'number') {
        return deadline ? t('assignment.exam', { title, minutes, date }) : t('assignment.examNoDate', { title, minutes });
    }
    return deadline ? t('assignment.due', { title, date }) : String(title);
}

// The assignments in the order the picker lists them: by deadline, those without one last.
// A copy — the engine's answer is not reordered under whoever else reads it.
function byDeadline(assignments) {
    const due = (a) => (a.deadline ? new Date(a.deadline).getTime() : Infinity);
    return [...assignments].sort((a, b) => {
        const [x, y] = [due(a), due(b)];
        return x === y ? 0 : x < y ? -1 : 1;
    });
}

// An instant of the wall clock as the student reads it: the time alone when it is today, the
// date and the time otherwise.
function formatInstant(ms, now = Date.now()) {
    const time = { hour: '2-digit', minute: '2-digit' };
    const at = new Date(ms);
    if (calendarDays(now, ms) === 0) return at.toLocaleTimeString(dateLocale(), /** @type {Intl.DateTimeFormatOptions} */ (time));
    return at.toLocaleString(dateLocale(), /** @type {Intl.DateTimeFormatOptions} */ ({ day: 'numeric', month: 'short', ...time }));
}

// The date and the time, always: what the engine received may be days old.
function formatDateTime(ms) {
    return new Date(ms).toLocaleString(dateLocale(), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * The engine client and its queue.
 *
 * It knows nothing of VS Code: the host hands it a `store` (a key/value map it persists), a
 * `queue` (where the windows waiting are kept), a `secrets` (where the API token is kept) and the
 * timers, which is what lets the queue be exercised without an editor.
 */
class Engine {
    /**
     * @param {object} host what the editor provides; the last three are the tests' seams.
     * @param {{get: Function, set: Function}} host.store persisted key/value map, shared by every window.
     * @param {{get: Function, set: Function}} [host.local] the same, for this workspace alone: where
     *   the files' engine documents are kept. The shared one when none is given.
     * @param {QueueStore} [host.queue] where the windows waiting are kept, for this workspace
     *   alone. In `local`, under `queue` and `queueSent`, when none is given (`mementoQueue`).
     * @param {{get: Function, set: Function, delete: Function}} host.secrets where the API token lives.
     * @param {string} host.userAgent how this agent announces itself (see docs/moteur.md).
     * @param {string} [host.version] the extension's own build, declared to the engine.
     * @param {string} host.hostLanguage the editor's display language, until the account's is known.
     * @param {typeof globalThis.fetch} [host.fetch] Node's own, unless a test hands over another.
     * @param {Function} [host.schedule] setInterval, unless a test drives the clock.
     * @param {Function} [host.cancel] clearInterval, likewise.
     * @param {() => number} [host.now] Date.now, unless a test moves the clock.
     * @param {{ host?: string, hostVersion?: string, os?: string }} [host.runtime] what runs the
     *     agent, for the telemetry report's context: the editor's name and version and the system
     *     family. Only the editor knows them; this client stays free of `vscode`.
     * @param {() => boolean} [host.telemetryEnabled] whether the editor lets extensions count
     *     and send telemetry (`vscode.env.isTelemetryEnabled`), asked at each count and each
     *     report. Always yes when not given.
     */
    constructor({ store, local, queue, secrets, userAgent, version, hostLanguage, fetch: fetchImpl, schedule, cancel, now, runtime, telemetryEnabled }) {
        this.store = store;
        this.local = local || store;
        this.queue = queue || mementoQueue(this.local);
        // Whether the queue lives outside `local`: a queue an earlier build left there is then
        // moved over once (`loadQueue`).
        this.queueOwn = !!queue;
        // The queue's mirror, read once from `this.queue` (`loadQueue`) and kept in step with
        // every write to it: the windows as stored, and how many at the head have left. Null
        // until read.
        /** @type {object[] | null} */
        this.queued = null;
        this.queuedHead = 0;
        // The editor's display language, used until the account's own is known.
        this.hostLanguage = hostLanguage;
        this.secrets = secrets;
        this.userAgent = userAgent;
        this.version = version || '';
        this.runtime = runtime || {};
        this.fetch = fetchImpl || globalThis.fetch;
        this.schedule = schedule || setInterval;
        this.cancel = cancel || clearInterval;
        this.now = now || Date.now;
        this.telemetryEnabled = telemetryEnabled || (() => true);
        // Set while a telemetry report is on its way, so two loops never send the same counts.
        this.reporting = false;
        // This machine's clock minus the engine's, by the `Date` of the last answer since the
        // last report was due (`noteClock`), or null. Memory only: a sample, not a record.
        /** @type {number | null} */
        this.clockOffset = null;
        // Whether the token's expiry was asked for since the editor started (`readTokenExpiry`).
        this.expiryAsked = false;
        // What the engine's own reading of a document said it had received, by file: kept in
        // memory from the reads this client already makes (`fileInfo`), never asked for itself.
        /** @type {Map<string, { lastReceived: number | null, archived: boolean }>} */
        this.received = new Map();
        this.listeners = [];
        this.retryTimer = null;
        // Every read/write of the queue goes through this lock: a send and a new measurement
        // never step on each other, nor create two documents for the same file.
        this.lock = Promise.resolve();
    }

    // --- 1. STORAGE ---
    state() {
        // The queue is the in-memory mirror, read from its cursor: the windows already pushed stay
        // at the head until something compacts it, and everything outside this method only ever
        // sees what is still waiting. Draining used to rewrite the array after each window — a
        // day caught up offline wrote megabytes thousands of times — and what it writes now is a
        // cursor (`QueueStore.advance`).
        return {
            engineIds: this.account('engineIds', {}),
            // Path of each file in the project: the last one seen, and the one last sent to the
            // engine. A file renamed or moved in the project is renamed on the engine too.
            names: this.account('names', {}),
            syncedNames: this.account('syncedNames', {}),
            queue: this.stale() ? [] : this.waiting(),
            status: this.status(),
        };
    }

    /**
     * Whether this workspace's account state was left by another session than the current one.
     *
     * Signing out, or pairing as somebody else, happens in one window and must end what every
     * workspace holds: a queue left in another one would be sent under the next account's
     * bearer. The window that signs out can only clear its own workspace, so it raises a number
     * every window reads (`accountEpoch`, in the shared store), and each workspace remembers the
     * one its state was written under. A workspace found behind is read as empty, and emptied
     * the next time the lock is taken (`reconcile`).
     */
    stale() {
        return this.local.get('epoch', 0) !== this.store.get('accountEpoch', 0);
    }

    /** One of ACCOUNT_KEYS, as the current session left it. */
    account(key, fallback) {
        return this.stale() ? fallback : this.local.get(key, fallback);
    }

    // Under the lock, before anything is written beside what a past session left.
    async reconcile() {
        await this.loadQueue();
        if (!this.stale()) return;
        for (const key of ACCOUNT_KEYS) await this.local.set(key, undefined);
        await this.clearQueue();
        await this.local.set('epoch', this.store.get('accountEpoch', 0));
    }

    // --- The queue's mirror. Every write goes to the store first, then to the mirror: a write
    // that fails leaves the mirror saying what the store says.

    /**
     * The windows still waiting, a copy.
     * @returns {any[]}
     */
    waiting() {
        return this.queued ? this.queued.slice(this.queuedHead) : [];
    }

    /**
     * Reads the queue once, under the lock. A queue an earlier build kept in the workspace's
     * Memento is moved into the host's store first — the file is written before the Memento is
     * emptied, so a stop in between sends those windows twice rather than never. A store that
     * cannot be read (a storage folder refused) gives way to the Memento: the windows are kept
     * the slow way rather than not at all.
     */
    async loadQueue() {
        if (this.queued) return;
        let items;
        try {
            items = await this.queue.load();
        } catch (err) {
            console.warn('Certimens: the queue file cannot be read — kept in the workspace state', (err && err.message) || err);
            this.queue = mementoQueue(this.local);
            this.queueOwn = false;
            items = await this.queue.load();
        }
        if (this.queueOwn && this.local.get('queue') !== undefined) {
            // A stale workspace's leftovers are not moved: `reconcile` is about to clear them.
            const legacy = this.stale() ? [] : this.local.get('queue', []).slice(this.local.get('queueSent', 0));
            if (legacy.length > 0) {
                items = [...legacy, ...items].slice(-MAX_QUEUE);
                await this.queue.rewrite(items);
            }
            await this.local.set('queueSent', undefined);
            await this.local.set('queue', undefined);
        }
        this.queued = items;
        this.queuedHead = 0;
        if (items.length > 0) this.notify();
    }

    async appendQueue(item) {
        await this.queue.append(item);
        this.queued.push(item);
    }

    async advanceQueue(count) {
        await this.queue.advance(count);
        this.queuedHead += count;
    }

    async rewriteQueue(items) {
        await this.queue.rewrite(items);
        this.queued = items;
        this.queuedHead = 0;
    }

    async clearQueue() {
        await this.queue.clear();
        this.queued = [];
        this.queuedHead = 0;
    }

    status() {
        return this.account('status') || { state: 'idle' };
    }

    // How many windows are waiting, without copying them: the status bar asks at every change.
    pending() {
        return this.stale() || !this.queued ? 0 : this.queued.length - this.queuedHead;
    }

    config() {
        // language: the account's own, sent by the engine at login, so the panel and every
        // message open in the language the student chose in their Certimens space.
        return { engineUrl: DEFAULT_ENGINE_URL, email: '', displayName: '', tokenId: '', language: '', ...this.store.get('config', {}) };
    }

    token() {
        return this.secrets.get('token');
    }

    // Whether the account is exempt from measurement (`measurement_exempt` of `/api/auth/me`):
    // the engine answers 201 to what such an account pushes and discards it, so nothing is
    // queued for it (`enqueue`). Read synchronously, like `signedIn`.
    exempt() {
        return this.store.get('config', {}).exempt === true;
    }

    /**
     * What an answer of `/api/auth/me` says of the exemption, kept when it says something new.
     * Called wherever this client already reads `/me`: nothing asks for it on a timer, so an
     * exemption lifted is seen at the next hand-in or the next pairing.
     */
    async noteAccount(me) {
        const exempt = !!me && me.measurement_exempt === true;
        const config = this.store.get('config', {});
        if ((config.exempt === true) === exempt) return;
        await this.store.set('config', { ...config, exempt });
        this.notify();
    }

    /**
     * In how many days the token expires, when that is within TOKEN_EXPIRY_WARN_DAYS — null
     * otherwise, and for a token that does not expire or whose expiry is not known. A token
     * already dead is not announced as dying: the engine's refusal says it.
     * @returns {number | null}
     */
    tokenExpiryDays() {
        const at = instantOf(this.store.get('config', {}).tokenExpiresAt || undefined);
        const now = this.now();
        if (at === null || at <= now) return null;
        const days = calendarDays(now, at);
        return days <= TOKEN_EXPIRY_WARN_DAYS ? days : null;
    }

    /**
     * An installation paired before the expiry was kept has a `tokenId` and no `tokenExpiresAt`:
     * the list of tokens is read once for it. Once per start of the editor at most, and never
     * again once an answer is stored — `''` is an answer, "this token does not expire".
     */
    async readTokenExpiry() {
        const asked = this.store.get('config', {});
        if (this.expiryAsked || !asked.tokenId || asked.tokenExpiresAt !== undefined) return;
        if (!this.store.get('signedIn', false)) return;
        this.expiryAsked = true;
        let tokens;
        try {
            tokens = await this.api('GET', '/api/auth/tokens');
        } catch (_) {
            return; // asked again the next time the editor starts
        }
        const config = this.store.get('config', {});
        // Paired again while the engine was answering: that pairing read its own.
        if (config.tokenId !== asked.tokenId || config.tokenExpiresAt !== undefined) return;
        await this.store.set('config', { ...config, tokenExpiresAt: expiryOf(tokens, config.tokenId) });
        this.notify();
    }

    /**
     * When the oldest window still waiting began (its `at`, wall clock) — null when nothing
     * waits. Read from the mirror, never from the file: a pass over numbers already in memory.
     * @returns {number | null}
     */
    oldestWaiting() {
        if (this.pending() === 0) return null;
        let oldest = null;
        for (let i = this.queuedHead; i < this.queued.length; i++) {
            const item = /** @type {any} */ (this.queued[i]);
            const at = item && item.window ? item.window.at : undefined;
            if (wholeNumber(at) && (oldest === null || at < oldest)) oldest = at;
        }
        return oldest;
    }

    /**
     * Until when the engine asked not to be called again (`Retry-After` on a 429 or a 503), in
     * wall-clock milliseconds — null when nothing was asked or the instant has passed. A stored
     * instant further away than the clamp allows is a clock that moved, and is not obeyed.
     * @returns {number | null}
     */
    retryAt() {
        const at = this.status().retryAt;
        const now = this.now();
        return wholeNumber(at) && at > now && at - now <= RETRY_AFTER_MAX_MS ? at : null;
    }

    /** What the last read of this file's engine document said it had received, or null. */
    receivedBy(documentId) {
        return this.received.get(documentId) || null;
    }

    async configured() {
        return !!(await this.token());
    }

    // Written only when it says something new: the loop comes through here every minute, in
    // every window, and a write is a whole store serialised and every listener redrawn.
    async setStatus(status) {
        const current = this.status();
        if (current.state === status.state && current.message === status.message
            && !!current.reached === !!status.reached && current.retryAt === status.retryAt) return;
        await this.local.set('status', status);
        this.notify();
    }

    onChange(listener) {
        this.listeners.push(listener);
        return () => {
            this.listeners = this.listeners.filter((l) => l !== listener);
        };
    }

    notify() {
        for (const listener of [...this.listeners]) listener();
    }

    withLock(fn) {
        const run = this.lock.then(fn, fn);
        this.lock = run.catch(() => {});
        return run;
    }

    // --- 2. ENGINE API ---
    /**
     * The JSON body of an engine response, or an HttpError carrying its message.
     *
     * `expect` says whether the caller reads what comes back. The metrics 201 is the text
     * "Created" (Fiber's SendStatus) and a revocation answers nothing, so a body that is not
     * JSON is only a failure where a body is read — **except HTML**, which the engine never
     * answers: a 200 page is a captive portal or a proxy answering in its place, and taken for
     * the engine's 201 it made the queue give up a window the engine never saw. Either is an
     * HttpError marked `notJson`, of status 0 when it came as a success: the engine was not
     * reached.
     * @param {Response} res
     * @param {boolean} expect
     * @returns {Promise<any>}
     */
    async read(res, expect) {
        const type = (res.headers.get('Content-Type') || '').toLowerCase();
        const json = type.includes('json');
        if (!res.ok) {
            let message = res.statusText;
            let code = '';
            let body = null;
            // A refusal without a type is still read: the engine's own always is JSON.
            if (json || !type) body = await this.parse(res);
            else void (res.body && res.body.cancel().catch(() => {}));
            if (body && typeof body === 'object') {
                message = typeof body.error === 'string' && body.error ? body.error : message;
                code = typeof body.code === 'string' ? body.code : '';
            }
            const refusal = new HttpError(res.status, Object.hasOwn(REWORDED, code) ? t(REWORDED[code]) : message, code);
            // A typed body that is not the engine's JSON is somebody else answering. A 429 is
            // the exception: the limiter in front of the engine answers it in plain text, and
            // what it says — slow down — is what is counted (`error.rate_limited`).
            refusal.notJson = !!type && res.status !== 429 && !(body && typeof body === 'object');
            // Read on every refusal, obeyed on two (`failureStatus`, `pollPairing`).
            refusal.retryAfter = retryAfterMs(res.headers.get('Retry-After'), this.now());
            throw refusal;
        }
        if (json) {
            const body = await this.parse(res);
            if (body !== undefined) return body;
        } else if (!type.includes('html') && !expect) {
            void (res.body && res.body.cancel().catch(() => {}));
            return null;
        }
        const foreign = new HttpError(0, t('error.networkError'), 'not_json');
        foreign.notJson = true;
        throw foreign;
    }

    /**
     * A body read as JSON: the value, or undefined when it is not JSON. A body cut short (the
     * call's time ran out while it arrived, the connection dropped) is not a body of another
     * shape: it is thrown, and `request` counts it as the call left unanswered it is.
     * @param {Response} res
     */
    async parse(res) {
        try {
            return await res.json();
        } catch (err) {
            if (err instanceof SyntaxError) return undefined;
            // A double that has no body to give (the tests'), like an empty one, is no JSON.
            if (err && err.name !== 'TimeoutError' && err.name !== 'AbortError' && !(err.cause && err.cause.code)) return undefined;
            throw err;
        }
    }

    /**
     * The declaration this agent sends: its kind, and its build when the host named one.
     *
     * Every call carries `X-Certimens-Agent: <kind>/<version>`. The engine stores it beside each
     * measurement — so whoever reads the copy is told it was written in the editor and with which
     * build of this extension — and flags a push that names nothing, because every agent speaks up.
     *
     * It proves nothing, and is not meant to: this extension ships as readable source, so the
     * header can be copied out of it. What it buys is **precision** the transport signature
     * cannot give, and what keeps it honest is that the engine checks the two against each other.
     *
     * The four other agents make the same declaration, with the same header and the same shape;
     * `make check` compares the five.
     */
    agentDeclaration() {
        const label = this.versionLabel();
        return label ? `${AGENT_KIND}/${label}` : AGENT_KIND;
    }

    // The charset the engine accepts for a build label, applied here rather than trusted: a
    // version outside it makes the whole declaration unreadable.
    versionLabel() {
        return this.version.replace(/[^A-Za-z0-9._+-]/g, '').slice(0, AGENT_VERSION_MAX);
    }

    // The User-Agent is set explicitly, and it is what the engine recognizes this agent by
    // (its client family): Node sends none of the headers a browser adds on its own, so without
    // it every push would be filed as coming from a client the platform does not know.
    headers(token) {
        const headers = {
            'Content-Type': 'application/json',
            'User-Agent': this.userAgent,
            [AGENT_HEADER]: this.agentDeclaration(),
        };
        if (token) headers['Authorization'] = `Bearer ${token}`;
        return headers;
    }

    /**
     * Every call of the agent's work goes through here — pairing, documents, measurements,
     * assignments — so this is where its failures are counted, once. The telemetry report does
     * not come through here (`reportTelemetry`): an engine out of reach would otherwise grow the
     * very count that says it is out of reach.
     * @param {string} method
     * @param {string} url
     * @param {unknown} body
     * @param {string} [token]
     * @param {object} [options]
     * @param {boolean} [options.pending] the pairing poll, whose "keep waiting" answers — a 429
     *     among them — are not refusals.
     * @param {number} [options.timeout] how long the call may stay unanswered.
     * @param {boolean} [options.expect] whether the caller reads the body (`read`).
     * @returns {Promise<any>}
     */
    async request(method, url, body, token, { pending = false, timeout = REQUEST_TIMEOUT_MS, expect = true } = {}) {
        let res;
        try {
            res = await this.fetch(url, {
                method,
                headers: this.headers(token),
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: AbortSignal.timeout(timeout),
            });
            // Whatever it says, an answer dates the engine's clock (`noteClock`).
            this.noteClock(res);
            return await this.read(res, expect);
        } catch (err) {
            if (!(err instanceof HttpError)) {
                // No answer, or one cut short. What Node says of it (`fetch failed`, a
                // `TimeoutError`) names the mechanism, in English: the sentence is ours.
                this.count('network.failure');
                const word = networkWord(err);
                if (word) this.count(word);
                throw new HttpError(0, t('error.networkError'));
            }
            if (!(pending && (PAIRING_PENDING.has(err.code) || err.status === 429))) this.countAnswer(err);
            throw err;
        }
    }

    /**
     * An answer the agent does not treat as ordinary, under its one word.
     * @param {HttpError} err
     */
    countAnswer(err) {
        if (err.notJson) this.count('error.not_json');
        else if (err.status >= 500) this.count('error.engine');
        else if (err.status === 401) this.count('error.auth');
        else if (err.status === 429) this.count('error.rate_limited');
        else if (err.status >= 400) this.count('error.rejected');
    }

    /**
     * Keeps how far this machine's clock is from the engine's, by the `Date` of the last answer
     * received: sampled when the next report is due, then forgotten (`sampleTelemetry`). In
     * memory only. The header has a resolution of a second, far below the minute it is read at.
     * @param {Response} res
     */
    noteClock(res) {
        const date = res && res.headers ? res.headers.get('Date') : null;
        const at = typeof date === 'string' && /^[A-Za-z]{3}, /.test(date) ? Date.parse(date) : NaN;
        if (Number.isFinite(at)) this.clockOffset = this.now() - at;
    }

    async api(method, path, body, options) {
        const token = await this.token();
        if (!token) throw new HttpError(401, t('error.noToken'));
        return this.request(method, engineBase(this.config().engineUrl) + path, body, token, options);
    }

    /**
     * Opens a pairing: the engine answers with a short code to show and a long one to poll with.
     * No password is asked for anywhere — an account that signs in through Google, through its
     * establishment's provider or from a Moodle launch has none, and a password box in an editor
     * is the exact shape a counterfeit extension would take.
     */
    async startPairing(engineUrl) {
        const url = engineBase(engineUrl || DEFAULT_ENGINE_URL);
        const res = await this.request('POST', url + '/api/auth/device', { client: t('pair.clientVscode') });
        return {
            engineUrl: url,
            deviceCode: res.device_code,
            userCode: res.user_code,
            verificationUri: verificationUri(res.verification_uri, url),
            verificationUriComplete: verificationUri(res.verification_uri_complete || res.verification_uri, url),
            expiresAt: Date.now() + clamp(res.expires_in, PAIRING_EXPIRES_S, 600) * 1000,
            interval: clamp(res.interval, PAIRING_INTERVAL_S, 5) * 1000,
        };
    }

    /**
     * Asks once whether a pairing has been confirmed. Returns the API token, or null while
     * nobody has confirmed yet; every other refusal throws, because each means something the
     * student has to be told.
     */
    async pollPairing(pairing) {
        try {
            const res = await this.request('POST', engineBase(pairing.engineUrl) + '/api/auth/device/token', {
                device_code: pairing.deviceCode,
            }, undefined, { pending: true });
            return res.token;
        } catch (err) {
            // Nobody has confirmed yet, or we asked again too soon: both are "keep waiting". A
            // 429 says the same thing from the layer in front of the engine — the exchange is
            // alive on the other side, and this machine is one caller too many on this address.
            // Either way the next attempt waits five seconds longer, as RFC 8628 has it —
            // unless the 429 says itself how long to wait: that delay is then the next one
            // (`pollDelay`), and the pace after it is left as it was.
            if (err && (err.code === 'device_slow_down' || err.status === 429)) {
                if (err.status === 429 && err.retryAfter !== null && err.retryAfter !== undefined) pairing.wait = err.retryAfter;
                else pairing.interval += SLOW_DOWN_MS;
                return null;
            }
            if (err && err.code === 'device_authorization_pending') return null;
            throw err;
        }
    }

    /** Completes a pairing: reads who the token belongs to, and keeps it in secret storage. */
    async adoptToken(engineUrl, token) {
        const url = engineBase(engineUrl || DEFAULT_ENGINE_URL);
        const me = await this.request('GET', url + '/api/auth/me', undefined, token);
        const tokens = await this.request('GET', url + '/api/auth/tokens', undefined, token);
        // The id of this very token, so signing out revokes it; the engine never returns a raw
        // token twice, so it is found by being the newest one.
        const tokenId = (Array.isArray(tokens) && tokens[0] && tokens[0].id) || '';
        // Pairing again without signing out first replaces a token that is still alive: it is
        // revoked below, once the new one is kept, rather than left for its 180 days with its
        // id overwritten and nobody able to revoke it.
        const replaced = { token: await this.token(), ...this.config() };

        setLanguage(me.language, this.hostLanguage);
        // Under the lock: a send in flight would otherwise write its cursor and the documents
        // it created back over what is cleared here.
        await this.withLock(async () => {
            // Signing in again as somebody else — another account, or the same address on
            // another engine — without signing out first, leaves exactly the residue a sign-out
            // would have cleared, and no gesture forbids it. Same door.
            const previous = this.config();
            const changed = previous.email !== (me.email || '') || trimUrl(previous.engineUrl) !== url;
            if (previous.email && changed) await this.clearAccountState();
            await this.secrets.set('token', token);
            // Not a credential: it says a session exists, not whose. The host reads it on every
            // editor event, where it cannot await the secret store.
            await this.store.set('signedIn', true);
            // displayName: computed by the engine, which falls back to the e-mail when the
            // account has no name. An engine too old to send it leaves it empty.
            await this.store.set('config', {
                engineUrl: url, email: me.email || '',
                displayName: me.display_name || '', tokenId, language: me.language || '',
                // When this token expires ('' when it does not, or the engine does not say):
                // a date, not a credential. And whether the account is exempt from measurement.
                tokenExpiresAt: expiryOf(tokens, tokenId),
                exempt: me.measurement_exempt === true,
            });
            await this.reconcile();
            await this.setStatus({ state: 'idle' }); // clears any auth_error before the next send
        });
        if (replaced.token && replaced.token !== token && replaced.tokenId && replaced.engineUrl) {
            // With the old token and at the old address: it is that engine that holds it. Best
            // effort — a token it no longer knows is as dead as one it revokes.
            await this.request('DELETE', `${trimUrl(replaced.engineUrl)}/api/auth/tokens/${replaced.tokenId}`,
                undefined, replaced.token, { expect: false }).catch(() => {});
        }
        return me;
    }

    async logout() {
        const { tokenId } = this.config();
        // Whether the engine really destroyed the credential, rather than whether we tried. The
        // local wipe happens either way, but a student told their token was revoked when it is
        // still live has been told the one thing that would have made them act.
        let revoked = false;
        if (tokenId) {
            try {
                await this.api('DELETE', `/api/auth/tokens/${tokenId}`, undefined, { expect: false });
                revoked = true;
            } catch (err) {
                // The engine no longer knows this token, or no longer accepts it: it is as dead
                // as a revocation would have made it. Anything else — no answer, a 5xx — leaves
                // it alive, and the caller says so.
                revoked = err.status === 401 || err.status === 404;
            }
        }
        // Under the lock, like every write to the queue: a send in flight finishes first, and
        // cannot then write its cursor back over what is cleared here.
        await this.withLock(async () => {
            await this.secrets.delete('token');
            // The host reads this synchronously to know whether to keep measuring.
            await this.store.set('signedIn', false);
            await this.clearAccountState();
            await this.store.set('config', { engineUrl: this.config().engineUrl, language: this.config().language });
            await this.setStatus({ state: 'unconfigured' });
        });
        return revoked;
    }

    /**
     * Everything the revoked token authorised on this installation, as opposed to the token
     * itself. Revoking ends what the credential can do at the engine; this ends what it left
     * behind here. The map, the names it synced and a queued window all outlive it otherwise,
     * and the next account to pair inherits them and sends them under its own bearer.
     */
    async clearAccountState() {
        // Raised first: the other windows read their own workspace as empty from here on.
        const epoch = this.store.get('accountEpoch', 0) + 1;
        await this.store.set('accountEpoch', epoch);
        for (const key of ACCOUNT_KEYS) await this.local.set(key, undefined);
        await this.clearQueue();
        await this.local.set('epoch', epoch);
        this.received.clear();
    }

    // --- 3. FILES ---
    // Creates the file's engine document if needed. The name sent is the project-relative path: an
    // absolute one would carry the student's account name to the engine for nothing.
    async ensureDocument(engineIds, item) {
        if (engineIds[item.documentId]) return engineIds[item.documentId];
        const file = await this.createDocument(item.documentName);
        engineIds[item.documentId] = file.id;
        await this.local.set('engineIds', engineIds);
        const syncedNames = this.account('syncedNames', {});
        syncedNames[item.documentId] = item.documentName;
        await this.local.set('syncedNames', syncedNames);
        return file.id;
    }

    /**
     * Creates an engine document under `name`, or under a free name made from it when the
     * account already holds one called that (409 `document_name_taken`): the same project
     * opened on a second machine, or after signing out and in again. Read as a refusal of the
     * window, that 409 threw away every measurement of the file, for good and without a word.
     *
     * Whatever it throws is marked `creation`: it says nothing of the window that was waiting
     * for the document, which stays in the queue.
     */
    async createDocument(name) {
        const clipped = name.slice(0, DOCUMENT_NAME_MAX);
        try {
            try {
                return await this.api('POST', '/api/documents', { name: clipped });
            } catch (err) {
                if (err.code !== 'document_name_taken') throw err;
            }
            return await this.api('POST', '/api/documents', { name: freeName(clipped, new Date(this.now())) });
        } catch (err) {
            err.creation = true;
            throw err;
        }
    }

    // Propagates to the engine the files renamed or moved in the project since the last send.
    async syncNames(state) {
        for (const [documentId, name] of Object.entries(state.names)) {
            const engineId = state.engineIds[documentId];
            if (!engineId || state.syncedNames[documentId] === name) continue;
            try {
                await this.api('PUT', `/api/documents/${engineId}`, { name }, { expect: false });
            } catch (err) {
                // A refusal of this very rename is final: a 404 is a file deleted, recreated on
                // the next send; `deadline_passed` a copy frozen; a 409 a name already taken.
                // Noting it as synced anyway is what stops it being retried at every drain, and
                // the sending status going red over a refusal nobody here can act on. A rename
                // made after the teacher pushes the deadline does go through; this one stays as
                // it was when the window shut. What is not final is what says nothing of the
                // rename: no answer, a token refused, a limiter, an engine that failed.
                const final = err.status >= 400 && err.status < 500 && ![401, 408, 429].includes(err.status);
                if (!final) throw err;
            }
            state.syncedNames[documentId] = name;
            await this.local.set('syncedNames', state.syncedNames);
        }
    }

    // A file's path as last seen in the project (on open, then on every rename).
    noteName(documentId, documentName) {
        if (!documentId || !documentName) return Promise.resolve();
        return this.withLock(async () => {
            await this.reconcile();
            const names = this.local.get('names', {});
            if (names[documentId] === documentName) return;
            names[documentId] = documentName;
            await this.local.set('names', names);
        });
    }

    /**
     * A file, or a folder of files, was renamed or moved in the project: everything known under
     * the old identity now answers to the new one — the engine document, the name to send it,
     * and the windows still waiting. `from` and `to` are identities (`vscode:<project>:<path>`),
     * `name` the new path as the engine displays it; a folder carries every file below it.
     *
     * Keeping the old identity instead is what made a renamed file a second document: the file
     * reopened under its new path had no engine document, and created one. The engine document
     * is renamed by the next `syncNames`, the name last sent to it being the old one.
     */
    moveFile(from, to, name) {
        return this.withLock(async () => {
            await this.reconcile();
            const moved = (id) => (id === from || id.startsWith(from + '/') ? to + id.slice(from.length) : null);
            for (const key of ['engineIds', 'syncedNames', 'names']) {
                const map = this.local.get(key, {});
                let changed = false;
                for (const id of Object.keys(map)) {
                    const target = moved(id);
                    if (!target) continue;
                    map[target] = key === 'names' ? name + id.slice(from.length) : map[id];
                    delete map[id];
                    changed = true;
                }
                if (key === 'names' && map[to] !== name) {
                    // Known or not before the move: the file is named from here on.
                    map[to] = name;
                    changed = true;
                }
                if (changed) await this.local.set(key, map);
            }
            // Rare, and the one write of the queue that depends on what is in it: rewritten whole
            // (and compacted with it), only when a window waiting does belong to the file moved.
            let requeued = false;
            const renamed = this.waiting().map((item) => {
                const target = item && typeof item.documentId === 'string' ? moved(item.documentId) : null;
                if (!target) return item;
                requeued = true;
                return { ...item, documentId: target, documentName: name + item.documentId.slice(from.length) };
            });
            if (requeued) await this.rewriteQueue(renamed);
        });
    }

    // Engine file of a project file (null when none was created yet, or it was deleted there).
    async fileInfo(documentId) {
        const engineId = this.account('engineIds', {})[documentId];
        if (!engineId) return { engineId: null, file: null };
        try {
            const file = await this.api('GET', `/api/documents/${engineId}`);
            // What the panel shows of it, from this read and no other (`receivedBy`).
            this.received.set(documentId, receivedFacts(file));
            this.notify();
            return { engineId, file };
        } catch (err) {
            if (err.status !== 404) throw err;
            // A 404 is also what a token that died answers here: this read serves public
            // documents, so the engine takes a caller it cannot name for a stranger instead of
            // refusing them. Forgetting the file on that word alone opened a second document
            // at the next pairing. A call that requires the token says which it is, and its
            // 401 is thrown as it comes.
            await this.noteAccount(await this.api('GET', '/api/auth/me'));
            await this.forget(documentId);
            return { engineId: null, file: null };
        }
    }

    forget(documentId) {
        return this.withLock(async () => {
            const engineIds = this.account('engineIds', {});
            delete engineIds[documentId];
            await this.local.set('engineIds', engineIds);
            this.received.delete(documentId);
        });
    }

    // Explicit creation of a project file's engine document, before handing it in; no-op if it
    // exists.
    createFileFor(documentId, documentName) {
        return this.withLock(async () => {
            await this.reconcile();
            const engineIds = this.local.get('engineIds', {});
            const existed = !!engineIds[documentId];
            const engineId = await this.ensureDocument(engineIds, { documentId, documentName });
            return { engineId, existed };
        });
    }

    // Assignments the student is enrolled in. Submitting is reserved for students: any other
    // role (teacher, administrator, free account) has none.
    async listAssignments() {
        const me = await this.api('GET', '/api/auth/me');
        await this.noteAccount(me);
        if (me.role !== 'student') return [];
        return this.api('GET', '/api/assignments');
    }

    /**
     * Sends a file's source to its engine document, replacing what was already sent. This is the one
     * place where the student's own text leaves the machine, and it only ever runs on an explicit
     * command: the measurement itself sends numbers and categories, and nothing else.
     */
    async uploadDocument(documentId, text) {
        const engineId = this.account('engineIds', {})[documentId];
        if (!engineId) throw new HttpError(404, t('error.noFile'));
        const document = Buffer.from(text, 'utf8').toString('base64');
        if (document.length > MAX_UPLOAD_BASE64) throw new HttpError(413, t('error.tooLarge'));
        return this.api('PUT', `/api/documents/${engineId}`, { document }, { timeout: UPLOAD_TIMEOUT_MS, expect: false });
    }

    // The engine silently ignores an assignment the student isn't enrolled in: we detect it.
    async submitDocument(engineId, assignmentId) {
        const file = await this.api('PUT', `/api/documents/${engineId}`, { assignment_id: assignmentId });
        if (file.assignment_id !== assignmentId) throw new HttpError(403, t('error.notEnrolled'));
        return file;
    }

    // --- 4. QUEUE ---
    // The body of a measurement: the envelope, then each window. **The key order is the
    // contract's, at every level, and every object is rebuilt key by key** — what comes out of
    // the queue was read back from the editor's store, which promises nothing about the order
    // of its keys. A block the window does not carry is left out, never sent empty or null, and
    // a key this client does not know is never forwarded: the engine refuses a body that holds
    // one.
    //
    // `sent` is this machine's clock at the instant of the attempt: the body is built again
    // for each one, so it is rewritten each time.
    envelopeOf(items) {
        return {
            session: items[0].session,
            sent: Date.now(),
            windows: items.map((item) => this.windowOf(item)),
        };
    }

    // One window, as the sensor sealed it. `offline` is the one thing this client adds — it is
    // the queue that knows the engine was out of reach — and it sits between `why` and
    // `active`, only when it is true.
    windowOf(item) {
        const sealed = item.window;
        const window = { seq: sealed.seq, at: sealed.at, mono: sealed.mono, ms: sealed.ms, why: sealed.why };
        if (item.offline) window.offline = true;
        window.active = sealed.active;
        window.runs = sealed.runs.map((run) => [...run]);
        // A measure this agent cannot take is absent from `counts`, never sent as a zero.
        window.counts = {};
        for (const key of COUNT_KEYS) {
            if (wholeNumber(sealed.counts[key])) window.counts[key] = sealed.counts[key];
        }
        if (sealed.flight) {
            window.flight = { med: sealed.flight.med, mad: sealed.flight.mad, bins: [...sealed.flight.bins] };
        }
        if (sealed.text) {
            // The size alone, or the size and the whole span: a span is never sent in part.
            const text = sealed.text;
            window.text = { len: text.len };
            if ([text.since, text.at, text.cut, text.add].every(wholeNumber)) {
                Object.assign(window.text, { since: text.since, at: text.at, cut: text.cut, add: text.add });
                // Optional, and last: absent when the sensor did not compute it.
                if (wholeNumber(text.kept)) window.text.kept = text.kept;
            }
        }
        window.sum = { keys: sealed.sum.keys, chars: sealed.sum.chars, pastes: sealed.sum.pastes };
        return window;
    }

    /**
     * The windows that leave in the next request, starting at `from`.
     *
     * One, as a rule: a window measured while the engine answers goes alone. A queue being
     * caught up after an outage goes in batches — the windows that follow each other in the
     * queue, flagged `offline`, of the same session, in the order they were sealed, and
     * BATCH_MAX_WINDOWS of them at most. Only neighbours are gathered, so the cursor still
     * says "everything before this has gone".
     */
    batchFrom(queue, from) {
        const first = queue[from];
        const batch = [first];
        if (!first.offline) return batch;
        while (batch.length < BATCH_MAX_WINDOWS) {
            const next = queue[from + batch.length];
            if (!next || !next.offline || !sendable(next) || next.session !== first.session
                || next.documentId !== first.documentId
                || !(next.window.seq > batch[batch.length - 1].window.seq)) break;
            batch.push(next);
        }
        return batch;
    }

    /**
     * Sends the windows of one request: several of one session, or a single one.
     *
     * One refusal is answered by sending again: a 404 is a document deleted on the engine, and
     * it is recreated — once. Every other refusal is the caller's to read; none of them makes
     * this client send the window in another shape.
     */
    async pushBatch(state, items) {
        const item = items[0];
        for (let attempt = 0; ; attempt++) {
            const known = !!state.engineIds[item.documentId];
            const engineId = await this.ensureDocument(state.engineIds, item);
            // The name the document was just created under is the one already synced: the
            // drain holds the map as it was read, and the rename pass that follows would
            // otherwise ask for the name the document was given a moment before.
            if (!known && state.syncedNames) state.syncedNames[item.documentId] = item.documentName;
            try {
                await this.api('POST', `/api/documents/${engineId}/metrics`, this.envelopeOf(items), { expect: false });
                return;
            } catch (err) {
                if (err.status !== 404 || attempt > 0) throw err;
                // file deleted on the engine side: we recreate one for this project file
                delete state.engineIds[item.documentId];
                await this.local.set('engineIds', state.engineIds);
            }
        }
    }

    // A window written while the engine was out of reach is stamped here, once, at the moment
    // it is queued — not when it finally leaves. What tells us is our own last attempt: the
    // extension host has no reliable "am I online" of its own. **Out of reach, not refused**:
    // an engine that answered an error was there, and a window that waits behind its refusal
    // was not written offline (`reached`, see `failureStatus`).
    //
    // **An exempt account queues nothing**: the engine would answer 201 and discard the window,
    // so it is refused here — nothing waits, nothing is sent, and the sensors are left alone.
    enqueue(item) {
        return this.withLock(async () => {
            await this.reconcile();
            if (this.exempt()) return false;
            const status = this.status();
            const unreachable = status.state === 'offline' && !status.reached;
            const entry = unreachable ? { ...item, offline: true } : item;
            // One window appended, whatever waits before it: the store's write does not grow
            // with the queue. Only a full queue is rewritten — its oldest windows are given up,
            // and each one is counted.
            const dropped = this.pending() + 1 - MAX_QUEUE;
            if (dropped > 0) {
                for (let n = dropped; n > 0; n--) this.count('queue.dropped');
                await this.rewriteQueue([...this.waiting(), entry].slice(-MAX_QUEUE));
            } else {
                await this.appendQueue(entry);
            }
            // A token the engine refused is not tried again at every window: the loop asks once
            // a minute, and pairing again clears the state.
            // Nor is an engine that did not answer: every sealed window then waited out its own
            // attempt behind the lock, and the windows sealed meanwhile were not on disk yet.
            // An engine that asked to be left alone for a while is `drain`'s own to observe.
            return true;
        }).then((/** @type {unknown} */ queued) => {
            const status = this.status();
            const waits = !queued || status.state === 'auth_error' || (status.state === 'offline' && !status.reached);
            return waits ? undefined : this.drain();
        });
    }

    // `reached` says the engine answered, whatever it answered: it is what keeps a refusal from
    // being read as an outage when the next window is queued.
    //
    // `retryAt` is until when the engine asked not to be called again: a 429 or a 503 carrying a
    // readable `Retry-After`, as a wall-clock instant. Neither the minute loop nor a new window
    // sends before it; a person asking does (`drain({ force: true })`).
    failureStatus(err) {
        if (err.status === 401) return { state: 'auth_error', message: t('error.credentials') };
        /** @type {{ state: string, message: string, reached: boolean, retryAt?: number }} */
        const status = { state: 'offline', message: err.message, reached: !!err.status };
        if ((err.status === 429 || err.status === 503) && Number.isFinite(err.retryAfter)) {
            status.retryAt = this.now() + err.retryAfter;
        }
        return status;
    }

    /**
     * Sends what waits. `force` is a person asking ("send now"): the wait the engine asked for
     * is then not observed — and nothing else changes, the lock, the order and a refused token
     * are what they are for every drain.
     * @param {{ force?: boolean }} [options]
     */
    drain({ force = false } = {}) {
        return this.withLock(async () => {
            // Read first, signed in or not: it is what the panel counts.
            await this.loadQueue();
            if (!(await this.configured())) {
                await this.setStatus({ state: 'unconfigured' });
                return;
            }
            await this.reconcile();
            if (!force && this.retryAt() !== null) return;
            const state = this.state();
            let sent = 0;
            // Set when a batch has just been refused: its first window then goes alone.
            let alone = false;
            while (sent < state.queue.length) {
                if (!sendable(state.queue[sent])) {
                    // Not a window of the body this client sends: dropped, and the queue moves on.
                    console.warn('Certimens: a queued entry is not a measurement window — dropped');
                    sent++;
                    await this.advanceQueue(1);
                    continue;
                }
                const batch = alone ? [state.queue[sent]] : this.batchFrom(state.queue, sent);
                alone = false;
                try {
                    await this.pushBatch(state, batch);
                } catch (err) {
                    // A 400 is not a window of the protocol, a 409 a rank the engine already
                    // holds otherwise, a 413 a body past what the engine reads: all three are
                    // final, and sending the same again changes nothing. None says anything of
                    // the window when it is the *document* that could not be created
                    // (`creation`): the window waits. Nor does a refusal the engine did not write
                    // (`notJson`, a proxy's page) — save a 413, which the front of the engine is
                    // where a body's size is bounded.
                    const final = FINAL_REFUSALS.has(err.status) && (!err.notJson || err.status === 413);
                    if (!final || err.creation) {
                        await this.setStatus(this.failureStatus(err));
                        return;
                    }
                    if (batch.length > 1) {
                        // The engine refuses a request whole. One window it will not take must
                        // not cost the sixty-three sent with it: the batch is taken apart, and
                        // each window is then accepted or refused for itself — a batch too
                        // large for the engine, window by window, is no longer too large.
                        alone = true;
                        continue;
                    }
                    // Refused alone: given up, since sending it again would block the queue
                    // forever, and counted under the code it was refused with — the one trace
                    // of a loss the student never sees.
                    this.count(rejectedWord(err));
                    console.warn('Certimens: measurement rejected —', err.code || err.status);
                }
                // The cursor moves before the next send, so nothing is ever pushed twice — and
                // it is a number, so this write does not grow with the queue behind it. After
                // the last batch there is no next send: the queue is emptied below instead, and
                // a stop in between sends that batch again, never another.
                sent += batch.length;
                if (sent < state.queue.length) await this.advanceQueue(batch.length);
            }
            // Everything waiting has left: the store is emptied, cursor first (`QueueStore`).
            if (sent > 0) await this.rewriteQueue([]);
            try {
                await this.syncNames(state);
            } catch (err) {
                await this.setStatus(this.failureStatus(err));
                return;
            }
            await this.setStatus({ state: 'synced' });
        });
    }

    // --- 5. WHAT THE AGENT SAYS OF ITSELF ---
    // Counters of a closed vocabulary (TELEMETRY_EVENTS), kept in the editor's store beside the
    // queue so they survive a restart, and sent as they are: numbers, never a text. Beside them,
    // `telemetryFaults`: where our own code broke (`faultOf`), one entry per distinct fault. They belong
    // to the installation, not to an account — a sign-out does not clear them, and `installed`
    // is counted long before anybody pairs.

    /**
     * Adds one to an event of the vocabulary; a word outside it is not counted at all, and
     * nothing is while the editor's telemetry is off.
     */
    count(event) {
        if (!TELEMETRY_EVENTS.includes(event) || !this.telemetryEnabled()) return;
        // Read and written with no await in between: two counts can never step on each other.
        const counts = { ...this.store.get('telemetry', {}) };
        counts[event] = Math.min((wholeNumber(counts[event]) ? counts[event] : 0) + 1, TELEMETRY_MAX_COUNT);
        this.store.set('telemetry', counts).catch(() => {});
    }

    /**
     * One activation of the extension: `started`, preceded by `installed` the first time this
     * store sees any build, or by `updated` when the build differs from the last one it saw.
     * The build is the one the host declared; with none to compare, only `started` is counted.
     *
     * An installation that predates these counters has no `telemetryVersion`, yet it is not new:
     * the last build seen is then the panel's `seenVersion` (the « Certimens a été mis à jour »
     * line), and failing that a stored configuration or a session is enough to call it an
     * update. Counted as `installed`, every student already running the extension would read,
     * the day this ships, as a fresh install.
     */
    noteStart() {
        const seen = this.store.get('telemetryVersion', '') || this.store.get('seenVersion', '');
        const known = !!seen || this.store.get('config') !== undefined || this.store.get('signedIn', false);
        if (this.version && seen !== this.version) {
            this.count(known ? 'updated' : 'installed');
            this.store.set('telemetryVersion', this.version).catch(() => {});
        }
        this.count('started');
    }

    /**
     * Counts an exception of this agent's own code. An HttpError is not one: it is a failure the
     * engine client met and has already counted where it met it. Called by the extension's
     * entry points — commands, event listeners, timers — and never by a process-wide handler:
     * the extension host is shared with every other extension, whose exceptions are not ours.
     */
    countRuntime(err) {
        if (err instanceof HttpError) return;
        this.count('error.runtime');
        const real = err && typeof err === 'object' && typeof err.stack === 'string';
        this.countFault(faultOf(real ? String(err.name) : '', real ? err.stack : ''));
    }

    /**
     * Keeps a fault under `telemetryFaults` with its count: at most TELEMETRY_MAX_FAULTS distinct
     * ones, each count capped at TELEMETRY_MAX_COUNT. A fault past the tenth is still counted as
     * `error.runtime`, just not located.
     * @param {{ type: string, frames: string[] }} fault
     */
    countFault(fault) {
        if (!this.telemetryEnabled()) return;
        const key = faultKey(fault);
        // Read and written with no await in between, as `count`.
        const faults = this.storedFaults();
        const known = faults.find((f) => faultKey(f) === key);
        if (known) known.count = Math.min(known.count + 1, TELEMETRY_MAX_COUNT);
        else if (faults.length < TELEMETRY_MAX_FAULTS) faults.push({ type: fault.type, frames: [...fault.frames], count: 1 });
        else return;
        this.store.set('telemetryFaults', faults).catch(() => {});
    }

    /**
     * The editor's telemetry was turned off: what was counted and not yet sent is dropped, not
     * kept for the day it is turned on again — the student said no, and said it for what is
     * already on the disk too. The last build seen stays: it is how the next start tells an
     * update from an install, and it never leaves the machine.
     */
    async forgetTelemetry() {
        this.clockOffset = null;
        await this.store.set('telemetry', undefined);
        await this.store.set('telemetryFaults', undefined);
    }

    /**
     * The states a report says beside its counts, read when the report is due: how many windows
     * wait and since when, and how far this machine's clock was from the engine's on its last
     * answer. Each is worth 1 at most and the steps of one family exclude each other; a sample
     * **replaces** the previous one — a report that did not leave is not sent twice the same
     * state at the next one. The clock is forgotten once read: an answer is sampled once.
     */
    async sampleTelemetry() {
        /** @type {string[]} */
        const states = [];
        const queued = this.pending();
        const backlog = BACKLOG_STEPS.find(([least]) => queued >= least);
        if (backlog) states.push(backlog[1]);
        const oldest = this.oldestWaiting();
        const age = oldest === null ? -1 : this.now() - oldest;
        const stale = STALE_STEPS.find(([least]) => age >= least);
        if (stale) states.push(stale[1]);
        const offset = this.clockOffset;
        this.clockOffset = null;
        if (offset !== null) {
            if (offset >= CLOCK_FAR_MS) states.push('clock.ahead_5m');
            else if (offset >= CLOCK_AHEAD_MS) states.push('clock.ahead_1m');
            else if (offset <= -CLOCK_FAR_MS) states.push('clock.behind_5m');
        }
        const counts = { ...this.store.get('telemetry', {}) };
        const before = JSON.stringify(counts);
        for (const event of TELEMETRY_SAMPLED) delete counts[event];
        for (const event of states) counts[event] = 1;
        if (JSON.stringify(counts) !== before) await this.store.set('telemetry', counts);
    }

    /** The stored faults whose shape still holds, as fresh copies. */
    storedFaults() {
        const kept = this.store.get('telemetryFaults', []);
        if (!Array.isArray(kept)) return [];
        return kept
            .filter((f) => f && typeof f.type === 'string' && Array.isArray(f.frames) && wholeNumber(f.count) && f.count > 0)
            .slice(0, TELEMETRY_MAX_FAULTS)
            .map((f) => ({ type: f.type, frames: f.frames.slice(0, TELEMETRY_MAX_FRAMES), count: Math.min(f.count, TELEMETRY_MAX_COUNT) }));
    }

    /**
     * `fn`, with its exceptions counted: what the extension hands the editor as a listener or a
     * timer goes through here. The exception is thrown again, so the editor logs it as before.
     * @template {(...args: any[]) => any} F
     * @param {F} fn
     * @returns {F}
     */
    guard(fn) {
        const engine = this;
        return /** @type {F} */ (function guarded(...args) {
            try {
                return fn.apply(this, args);
            } catch (err) {
                engine.countRuntime(err);
                throw err;
            }
        });
    }

    /**
     * Sends the counters, at most every TELEMETRY_FLUSH_MS, and only when something was counted.
     * Never through `request`: what happens to this call is not counted.
     *
     * They go to the engine's Faro receiver in Faro's own JSON written here by hand (no SDK), and
     * no agent header: who speaks is in `meta.app`. Paired, to `TELEMETRY_PATH` with the agent's
     * token as `Authorization: Bearer` — the one its API calls carry, read at send time —, which
     * the engine checks and strips before it writes the report. Unpaired, to
     * `TELEMETRY_ANONYMOUS_PATH` of the configured address — the default one unless the student
     * changed it — with no token: an install that never pairs, or that fails before it does, is
     * otherwise never heard of. Nothing identifying is added for it — no install id, no machine
     * id, no account —: the same body, and reports that cannot be linked to one another. An
     * address the agent would refuse for its API gets nothing.
     *
     * A 2xx (the receiver answers 202) clears what was sent, and only that — what was counted
     * during the send stays for the next report. A 400 or a 413 drops it (the body is wrong,
     * sending it again will not right it). Anything else — no answer, a 401, a 429, a 5xx, the
     * 404 of an engine without the receiver — keeps it. A 401 here is not an `error.auth` and
     * does not disconnect the agent: the next API call finds that out, and the counters leave
     * once the token is gone (anonymously) or with the next pairing's.
     */
    async reportTelemetry() {
        if (this.reporting || !this.telemetryEnabled()) return;
        const now = this.now();
        const last = this.store.get('telemetryAt', 0);
        // A clock set back since the last report would otherwise hold the next one for as long.
        if (now >= last && now - last < TELEMETRY_FLUSH_MS) return;
        // An address refused: nothing would leave, so nothing is sampled either — the loop comes
        // back every minute, and a state is worth one per report, not one per minute. Unpaired,
        // the readings say nothing unless there is something real: the queue is empty by
        // construction, and the clock is read only off an answer the engine gave — a pairing's.
        //
        // The token and the address are read together, once, before anything is awaited: a
        // sign-out and a sign-in to another engine during the sampling must not send this token to
        // that address, nor send to an address that was never checked.
        const token = await this.token();
        const engineUrl = this.config().engineUrl;
        if (!engineUrlAllowed(engineUrl)) return;
        this.reporting = true;
        try {
            await this.sampleTelemetry();
            const stored = this.store.get('telemetry', {});
            /** @type {Record<string, number>} */
            const events = {};
            for (const event of TELEMETRY_EVENTS) {
                if (wholeNumber(stored[event]) && stored[event] > 0) events[event] = stored[event];
            }
            if (Object.keys(events).length === 0) return;
            const faults = this.storedFaults();

            await this.store.set('telemetryAt', now);
            let status = 0;
            try {
                /** @type {Record<string, string>} */
                const headers = { 'Content-Type': 'application/json' };
                if (token) headers.Authorization = `Bearer ${token}`;
                const res = await this.fetch(trimUrl(engineUrl) + (token ? TELEMETRY_PATH : TELEMETRY_ANONYMOUS_PATH), {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(this.faroReport(events, faults)),
                    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                });
                status = res.status;
            } catch (_) { /* no answer: kept for the next report */ }
            const delivered = status >= 200 && status < 300;
            if (!delivered && status !== 400 && status !== 413) return;
            // What was sent is taken off; what was counted in the meantime stays.
            const counts = this.store.get('telemetry', {});
            const left = {};
            for (const event of TELEMETRY_EVENTS) {
                const rest = (wholeNumber(counts[event]) ? counts[event] : 0) - (events[event] || 0);
                if (rest > 0) left[event] = rest;
            }
            await this.store.set('telemetry', left);
            const sent = new Map(faults.map((f) => [faultKey(f), f.count]));
            const rest = this.storedFaults()
                .map((f) => ({ ...f, count: f.count - (sent.get(faultKey(f)) || 0) }))
                .filter((f) => f.count > 0);
            await this.store.set('telemetryFaults', rest);
        } finally {
            this.reporting = false;
        }
    }

    /**
     * The report as the Faro receiver reads it: who speaks in `meta.app` and nothing else in
     * `meta` (no user, no session, no page); one `agent.counters` measurement whose values are the
     * counters and whose context is what runs the agent; and, only when there are some, one
     * exception per stored fault — its `value` always empty, its frames read back from the stored
     * strings, its count as text.
     * @param {Record<string, number>} events
     * @param {{ type: string, frames: string[], count: number }[]} faults
     */
    faroReport(events, faults) {
        /** @type {Record<string, string>} */
        const context = {};
        for (const [key, value] of [['host', this.runtime.host], ['host_version', this.runtime.hostVersion], ['os', this.runtime.os]]) {
            const kept = contextValue(value);
            if (kept) context[key] = kept;
        }
        /** @type {Record<string, unknown>} */
        const report = {
            meta: {
                sdk: { name: 'certimens-agent', version: '1' },
                app: { name: AGENT_KIND, namespace: 'certimens-agents', version: this.versionLabel() },
            },
            measurements: [{ type: 'agent.counters', values: events, context }],
        };
        if (faults.length) {
            report.exceptions = faults.map((f) => ({
                type: f.type,
                value: '',
                stacktrace: { frames: f.frames.map(faroFrame).filter((frame) => frame !== null) },
                context: { count: String(f.count) },
            }));
        }
        return report;
    }

    // --- 6. « SIGNALER UN PROBLÈME » ---

    /**
     * The link that opens the engine's help form, prefilled with what support needs to read a
     * problem: `<origin>/#report?kind=problem&details=<block>` (docs/moteur.md, « Signaler un
     * problème »). Nothing is sent from here — the student reads the block, and may take it out,
     * before anything leaves.
     *
     * The block is made of the same things as the telemetry: states, numbers and words of a
     * closed vocabulary. **Never** the token or the device code, the e-mail or the name, the name,
     * path or identifier of a file or a project, nor a character the student wrote — which is why
     * every value below is read from a named field, and none from a status message, an engine
     * sentence or a document.
     *
     * The address opened is the configured engine's, or the default one when the configured one
     * is refused (`engineUrlAllowed`): a link is not opened in the clear towards a public host.
     * The `engine` line still says what is configured, as an origin — it is what support needs to
     * read when the link went elsewhere.
     *
     * @param {object} about what only the editor knows; this client stays free of it.
     * @param {string} [about.host] the editor and its version (`VS Code 1.97.0`, `… VSCodium`).
     * @param {string} [about.os] the system as Node names it, and a remote window's kind.
     * @param {boolean} [about.paused] whether the measurement is suspended (the Agent's to say).
     * @returns {string}
     */
    reportUrl({ host, os, paused } = {}) {
        const config = this.config();
        const status = this.status();
        const yesNo = (value) => (typeof value === 'boolean' ? (value ? 'yes' : 'no') : undefined);
        const telemetry = this.store.get('telemetry', {});
        const counters = TELEMETRY_EVENTS
            .filter((event) => wholeNumber(telemetry[event]) && telemetry[event] > 0)
            .map((event) => `${event}=${telemetry[event]}`);
        const state = typeof status.state === 'string' && /^[a-z_]+$/.test(status.state) ? status.state : '';
        const block = reportBlock({
            agent: this.agentDeclaration(),
            host,
            os,
            language: currentLanguage(),
            engine: originOf(config.engineUrl),
            signed_in: yesNo(this.store.get('signedIn', false)),
            paused: yesNo(paused),
            status: state && state === 'offline' ? `${state} (${status.reached ? 'reached' : 'unreachable'})` : state,
            queued: this.pending(),
            counters: counters.length ? counters.join(' ') : 'none',
            // To the second, in UTC: the instant reads the same whatever the student's zone.
            at: new Date(this.now()).toISOString().replace(/\.\d+Z$/, 'Z'),
        });
        const base = engineUrlAllowed(config.engineUrl) ? originOf(config.engineUrl) : DEFAULT_ENGINE_URL;
        return `${base || DEFAULT_ENGINE_URL}/${REPORT_FRAGMENT}?kind=problem&details=${encodeURIComponent(block)}`;
    }

    // The once-a-minute loop: the queue first, then the report when it is due. A failure here is
    // this agent's own, since a refusal of the engine never leaves `drain` as an exception.
    tick() {
        return this.drain()
            .then(() => this.reportTelemetry())
            .catch((err) => {
                this.countRuntime(err);
                console.warn('Certimens:', (err && err.message) || err);
            });
    }

    start() {
        this.retryTimer = this.schedule(() => this.tick(), RETRY_MS);
        return this.tick();
    }

    stop() {
        this.cancel(this.retryTimer);
    }
}

// How long to wait before the next pairing poll: what a 429 asked for, once, or the interval.
function pollDelay(pairing) {
    const wait = pairing.wait;
    delete pairing.wait;
    return Number.isFinite(wait) ? wait : pairing.interval;
}

module.exports = {
    Engine, HttpError, errorMessage, retryAfterMs, pollDelay, formatInstant, formatDateTime, faultOf, networkWord,
    trimUrl, engineUrlAllowed, deadlinePassed, formatDeadline, assignmentOpen, assignmentLabel, byDeadline,
    TOKEN_EXPIRY_WARN_DAYS, RETRY_AFTER_MAX_MS, TELEMETRY_EVENTS, TELEMETRY_FLUSH_MS, TELEMETRY_MAX_COUNT,
    TELEMETRY_MAX_FAULTS, TELEMETRY_MAX_FRAMES, DEFAULT_ENGINE_URL, RELEASE_NOTES_URL, MAX_UPLOAD_BASE64,
    BATCH_MAX_WINDOWS, REPORT_FRAGMENT, REPORT_KEYS,
};
