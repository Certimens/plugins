// Sending to the engine from the browser extension (src/background.js).
//
// This is the repository's biggest file, and the only one of this agent that talked to the
// engine without being checked: the offline queue, the `offline` flag, the key order of the
// measurement body, what a refusal does to a window and the rename refused after the
// deadline are reimplemented here, and `docs/moteur.md` describes them as binding on
// all five agents.
//
// The cases are deliberately those of `libreoffice/tests/test_engine.py`,
// `word/tests/agent.test.mjs`, `vscode/tests/engine.test.mjs` and the JetBrains plugin's
// `EngineTest.kt`: a divergence between the five implementations shows up there first.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clock, load } from './helpers/sandbox.mjs';
import { ALLOWED, REFUSED } from './helpers/engine-url.mjs';

const INTERNALS = ['enqueue', 'drain', 'pushWindows', 'toWindow', 'getState', 'getConfig',
    'adoptToken', 'syncTitles', 'ownDocument', 'startPairing', 'pollPairing', 'syncSiteScripts', 'setSites',
    'refreshProposedSites', 'REQUESTS', 'engineUrlAllowed', 'countEvent', 'flushTelemetry',
    'noteInstalled', 'noteStarted', 'advancePairing', 'noteTitle', 'ACCOUNT_KEYS', 'ACCOUNT_SESSION_KEYS', 'TITLES_MAX', 'ASIDE_RETRY_MS', 'createFileFor', 'docInfo', 'countRuntimeError', 'faultOf', 'TELEMETRY_EVENTS', 'TELEMETRY_FLUSH_MS', 'TELEMETRY_MAX_COUNT', 'MAX_QUEUE',
    'retryAfterMs', 'tokenDaysLeft', 'tokenExpiry', 'learnTokenExpiry', 'withLock', 'TOKEN_EXPIRY_WARN_DAYS', 'RETRY_AFTER_MAX_MS',
    'readStatement', 'readAttachment', 'STATEMENT_MAX_BYTES',
    'reportValues', 'reportLink', 'browserName', 'hostContext', 'faroFrame', 'reportBlock', 'reportUrl', 'REPORT_KEYS', 'REPORT_FRAGMENT'];

// `headers` are the response's own, beside its content type: a `Retry-After`, where a test gives
// one. A header nobody set reads null, as `fetch` has it.
function json(body, { status = 200, headers = {} } = {}) {
    const sent = { 'content-type': 'application/json', ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])) };
    return {
        ok: status >= 200 && status < 300,
        status,
        statusText: 'status ' + status,
        headers: { get: (name) => sent[String(name).toLowerCase()] ?? null },
        json: () => Promise.resolve(body),
    };
}

// A 204, which carries nothing.
const NO_CONTENT = { ok: true, status: 204, statusText: '', headers: { get: () => null }, json: () => Promise.reject(new SyntaxError('empty')) };

// A page where the engine's JSON was expected: what a captive portal or a proxy answers.
function html(status) {
    return {
        ok: status >= 200 && status < 300,
        status,
        statusText: 'status ' + status,
        headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
        json: () => Promise.reject(new SyntaxError('Unexpected token <')),
    };
}

// What a read of `chrome.storage.local` returns is not the object that was written there: it is
// an object the storage layer rebuilds, and **nothing promises it keeps the key order**. A queue
// read back alphabetically returns `{start, end}` as `{end, start}`, which is enough to take
// every honest submission out of the shape the engine accepts. So the double does it too: code
// that relies on the order of what it stored fails here rather than at the student's.
function reordered(value) {
    if (Array.isArray(value)) return value.map(reordered);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, reordered(value[key])]));
}

// `chrome.storage.local`, reduced to what the service worker does with it: one key or a list of
// keys to read, an object to write.
function fakeStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    // How many times each key was written. What draining the queue costs is not read in the
    // final state: it is read there.
    const written = new Map();
    const refusal = { of: () => false };
    return {
        map,
        refusal,
        read: (key) => map.get(key),
        writes: (key) => written.get(key) || 0,
        area: {
            get(keys) {
                const names = typeof keys === 'string' ? [keys] : keys;
                const out = {};
                for (const name of names) if (map.has(name)) out[name] = reordered(map.get(name));
                return Promise.resolve(out);
            },
            set(values) {
                // A host that refuses the write: a full area, a full disk.
                if (refusal.of(values)) return Promise.reject(new Error('QUOTA_BYTES quota exceeded'));
                for (const [key, value] of Object.entries(values)) {
                    map.set(key, value);
                    written.set(key, (written.get(key) || 0) + 1);
                }
                return Promise.resolve();
            },
            // One key or a list of them, as the API takes it: a double that only knew the
            // first form made every wipe of several keys a wipe of none.
            remove(keys) {
                for (const key of [].concat(keys)) map.delete(key);
                return Promise.resolve();
            },
        },
    };
}

/**
 * Loads the service worker as it ships, with the globals Chrome gives it.
 *
 * `metrics` answers a measurement submission and may change its mind from one attempt to the
 * next; `down` cuts the network, like a captive portal or a stopped engine — the agent must
 * never rely on anything but its own attempt.
 */
const EXTENSION_ID = 'certimens-test-id';
const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}/`;
// The build the host hands over, which the extension declares to the engine on every call.
const MANIFEST_VERSION = '1.4.2';

function worker({ stored = {}, metrics = () => json(null), routes = () => null, down = false, fetchError = null,
    granted = () => true, scripting = true, sessionStored = {}, manifest = {}, dataConsent = false,
    accessLevel, tabs = [], navigator, platform = { os: 'linux', arch: 'x86-64' }, browserInfo } = {}) {
    const time = clock();
    const onMessage = { fn: null };
    const storage = fakeStorage({ config: { engineUrl: 'https://engine.test', token: 'api-token' }, ...stored });
    const session = fakeStorage(sessionStored);
    // `accessLevel` is what the host makes of `storage.local.setAccessLevel`: absent (Firefox,
    // and the default of this double), 'granted' (Chromium), or 'refused' (a Safari that only
    // takes it for the session area). `levels` is every level the worker asked for.
    const levels = [];
    if (accessLevel) {
        storage.area.setAccessLevel = ({ accessLevel: level }) => {
            levels.push(level);
            return accessLevel === 'granted' ? Promise.resolve() : Promise.reject(new Error('not supported'));
        };
    }
    // The open tabs, and every message the worker sent one of them.
    const told = [];
    // The tabs the worker opened itself: the problem report's form.
    const opened = [];
    const onChanged = { fn: null };
    const permissionRemoved = { fn: null };
    // What the worker listens for on its own global scope: its uncaught errors.
    const scopeListeners = new Map();
    const calls = [];
    const badge = [];
    const registered = [];
    const globals = {
        Date: class extends Date {
            static now() {
                return time.now;
            }
        },
        setTimeout: () => 0,
        clearTimeout: () => {},
        addEventListener: (type, fn) => scopeListeners.set(type, fn),
        btoa: (text) => Buffer.from(text, 'binary').toString('base64'),
        // The worker reads addresses the engine sends it: `URL` is what says what it may do
        // with them.
        URL,
        // The worker bounds every call in time; the limit itself is the runtime's.
        AbortSignal,
        // constants.js is loaded below, with the worker and in the same scope, because that is
        // what importScripts does on Chrome (background.scripts on Firefox) — and because the
        // rule saying where the token may travel lives there and is applied here. i18n.js is
        // stubbed instead: a test reads the key, not the sentence.
        t: (key) => key,
        setLanguage: () => {},
        currentLanguage: () => 'fr',
        // What the browser says of itself, for the problem report: absent unless a test gives
        // one, as in a context that has no such thing.
        ...(navigator ? { navigator } : {}),
        fetch(url, init = {}) {
            const body = init.body ? JSON.parse(init.body) : null;
            calls.push({ url, method: init.method, body, raw: init.body, headers: init.headers || {}, credentials: init.credentials, redirect: init.redirect });
            if (down) return Promise.reject(new Error('Failed to fetch'));
            if (fetchError) return Promise.reject(fetchError);
            const answer = routes(url, init, body);
            if (answer) return Promise.resolve(answer);
            if (url.endsWith('/api/auth/device')) {
                return Promise.resolve(json({
                    device_code: 'device-1', user_code: 'CDFH-JKMN',
                    verification_uri: 'https://engine.test/device', expires_in: 600, interval: 5,
                }));
            }
            if (url.endsWith('/api/auth/logout')) return Promise.resolve(NO_CONTENT);
            if (url.endsWith('/api/auth/me')) return Promise.resolve(json({ email: 'a@b.fr', display_name: 'A B', language: 'fr' }));
            if (url.endsWith('/api/auth/tokens')) return Promise.resolve(json([{ id: 'tok-1' }]));
            if (url.endsWith('/metrics')) return Promise.resolve(metrics(body));
            return Promise.resolve(json({ id: 'engine-1' }));
        },
        chrome: {
            storage: {
                local: storage.area,
                session: session.area,
                onChanged: { addListener: (fn) => { onChanged.fn = fn; } },
            },
            tabs: {
                query: () => Promise.resolve(tabs.map((id) => ({ id }))),
                sendMessage: (tabId, message) => {
                    told.push({ tabId, message });
                    return Promise.resolve();
                },
                create: (options) => {
                    opened.push(options);
                    return Promise.resolve({ id: 99, ...options });
                },
            },
            runtime: {
                id: EXTENSION_ID,
                // Kept rather than dropped: this listener is the worker's front door, and
                // who it answers is a rule of its own (see "the worker's front door" below).
                onMessage: { addListener: (fn) => { onMessage.fn = fn; } },
                getURL: (path) => EXTENSION_ORIGIN + path,
                // What the extension declares its build from, on every call to the engine.
                getManifest: () => ({ version: MANIFEST_VERSION, ...manifest }),
                onInstalled: { addListener: () => {} },
                onStartup: { addListener: () => {} },
                openOptionsPage: () => {},
                getPlatformInfo: () => (platform ? Promise.resolve(platform) : Promise.reject(new Error('no platform'))),
                // Firefox's alone.
                ...(browserInfo ? { getBrowserInfo: () => Promise.resolve(browserInfo) } : {}),
            },
            alarms: { create: () => {}, get: () => Promise.resolve(undefined), onAlarm: { addListener: () => {} } },
            action: {
                setBadgeText: (options) => {
                    badge.push(options.text);
                    return Promise.resolve();
                },
                setBadgeBackgroundColor: () => Promise.resolve(),
            },
            i18n: { getUILanguage: () => 'fr-FR' },
            permissions: {
                // `granted` says which addresses the student actually let through: one revoked
                // from the browser's own settings stays in the list and must lose its script.
                contains: ({ origins, data_collection: data }) => Promise.resolve(data ? dataConsent : origins.every(granted)),
                remove: () => Promise.resolve(true),
                onRemoved: { addListener: (fn) => { permissionRemoved.fn = fn; } },
            },
            // Dynamic registration, which an older host does not have at all.
            scripting: scripting ? {
                registered,
                getRegisteredContentScripts: () => Promise.resolve([...registered]),
                registerContentScripts: (scripts) => {
                    registered.push(...scripts);
                    return Promise.resolve();
                },
                unregisterContentScripts: ({ ids }) => {
                    for (const id of ids) {
                        const at = registered.findIndex((script) => script.id === id);
                        if (at >= 0) registered.splice(at, 1);
                    }
                    return Promise.resolve();
                },
            } : undefined,
        },
    };
    // In importScripts' order: constants.js, i18n.js (stubbed above), rules.js, report.js, then the worker.
    return { storage, session, calls, badge, registered, onMessage, time, scopeListeners, levels, told, onChanged, opened, permissionRemoved,
        internals: load([new URL('../src/constants.js', import.meta.url), new URL('../src/rules.js', import.meta.url), new URL('../src/report.js', import.meta.url),
            new URL('../src/background.js', import.meta.url)], { globals, expose: INTERNALS }) };
}

// A window as the sensor seals it and as the queue keeps it: where it goes, its session, and
// the window in the shape the engine reads (docs/moteur.md, "Le corps de mesure").
const SESSION = 'p3Vq0hJmR2aXw9LkT1yZ5g';
const AT = Date.parse('2026-10-09T08:00:00.000Z');

function sealed(seq, extra = {}, block = {}) {
    return {
        documentId: 'AbC', documentName: 'Mémoire', session: SESSION,
        window: {
            seq, at: AT + seq * 5000, mono: 1000 + seq * 5000, ms: 2000, why: 'idle', active: 1800,
            runs: [['type', 5, 1800]],
            counts: { corrections: 0, reformulations: 0, revisions: 0, jumps: 0, exits: 0, back_keys: 0, back_chars: 0 },
            flight: { med: 140, mad: 12.5, bins: [0, 0, 0, 0, 0, 1, 2, 1] },
            dwell: { bins: [0, 0, 0, 1, 3, 1], rollover: 1 },
            sum: { keys: 5 * (seq + 1), chars: 0, pastes: 0 },
            ...block,
        },
        ...extra,
    };
}

function window_(seq = 0) {
    return sealed(seq);
}

const paired = (queue, extra = {}) => ({ engineIds: { 'AbC': 'engine-1' }, queue, ...extra });

const metricsOf = (calls) => calls.filter((c) => c.url.endsWith('/metrics'));

// The engine stores what measured a window and flags a push that names nothing, so this header
// is not an extra: omitting it would raise a signal on every honest window of every student
// using this extension, and a signal that fires on everything tells a reader nothing.
test('every call names this agent and its build', async (t) => {
    await t.test('on the push, in the shape the engine parses', async () => {
        const { internals, calls } = worker({ stored: { queue: [window_()] } });

        await internals.drain();

        const pushed = metricsOf(calls);
        assert.ok(pushed.length, 'no measurement sent');
        for (const call of pushed) {
            assert.equal(call.headers['X-Certimens-Agent'], `browser/${MANIFEST_VERSION}`);
        }
    });

    // The browser refuses to let an extension set a User-Agent, so this header is the only
    // thing that says *which* agent and *which* build: the transport signature underneath it
    // says "a browser extension" and stops there.
    await t.test('and on every other call, from one place', async () => {
        const { internals, calls } = worker({ stored: { queue: [window_()] } });

        await internals.drain();

        assert.ok(calls.every((c) => c.headers['X-Certimens-Agent']));
    });
});

test('the offline queue', async (t) => {
    await t.test('a window waits for the engine to come back rather than being lost', async () => {
        const { internals, storage, calls } = worker({ down: true });

        await internals.enqueue(window_());
        await internals.drain();

        assert.equal(storage.read('queue').length, 1);
        assert.equal(storage.read('status').state, 'offline');
        // A single attempt: creating the document already fails, and nothing insists.
        assert.equal(calls.length, 1);
    });

    await t.test('and goes again as soon as the engine answers', async () => {
        const { internals, storage } = worker({ stored: { queue: [window_()], status: { state: 'offline' } } });

        await internals.drain();

        assert.equal(storage.read('queue').length, 0);
        assert.equal(storage.read('queueSent'), 0, 'an emptied queue starts over');
        assert.equal(storage.read('status').state, 'synced');
    });

    await t.test('a rejected measurement does not block the queue behind it', async () => {
        // A 400 is final: sending it again forever would stop everything behind it.
        const { internals, storage } = worker({
            stored: { queue: [window_()], engineIds: { 'AbC': 'engine-1' } },
            metrics: () => json({ code: 'invalid_body', error: 'refused' }, { status: 400 }),
        });
        const warn = console.warn;
        console.warn = () => {};
        try {
            await internals.drain();
        } finally {
            console.warn = warn;
        }

        assert.equal(storage.read('queue').length, 0);
    });

    await t.test('a document created from a sealed window is not renamed to the name it was just given', async () => {
        // The drain holds the synced titles as it read them, before the document existed: the
        // rename pass that closes it has to see the name the creation just wrote.
        const renames = (calls) => calls.filter((c) => c.method === 'PUT').map((c) => c.body.name);
        const { internals, storage, calls } = worker({
            stored: { queue: [window_()], titles: { 'AbC': 'Mémoire' } },
        });

        await internals.drain();

        assert.equal(metricsOf(calls).length, 1);
        assert.deepEqual(renames(calls), []);
        assert.equal(storage.read('syncedTitles')['AbC'], 'Mémoire');
        assert.equal(storage.read('status').state, 'synced');

        // A title that did change while the window waited is still a rename, in the same drain.
        const renamed = worker({
            stored: { queue: [window_()], titles: { 'AbC': 'Mémoire rendu' } },
        });

        await renamed.internals.drain();

        assert.deepEqual(renames(renamed.calls), ['Mémoire rendu']);
    });

    await t.test('draining the queue does not write the queue at every window', async () => {
        // This is what makes a day offline catchable up: between two submissions one does have
        // to write that the window has gone — otherwise it would go again — but what is written
        // is a cursor, not the queue. With the queue, catching up on 5000 windows rewrote a
        // 3 MB array five thousand times.
        const queue = [window_(), window_(), window_(), window_()];
        const { internals, storage } = worker({ stored: { queue, engineIds: { 'AbC': 'engine-1' } } });

        await internals.drain();

        assert.equal(storage.read('queue').length, 0);
        assert.equal(storage.read('queueSent'), 0);
        // One write of the queue to empty it at the end, and not one per window.
        assert.equal(storage.writes('queue'), 1);
        assert.equal(storage.writes('queueSent'), queue.length + 1);
    });

    await t.test('what has gone does not go again after a failure', async () => {
        // The cursor moves on before the next submission: a cut in the middle of a catch-up
        // leaves behind exactly what has not gone through yet.
        let sent = 0;
        const { internals, storage, calls } = worker({
            stored: { queue: [window_(), window_(), window_()], engineIds: { 'AbC': 'engine-1' } },
            metrics: () => (++sent === 3 ? Promise.reject(new TypeError('network')) : json(null)),
        });

        await internals.drain();
        assert.equal(storage.read('queueSent'), 2, 'two windows went through');
        assert.equal(storage.read('status').state, 'offline');

        await internals.drain();
        // The catch-up resends only the third: the engine never saw the first two twice.
        assert.equal(metricsOf(calls).length, 4);
        assert.equal(storage.read('queue').length, 0);
    });

    await t.test('a refused token says so, and is not taken for a network failure', async () => {
        const { internals, storage } = worker({
            stored: { queue: [window_()], engineIds: { 'AbC': 'engine-1' } },
            metrics: () => json({ error: 'invalid token' }, { status: 401 }),
        });

        await internals.drain();

        assert.equal(storage.read('status').state, 'auth_error');
        assert.equal(storage.read('queue').length, 1, 'the window stays: the token may come back');
    });

    await t.test('an engine without a token sends nothing out', async () => {
        const { internals, storage, calls } = worker({ stored: { config: { engineUrl: 'https://engine.test' } } });

        await internals.drain();

        assert.equal(storage.read('status').state, 'unconfigured');
        assert.deepEqual(calls, []);
    });
});

test('`offline` describes the window, not the queue', async (t) => {
    await t.test('it is set when queueing, from our own last attempt', async () => {
        // Never navigator.onLine: a captive portal answers the link layer and never the engine,
        // and two of the four agents do not have that API anyway.
        const { internals, storage } = worker({ stored: { status: { state: 'offline' } }, down: true });

        await internals.enqueue(window_());

        assert.equal(storage.read('queue')[0].offline, true);
    });

    await t.test('a window written while the engine was answering goes out saying nothing', async () => {
        // Even if it then waits for hours: it is not the queue it describes.
        const { internals, storage } = worker({ stored: { status: { state: 'synced' } }, down: true });

        await internals.enqueue(window_());

        assert.equal(storage.read('queue')[0].offline, undefined);
    });

    // `offline` says the window waited for want of a network. An engine that answered with an
    // error was reached: what queues behind that answer waited for another reason, says
    // nothing, and therefore leaves one window per request — a batch holding a window that is
    // not `offline` is one the engine flags.
    await t.test('an engine that answers an error was reached: what queues behind it is not stamped', async () => {
        const { internals, storage, calls } = worker({
            stored: paired([window_(0)]),
            metrics: () => json({ error: 'boom' }, { status: 500 }),
        });

        await internals.drain();
        assert.equal(storage.read('status').state, 'offline');
        assert.equal(storage.read('status').reached, true);
        await internals.enqueue(window_(1));

        assert.equal(storage.read('queue')[1].offline, undefined);
        assert.equal(metricsOf(calls).length, 1);
    });

    await t.test('an engine that did not answer was not: what queues behind it is', async () => {
        const { internals, storage } = worker({ stored: paired([window_(0)]), down: true });

        await internals.drain();
        assert.equal(storage.read('status').reached, false);
        await internals.enqueue(window_(1));

        assert.equal(storage.read('queue')[1].offline, true);
    });
});

test('the passed deadline', async (t) => {
    await t.test('a refused rename is held as synced', async () => {
        // The copy is frozen: that rename will not go through. Retrying it every minute would
        // turn the sending state red for something nobody has a hand on.
        const { internals, storage, calls } = worker({
            stored: {
                engineIds: { 'AbC': 'engine-1' },
                titles: { 'AbC': 'Mémoire rendu' },
                syncedTitles: { 'AbC': 'Mémoire' },
            },
            routes: (url, init) => (init.method === 'PUT'
                ? json({ code: 'deadline_passed', error: "this assignment's deadline has passed" }, { status: 403 })
                : null),
        });

        await internals.drain();

        assert.equal(storage.read('status').state, 'synced');
        assert.equal(storage.read('syncedTitles')['AbC'], 'Mémoire rendu');
        calls.length = 0;
        await internals.drain();
        assert.deepEqual(calls, [], 'nothing is retried');
    });
});

test('only a 401 the engine wrote ends the session', async () => {
    for (const [answer, state] of [[() => html(401), 'offline'], [() => json({ code: 'unauthenticated', error: 'no' }, { status: 401 }), 'auth_error']]) {
        const { internals, storage } = worker({ stored: paired([window_(0)]), metrics: answer });
        await internals.drain();
        assert.equal(storage.read('status').state, state);
        assert.equal(storage.read('queue').length, 1, 'the window waits');
    }
});

test('a document its author closed', async (t) => {
    const closed = () => json({ code: 'document_closed', error: 'the document is closed' }, { status: 409 });
    const TWO = { 'AbC': 'engine-1', 'DeF': 'engine-2' };
    const page = { id: EXTENSION_ID, url: 'https://docs.google.com/document/d/AbC/edit', tab: { id: 7 } };

    await t.test('drops all that waits for it at the first refusal, and nothing of the others', async () => {
        const { internals, storage, calls } = worker({
            stored: paired([
                { ...window_(0), offline: true }, { ...window_(1), offline: true },
                { ...window_(0), documentId: 'DeF', session: 'Zk81mQ4tXcVb2nL0pRs7Aw' }, window_(2),
            ], { engineIds: TWO }),
            routes: (url) => (url.endsWith('/engine-1/metrics') ? closed() : null),
        });
        await internals.drain();
        assert.deepEqual(metricsOf(calls).map((c) => c.url.split('/').at(-2)), ['engine-1', 'engine-2']);
        assert.equal(storage.read('queue').length, 0);
        assert.equal(storage.read('status').state, 'synced');
        assert.deepEqual({ ...storage.read('closed') }, { 'AbC': 'engine-1' });
        // Nothing went wrong: no window is counted as rejected.
        assert.deepEqual(Object.keys(storage.read('telemetry') || {}).filter((word) => word.startsWith('window.')), []);
        calls.length = 0;
        await internals.enqueue(window_(3));
        await internals.drain();
        assert.deepEqual(calls, [], 'nothing is queued for it again, nor retried');
    });

    await t.test('a page that is not the engine\'s closes nothing', async () => {
        const { internals, storage } = worker({ stored: paired([window_(0)]), metrics: () => html(409) });
        await internals.drain();
        assert.equal(storage.read('closed'), undefined);
        assert.equal(storage.read('queue').length, 1);
    });

    await t.test('its page, and no other, is told to stop', async () => {
        const { storage, onMessage, told } = worker({ stored: paired([], { signedIn: true }), tabs: [7, 8], metrics: closed });
        onMessage.fn({ type: 'CERTIMENS_METRICS', reason: 'idle', ...window_(0) }, page);
        await settle();
        const stops = () => told.filter(({ message }) => message.type === 'CERTIMENS_DOC_CLOSED' && message.closed).map((sent) => [sent.tabId, sent.message.documentId]);
        assert.deepEqual(stops(), [[7, 'AbC']]);
        assert.equal(storage.read('queue').length, 0);
        // Opened again later: told as it opens, before anything is measured.
        onMessage.fn({ type: 'CERTIMENS_DOC_OPENED', documentId: 'AbC' }, page);
        await settle();
        assert.equal(stops().length, 2);
    });

    await t.test('a read that says it is closed ends it too, until the document is deleted', async () => {
        let file = json({ id: 'engine-1', name: 'Mémoire', closed_at: '2026-12-20T10:00:00Z' });
        const { internals, storage, told } = worker({
            stored: paired([window_(0)]),
            routes: (url, init) => (url.endsWith('/documents/engine-1') && init.method === 'GET' ? file : null),
        });
        await internals.REQUESTS.CERTIMENS_DOC_INFO({ documentId: 'AbC', tabId: 7 });
        assert.deepEqual({ ...storage.read('closed') }, { 'AbC': 'engine-1' });
        assert.equal(storage.read('queue').length, 0);
        file = json({ error: 'gone' }, { status: 404 });
        await internals.REQUESTS.CERTIMENS_DOC_INFO({ documentId: 'AbC', tabId: 7 });
        assert.deepEqual({ ...storage.read('closed') }, {});
        // The page the popup was opened on hears both.
        assert.deepEqual(told.map(({ tabId, message }) => [tabId, message.documentId, message.closed]),
            [[7, 'AbC', true], [7, 'AbC', false]]);
    });
});

test('a timed exam whose time is over', async (t) => {
    await t.test('is reworded like a passed deadline, and counted as a refusal', async () => {
        const { internals, storage } = worker({ sessionStored: STARTED,
            routes: (url, init) => (init.method === 'PUT'
                ? json({ code: 'exam_time_over', error: 'the exam time is over' }, { status: 403 }) : null) });
        await assert.rejects(() => internals.REQUESTS.CERTIMENS_SUBMIT_FILE({ engineId: 'engine-1', assignmentId: 'a-1' }),
            (err) => err.status === 403 && err.message === 'error.examTimeOver' && err.code === 'exam_time_over');
        assert.deepEqual(counters(storage), { 'error.rejected': 1 });
    });

    await t.test('a refused rename is held as synced, as after a deadline', async () => {
        const { internals, storage } = worker({
            stored: { engineIds: { 'AbC': 'engine-1' }, titles: { 'AbC': 'Examen' }, syncedTitles: { 'AbC': 'Brouillon' } },
            routes: (url, init) => (init.method === 'PUT'
                ? json({ code: 'exam_time_over', error: 'the exam time is over' }, { status: 403 }) : null),
        });
        await internals.drain();
        assert.equal(storage.read('status').state, 'synced');
        assert.equal(storage.read('syncedTitles')['AbC'], 'Examen');
    });
});

// The three states of a sitting that hold an exam copy without closing it. Each is a 403 on a
// write — a name, a link, the copy's bytes — and none is a failure of the agent's.
test('an exam that holds a copy: locked, paused, not started', async (t) => {
    const HOLDS = [
        ['exam_locked', 'error.examLocked'], ['exam_paused', 'error.examPaused'], ['exam_not_started', 'error.examNotStarted'],
    ];
    const refusing = (code) => (url, init) => (init.method === 'PUT' ? json({ code, error: 'refused in English' }, { status: 403 }) : null);

    for (const [code, key] of HOLDS) {
        await t.test(`${code}: said in the agent's words, and not counted as a refusal`, async () => {
            const { internals, storage } = worker({ sessionStored: STARTED, routes: refusing(code) });
            await assert.rejects(() => internals.REQUESTS.CERTIMENS_SUBMIT_FILE({ engineId: 'engine-1', assignmentId: 'a-1' }),
                (err) => err.status === 403 && err.message === key && err.code === code);
            assert.equal(counters(storage)['error.rejected'], undefined);
        });

        await t.test(`${code}: a refused rename is not asked again at every drain`, async () => {
            const { internals, storage, calls } = worker({
                stored: { engineIds: { 'AbC': 'engine-1' }, titles: { 'AbC': 'Examen' }, syncedTitles: { 'AbC': 'Brouillon' } },
                routes: refusing(code),
            });
            await internals.drain();
            await internals.drain();
            await internals.drain();
            assert.equal(calls.filter((call) => call.method === 'PUT').length, 1);
            assert.equal(storage.read('status').state, 'synced');
            assert.equal(counters(storage)['error.rejected'], undefined);
        });
    }
});

test('pairing', async (t) => {
    await t.test('asks for no password and keeps the token returned', async () => {
        const { internals, storage, calls } = worker({ stored: { config: { engineUrl: 'https://engine.test' } } });

        const pairing = await internals.startPairing('https://engine.test');
        assert.equal(pairing.userCode, 'CDFH-JKMN');
        await internals.adoptToken(pairing.engineUrl, 'api-token');

        assert.equal(storage.read('config').token, 'api-token');
        assert.equal(storage.read('config').tokenId, 'tok-1');
        assert.ok(!calls.some((call) => call.body && 'password' in call.body));
    });

    await t.test('as long as nobody has confirmed, it answers "not yet" rather than an error', async () => {
        const { internals } = worker({
            routes: (url) => (url.endsWith('/api/auth/device/token')
                ? json({ code: 'device_authorization_pending', error: 'not yet' }, { status: 400 })
                : null),
        });

        const pairing = await internals.startPairing('https://engine.test');

        assert.equal(await internals.pollPairing(pairing), null);
    });

    await t.test('polled too often, it waits instead of giving up', async () => {
        // A 429 comes from the rate limiter, not from the exchange: a whole institution behind
        // the same exit hits it. Reading it as a failure would drop a code its owner is about
        // to confirm.
        const { internals } = worker({
            routes: (url) => (url.endsWith('/api/auth/device/token')
                ? json({ error: 'too many requests' }, { status: 429 })
                : null),
        });

        const pairing = await internals.startPairing('https://engine.test');

        assert.equal(await internals.pollPairing(pairing), null);
    });

    await t.test('a refused pairing is told in the student\'s language', async () => {
        // The engine only answers in English. This is the one moment the student is waiting in
        // front of a screen: the sentence they read must say what happened.
        const { internals } = worker({
            routes: (url) => (url.endsWith('/api/auth/device/token')
                ? json({ code: 'device_denied', error: 'this authorization was refused' }, { status: 401 })
                : null),
        });

        const pairing = await internals.startPairing('https://engine.test');

        await assert.rejects(() => internals.pollPairing(pairing), (err) => err.message === 'pair.denied');
    });

    // The student signs in on the page this link opens: it stays on the engine they chose.
    await t.test('the link to open is kept only on the engine\'s own origin', async () => {
        for (const [given, kept] of [
            ['https://engine.test/device?code=CDFH-JKMN', 'https://engine.test/device?code=CDFH-JKMN'],
            ['https://elsewhere.example/device', 'https://engine.test/device'],
            ['http://engine.test/device', 'https://engine.test/device'],
            ['https://engine.test:8443/device', 'https://engine.test/device'],
            ['javascript:alert(1)', 'https://engine.test/device'],
            [undefined, 'https://engine.test/device'],
        ]) {
            const { internals } = worker({
                routes: (url) => (url.endsWith('/api/auth/device')
                    ? json({ device_code: 'device-1', user_code: 'CDFH-JKMN', verification_uri: given, verification_uri_complete: given, expires_in: 600 })
                    : null),
            });
            const pairing = await internals.startPairing('https://engine.test');
            assert.equal(pairing.verificationUri, kept, String(given));
            assert.equal(pairing.verificationUriComplete, kept, String(given));
        }
    });

    // What a portal answers in the engine's place: a 2xx with no JSON, or JSON that is not a
    // pairing. It used to throw a TypeError whose text reached the student.
    await t.test('a 2xx that is not a pairing is a call that reached nobody', async () => {
        for (const answer of [new Response('ok', { status: 200, headers: { 'Content-Type': 'text/plain' } }), json({}), json([])]) {
            const { internals } = worker({ routes: (url) => (url.endsWith('/api/auth/device') ? answer : null) });
            await assert.rejects(() => internals.startPairing('https://engine.test'),
                (err) => err.code === 'not_json' && err.message === 'error.networkError');
        }
        for (const make of [() => new Response('ok', { status: 200, headers: { 'Content-Type': 'text/plain' } }), () => json({}), () => json({ token: 7 })]) {
            const { internals } = worker({ routes: (url) => (url.endsWith('/api/auth/device/token') ? make() : null) });
            const pairing = await internals.startPairing('https://engine.test');
            await assert.rejects(() => internals.pollPairing(pairing), (err) => err.code === 'not_json');
        }
    });
});

test('the sites the student adds', async (t) => {
    // No manifest can name every institution's Moodle, and asking for `https://*/*` up front
    // would amount to asking everyone for the whole web to serve a few. The address is
    // therefore added from the options page, which carries the gesture the browser demands for
    // the permission; here, all that is left is registering the script.
    const MOODLE = 'https://moodle.mon-etablissement.fr/*';

    await t.test('a site added gets the content script registered', async () => {
        const { internals, registered, storage } = worker();

        await internals.setSites([MOODLE]);

        assert.deepEqual(storage.read('sites'), [MOODLE]);
        assert.equal(registered.length, 1);
        // Spread: these arrays are born in the isolated context, and `deepEqual` compares
        // prototypes too.
        assert.deepEqual([...registered[0].matches], [MOODLE]);
        assert.deepEqual([...registered[0].js], ['content.js']);
        // Not all frames: the rich editors of Moodle and Canvas put their body in a
        // same-origin iframe, which the sensor attaches itself to. Injecting there too would
        // put two sensors on the same keystrokes.
        assert.equal(registered[0].allFrames, false);
        assert.equal(registered[0].persistAcrossSessions, true);
    });

    await t.test('a site removed leaves none behind', async () => {
        const { internals, registered } = worker({ stored: { sites: [MOODLE] } });

        await internals.setSites([]);

        assert.deepEqual(registered, []);
    });

    await t.test('a permission revoked in the browser leaves no script', async () => {
        // The address stays in the list — the student did not remove it — but nothing must run
        // where the browser no longer lets us go.
        const { internals, registered } = worker({ stored: { sites: [MOODLE] }, granted: () => false });

        await internals.syncSiteScripts();

        assert.deepEqual(registered, []);
    });

    await t.test('reconciling twice does not register twice', async () => {
        // The registration survives a restart: every startup reconciles, it does not install.
        const { internals, registered } = worker({ stored: { sites: [MOODLE] } });

        await internals.syncSiteScripts();
        await internals.syncSiteScripts();

        assert.equal(registered.length, 1);
    });

    await t.test('a browser without dynamic registration does not break', async () => {
        const { internals, storage } = worker({ scripting: false });

        await internals.setSites([MOODLE]);

        assert.deepEqual(storage.read('sites'), [MOODLE]);
    });
});

test('the sites the institution proposes', async (t) => {
    // A third source, beside the editors the manifest names and the addresses the student
    // types: the institution tells the engine where its students write, and the agent reads
    // that list. It **proposes**; it grants nothing.
    //
    // It travels inside `/api/auth/me` and not on a route of its own: an agent knows an
    // account, never a school. It therefore costs no call — every `me` the agent already makes
    // refreshes it on the way.
    const MOODLE = 'https://moodle.mon-etablissement.fr/*';

    const withSites = (writing_sites) => (url) => (url.endsWith('/api/auth/me')
        ? json({ email: 'a@b.fr', display_name: 'A B', language: 'fr', writing_sites })
        : null);

    await t.test('it arrives with the account, and it is kept', async () => {
        const { internals, storage, calls } = worker({
            routes: withSites(['https://moodle.mon-etablissement.fr']),
        });

        await internals.refreshProposedSites(true);

        // Kept as the pattern that will be asked of the browser, not as the raw origin.
        assert.deepEqual([...storage.read('proposedSites').sites], [MOODLE]);
        // And no route of its own: a single call, the one the agent already made.
        assert.deepEqual(calls.map((c) => c.url.replace('https://engine.test', '')), ['/api/auth/me']);
    });

    await t.test('an engine too old to carry it proposes nothing, and says nothing', async () => {
        // Adding a field is a piece of work on the engine's side, and a published agent meets
        // engines older than itself: the absence reads as "this school proposes nothing", not
        // as a failure.
        const { internals, storage } = worker();

        await internals.refreshProposedSites(true);

        assert.deepEqual([...storage.read('proposedSites').sites], []);
        assert.equal(storage.read('status'), undefined, 'this is not a sending failure');
    });

    await t.test('a list that is not a list proposes nothing, and stops no pairing', async () => {
        // The field comes from a server. Anything truthy that is not an array threw on the
        // way to being read, in the one call that ends a pairing: the token was never stored.
        for (const writing_sites of ['https://moodle.mon-etablissement.fr', { 0: 'https://moodle.mon-etablissement.fr', length: 1 }, 42]) {
            const { internals, storage } = worker({
                stored: { config: { engineUrl: 'https://engine.test' } },
                routes: withSites(writing_sites),
            });

            const me = await internals.adoptToken('https://engine.test', 'api-token');

            assert.equal(me.email, 'a@b.fr');
            assert.deepEqual([...storage.read('proposedSites').sites], []);
            assert.equal(storage.read('config').token, 'api-token');
        }
    });

    await t.test('a failed read keeps what the institution proposed yesterday', async () => {
        const { internals, storage } = worker({
            stored: { proposedSites: { sites: [MOODLE], at: 0 } },
            down: true,
        });

        await internals.refreshProposedSites(true);

        assert.deepEqual([...storage.read('proposedSites').sites], [MOODLE],
            'a school\'s addresses do not vanish because the network did');
    });

    await t.test('what the agent cannot ask for is not proposed', async () => {
        // The list comes from a server. A `https://*/*` or a `javascript:` in it would ask the
        // student for something they would not read in the permission dialog.
        const { internals, storage } = worker({
            routes: withSites([
                'https://moodle.mon-etablissement.fr',
                'http://moodle.mon-etablissement.fr',
                'https://*.mon-etablissement.fr',
                'javascript:alert(1)',
                'not an address',
            ]),
        });

        await internals.refreshProposedSites(true);

        assert.deepEqual([...storage.read('proposedSites').sites], [MOODLE]);
    });

    await t.test('an address already added is no longer a proposal', async () => {
        const { internals, storage } = worker({
            stored: {
                sites: [MOODLE],
                proposedSites: { sites: [MOODLE, 'https://wiki.mon-etablissement.fr/*'], at: Date.now() },
            },
        });

        const res = await internals.REQUESTS.CERTIMENS_SITES();

        assert.deepEqual([...res.sites], [MOODLE], 'it is the student\'s now');
        assert.deepEqual([...res.proposed], ['https://wiki.mon-etablissement.fr/*']);
        assert.equal(storage.read('sites').length, 1);
    });

    await t.test('proposing registers no script: nobody has granted anything yet', async () => {
        // That is the whole rule. `chrome.permissions.request` obeys a gesture alone, which a
        // service worker does not have and a server never will: only the options page, on the
        // student's click, turns a proposal into a measured site.
        const { internals, registered } = worker({
            routes: withSites(['https://moodle.mon-etablissement.fr']),
        });

        await internals.refreshProposedSites(true);
        await internals.syncSiteScripts();

        assert.equal(registered.length, 0);
    });

    await t.test('every `me` refreshes it on the way, not just the daily re-read', async () => {
        // It travels with the account: a pairing, a list of assignments or the "test" button
        // bring it up to date without one more call.
        const { internals, storage } = worker({
            routes: withSites(['https://moodle.mon-etablissement.fr']),
        });

        await internals.adoptToken('https://engine.test', 'a-new-token');

        assert.deepEqual([...storage.read('proposedSites').sites], [MOODLE]);
    });

    await t.test('and changing account does not inherit the previous school', async () => {
        // The incoming account carries its own list, empty or not — that is what keeps the
        // school one was connected to a minute ago from showing through.
        const { internals, storage } = worker({
            stored: { proposedSites: { sites: ['https://former.fr/*'], at: Date.now() } },
            routes: withSites([]),
        });

        await internals.adoptToken('https://engine.test', 'a-new-token');

        assert.deepEqual([...storage.read('proposedSites').sites], []);
    });
});

// --- WHERE THE TOKEN MAY TRAVEL ---

test('the addresses an engine may be reached at', async (t) => {
    await t.test('https anywhere, http only where the request cannot leave the building', () => {
        const { internals } = worker();
        for (const url of ALLOWED) assert.equal(internals.engineUrlAllowed(url), true, url);
        for (const url of REFUSED) assert.equal(internals.engineUrlAllowed(url), false, url);
    });

    // The pages refuse it first and with a sentence on screen. This is the floor under them:
    // the retry alarm finishing a pairing, and a drain against an address stored before the
    // rule existed, meet no other check.
    await t.test('and the worker refuses to call one of the others', async () => {
        const { internals, calls } = worker();

        await assert.rejects(() => internals.startPairing('http://engine.example.fr'),
            (err) => err.code === 'engine_url_refused');
        assert.deepEqual(calls, [], 'nothing left the machine');
    });

    await t.test('including one already in the configuration', async () => {
        // An address that was accepted before this rule, or written by something else: the
        // queue must stop rather than keep pushing in the clear.
        const { internals, storage, calls } = worker({
            stored: { config: { engineUrl: 'http://engine.example.fr', token: 'a-token' },
                      queue: [window_()], queueSent: 0 },
        });

        await internals.drain();

        assert.deepEqual(calls, []);
        assert.equal(storage.read('status').state, 'offline');
        assert.equal(storage.read('queueSent'), 0, 'the window is still waiting');
    });

    // A pairing opened against another address is the one message that moves the account: the
    // engine answering it hands out the token this agent then keeps.
    await t.test('and a page cannot open a pairing against one', async () => {
        const { internals, calls } = worker();
        const answer = await new Promise((resolve) => {
            Promise.resolve(internals.REQUESTS.CERTIMENS_PAIR_START({ engineUrl: 'http://engine.example.fr' }))
                .then(() => resolve({ ok: true }), (err) => resolve({ ok: false, code: err.code }));
        });

        assert.deepEqual(answer, { ok: false, code: 'engine_url_refused' });
        assert.deepEqual(calls, []);
    });
});

// --- THE WORKER'S FRONT DOOR ---

test("the worker's front door", async (t) => {
    // Everything the worker can be asked arrives through one listener, and two very different
    // callers use it: this agent's own windows, and the sensor — which runs in whatever page
    // the student added, so potentially anywhere. Nothing on the web reaches either today; the
    // point is that the distinction is made once here rather than assumed in fourteen handlers.
    const PAGE = 'https://moodle.univ-exemple.fr/mod/assign/view.php?id=7';

    function send(internals, onMessage, message, sender) {
        return new Promise((resolve) => {
            const answered = onMessage.fn(message, sender, resolve);
            // `false` means the listener took no responsibility for answering: the message was
            // dropped. Nothing ever calls back, so the test must not wait for it.
            if (answered !== true) resolve(null);
        });
    }

    await t.test('a window of ours is answered', async () => {
        const { internals, onMessage } = worker();
        const answer = await send(internals, onMessage, { type: 'CERTIMENS_STATUS' },
            { id: EXTENSION_ID, url: EXTENSION_ORIGIN + 'popup.html' });
        assert.equal(answer.ok, true);
    });

    // The options page is a tab by declaration (`open_in_tab`), and the popup is one whenever
    // it is opened by address: read as "comes from a tab, so it is the sensor", both would be
    // refused — and the popup would render empty, which is exactly what a real Chromium said.
    await t.test('including one opened as a tab, which our own pages are', async () => {
        const { internals, onMessage } = worker();
        const answer = await send(internals, onMessage, { type: 'CERTIMENS_STATUS' },
            { id: EXTENSION_ID, url: EXTENSION_ORIGIN + 'options.html', tab: { id: 4, windowId: 1 } });
        assert.equal(answer.ok, true);
    });

    await t.test('the sensor may announce what it measures', async () => {
        const { internals, onMessage, storage } = worker();
        await send(internals, onMessage,
            { type: 'CERTIMENS_DOC_TITLE', documentId: 'site:moodle.univ-exemple.fr/mod/assign/view.php?id=7', documentName: 'Dissertation' },
            { id: EXTENSION_ID, url: PAGE, tab: { id: 4, windowId: 1 } });
        await internals.drain();
        assert.equal(storage.read('titles')['site:moodle.univ-exemple.fr/mod/assign/view.php?id=7'], 'Dissertation');
    });

    // A sensor runs in a page, and a page the student added may be any page: what it names is
    // held to the address it speaks from, or a renderer taken over there could write into — and
    // rename — the document open in the next tab.
    await t.test('but only the document of its own page', async () => {
        const { internals, onMessage, storage } = worker({ stored: paired([]) });
        const fromMoodle = { id: EXTENSION_ID, url: PAGE, tab: { id: 4, windowId: 1 } };
        for (const documentId of ['AbC', 'word:https://x/wopi/files/1', 'overleaf:abc123', 'site:other.example/x', 'site:moodle.univ-exemple.fr.evil.example/x']) {
            await send(internals, onMessage, { type: 'CERTIMENS_DOC_TITLE', documentId, documentName: 'Forged' }, fromMoodle);
            await send(internals, onMessage, { type: 'CERTIMENS_METRICS', reason: 'idle', ...window_(0), documentId }, fromMoodle);
        }
        await internals.drain();
        assert.deepEqual(storage.read('titles') || {}, {});
        assert.deepEqual(storage.read('queue') || [], []);
    });

    await t.test('each editor names its own kind of document, and no other', () => {
        const { internals } = worker();
        const from = (url) => ({ id: EXTENSION_ID, url });
        assert.equal(internals.ownDocument(from('https://docs.google.com/document/d/AbC/edit'), 'AbC'), true);
        assert.equal(internals.ownDocument(from('https://docs.google.com/document/d/AbC/edit'), 'site:docs.google.com/x'), false);
        assert.equal(internals.ownDocument(from('https://euc-word-edit.officeapps.live.com/we/wordeditorframe.aspx'), 'word:https://x/1'), true);
        assert.equal(internals.ownDocument(from('https://euc-word-edit.officeapps.live.com/we/wordeditorframe.aspx'), 'AbC'), false);
        assert.equal(internals.ownDocument(from('https://www.overleaf.com/project/abc'), 'overleaf:abc'), true);
        assert.equal(internals.ownDocument(from('https://www.overleaf.com/project/abc'), 'word:x'), false);
        assert.equal(internals.ownDocument(from('http://wiki.univ-exemple.fr/devoir'), 'site:wiki.univ-exemple.fr/devoir'), true);
        assert.equal(internals.ownDocument(from(''), 'AbC'), false);
        assert.equal(internals.ownDocument(from('https://docs.google.com/document/d/AbC/edit'), undefined), false);
    });

    // The one thing a sensor cannot read for itself: Google redirects the export to
    // googleusercontent.com, which the page's own CORS will not follow.
    await t.test('and ask for the volume of a Google Doc, which it cannot read itself', async () => {
        const { internals, onMessage } = worker({ routes: () => null });
        const answer = await send(internals, onMessage,
            { type: 'CERTIMENS_GDOCS_VOLUME', documentId: 'AbC-123' },
            { id: EXTENSION_ID, url: PAGE, tab: { id: 4, windowId: 1 } });
        assert.ok(answer, 'the request is taken');
    });

    // The rest belongs to a window the student is looking at. `CERTIMENS_PAIR_START` most of
    // all: a pairing opened against another address, answered by a token, moves the account
    // and everything measured with it.
    await t.test('but it cannot open a pairing, end one, or send the copy', async () => {
        for (const type of ['CERTIMENS_PAIR_START', 'CERTIMENS_LOGOUT', 'CERTIMENS_UPLOAD_DOCX',
            'CERTIMENS_ADD_SITE', 'CERTIMENS_STATUS']) {
            const { internals, onMessage, calls } = worker();
            const answer = await send(internals, onMessage, { type, engineUrl: 'https://ailleurs.test' },
                { id: EXTENSION_ID, url: PAGE, tab: { id: 4, windowId: 1 } });
            assert.equal(answer, null, type + ' is dropped');
            assert.deepEqual(calls, [], type + ' reached no engine');
        }
    });

    await t.test('and nothing wearing another extension id is read at all', async () => {
        const { internals, onMessage } = worker();
        const answer = await send(internals, onMessage, { type: 'CERTIMENS_STATUS' },
            { id: 'another-extension', url: 'chrome-extension://another-extension/page.html' });
        assert.equal(answer, null);
    });
});

// The token, a pairing's device code and the queue live in `chrome.storage.local`, which every
// content script reads by default — including the one on an address the student added, which
// may be any page. Where the browser allows it, the worker closes the area to them and hands the
// sensor the three booleans it starts from, and the changes to its four keys, itself.
test('the token is out of the content scripts\' reach', async (t) => {
    const PAGE = 'http://wiki.univ-exemple.fr/devoir';
    const SENSOR = { id: EXTENSION_ID, url: PAGE, tab: { id: 4, windowId: 1 } };
    const turn = () => new Promise((done) => setImmediate(done));
    const ask = (onMessage, message, sender) => new Promise((resolve) => {
        if (onMessage.fn(message, sender, resolve) !== true) resolve(null);
    });

    await t.test('the area is closed to everything but the extension, at every start', async () => {
        const { levels } = worker({ accessLevel: 'granted' });
        await turn();
        assert.deepEqual(levels, ['TRUSTED_CONTEXTS']);
    });

    await t.test('the sensor is answered three booleans and a number, and no credential', async () => {
        const { onMessage } = worker({
            accessLevel: 'granted',
            stored: { paused: false, signedIn: true, debug: 1, pairing: { deviceCode: 'device-1', token: 'pending-token' } },
        });
        const answer = await ask(onMessage, { type: 'CERTIMENS_SENSOR_STATE' }, SENSOR);
        assert.deepEqual({ ...answer }, { ok: true, debug: true, paused: false, signedIn: true, accountEpoch: 0 });
        assert.ok(!JSON.stringify(answer).includes('token'), 'a credential reached the sensor');
    });

    await t.test('a change to its keys reaches every tab, and nothing else does', async () => {
        const { onChanged, told } = worker({ accessLevel: 'granted', tabs: [4, 9] });
        await turn();
        // A sign-out writes the session flag and the configuration in one go: only the flag
        // may leave the worker.
        onChanged.fn({
            signedIn: { oldValue: true, newValue: false },
            config: { oldValue: { token: 'api-token' }, newValue: { engineUrl: 'https://engine.test' } },
        }, 'local');
        await turn();
        assert.deepEqual(told.map(({ tabId }) => tabId), [4, 9]);
        for (const { message } of told) {
            assert.deepEqual(JSON.parse(JSON.stringify(message)),
                { type: 'CERTIMENS_SENSOR_STATE', changes: { signedIn: { newValue: false } } });
        }
        told.length = 0;
        onChanged.fn({ queue: { newValue: [] }, config: { newValue: { token: 'other' } } }, 'local');
        onChanged.fn({ prompted: { newValue: ['site:x'] } }, 'session');
        await turn();
        assert.deepEqual(told, [], 'a change the sensors do not follow was broadcast');
    });

    for (const [name, accessLevel] of [['without setAccessLevel (Firefox)', undefined], ['where it is refused', 'refused']]) {
        await t.test(`${name}, nothing changes: the sensors read the area themselves`, async () => {
            const { onChanged, told } = worker({ accessLevel, tabs: [4] });
            await turn();
            onChanged.fn({ paused: { newValue: true } }, 'local');
            await turn();
            assert.deepEqual(told, [], 'the change was sent twice');
        });
    }
});

// --- THE MEASUREMENT BODY ---
//
// There is one body (docs/moteur.md, "Le corps de mesure"). The cases are those of the three
// other agents' suites: what is held here is a body, byte for byte.
const quiet = async (run) => {
    const warn = console.warn;
    console.warn = () => {};
    try {
        await run();
    } finally {
        console.warn = warn;
    }
};

const FROM_A_PAGE = { id: EXTENSION_ID, url: 'https://docs.google.com/document/d/AbC/edit', tab: { id: 1 } };

test('the measurement body', async (t) => {
    await t.test('a live window: the envelope, key for key, in one line', async () => {
        const { internals, calls } = worker({ stored: paired([sealed(12)]) });

        await internals.drain();

        const [call] = metricsOf(calls);
        const sent = call.body.sent;
        assert.ok(Number.isInteger(sent), 'milliseconds since the epoch, as a whole number');
        assert.equal(call.raw, '{"session":"p3Vq0hJmR2aXw9LkT1yZ5g","sent":' + sent + ',"windows":[{'
            + '"seq":12,"at":' + (AT + 60000) + ',"mono":61000,"ms":2000,"why":"idle","active":1800,'
            + '"runs":[["type",5,1800]],'
            + '"counts":{"corrections":0,"reformulations":0,"revisions":0,"jumps":0,"exits":0,"back_keys":0,"back_chars":0},'
            + '"flight":{"med":140,"mad":12.5,"bins":[0,0,0,0,0,1,2,1]},'
            + '"dwell":{"bins":[0,0,0,1,3,1],"rollover":1},'
            + '"sum":{"keys":65,"chars":0,"pastes":0}}]}');
        assert.ok(!call.raw.includes('\n'), 'the body is never indented');
    });

    await t.test('`offline` between `why` and `active`, and `text` before `sum`', async () => {
        const item = sealed(3, { offline: true }, { text: { len: 1540, since: 1, at: 1180, cut: 40, add: 360, kept: 32 } });
        const { internals, calls } = worker({ stored: paired([item]) });

        await internals.drain();

        const [sent] = metricsOf(calls)[0].body.windows;
        assert.deepEqual(Object.keys(sent),
            ['seq', 'at', 'mono', 'ms', 'why', 'offline', 'active', 'runs', 'counts', 'flight', 'dwell', 'text', 'sum']);
        assert.equal(sent.offline, true);
        assert.deepEqual(Object.keys(sent.text), ['len', 'since', 'at', 'cut', 'add', 'kept']);
    });

    await t.test('a block the window does not have is left out, never sent empty or null', async () => {
        const bare = sealed(0, {}, { flight: undefined, text: undefined, dwell: { bins: [], rollover: 0 } });
        const { internals, calls } = worker({ stored: paired([bare]) });

        await internals.drain();

        const call = metricsOf(calls)[0];
        assert.deepEqual(Object.keys(call.body.windows[0]),
            ['seq', 'at', 'mono', 'ms', 'why', 'active', 'runs', 'counts', 'dwell', 'sum']);
        assert.equal(call.raw.includes('null'), false);
        assert.equal(call.raw.includes('offline'), false, '`offline` only when it is true');
    });

    await t.test('the size of the text alone, when there is no reading to compare it with', async () => {
        const { internals } = worker();
        assert.deepEqual({ ...internals.toWindow(sealed(0, {}, { text: { len: 812 } })).text }, { len: 812 });
        // A span is whole or it is not sent: the engine refuses part of one.
        assert.deepEqual({ ...internals.toWindow(sealed(1, {}, { text: { len: 812, since: 0, at: 3 } })).text }, { len: 812 });
    });

    await t.test('a key the body does not know is not sent', async () => {
        // The vocabulary is closed and the engine refuses an unknown key: nothing a page added
        // to its message rides along into a request made with the student's token.
        const { internals } = worker();
        const item = sealed(0, {}, { counts: { corrections: 2, jumps: 1, invented: 9 }, extra: 'x' });
        const sent = internals.toWindow(item);
        assert.deepEqual({ ...sent.counts }, { corrections: 2, jumps: 1 }, 'and a count the sensor did not take stays absent');
        assert.equal('extra' in sent, false);
    });

    // The one count a page may or may not take: sent from where the removed text can be read,
    // absent from everywhere else — and never turned into a zero on the way.
    await t.test('`rewrites` leaves when the sensor took it, last, and stays absent otherwise', async () => {
        const { internals } = worker();
        const counts = { corrections: 0, reformulations: 0, revisions: 0, jumps: 0, exits: 0, back_keys: 0, back_chars: 0 };
        const without = internals.toWindow(reordered(sealed(0, {}, { counts })));
        assert.equal('rewrites' in without.counts, false);
        const taken = internals.toWindow(reordered(sealed(1, {}, { counts: { rewrites: 26, ...counts } })));
        assert.deepEqual(Object.keys(taken.counts),
            ['corrections', 'reformulations', 'revisions', 'jumps', 'exits', 'back_keys', 'back_chars', 'rewrites']);
        assert.equal(taken.counts.rewrites, 26);
        assert.equal(internals.toWindow(sealed(2, {}, { counts: { ...counts, rewrites: 0 } })).counts.rewrites, 0,
            'a zero is a measurement: nothing was rewritten');
    });

    // The queue is read back from storage, which hands its keys over in whatever order it
    // likes (see `reordered`): every level is laid out again, so a window that waited leaves
    // as the bytes it would have left as.
    await t.test('a window read back from the queue is the same bytes as a live one', async () => {
        const { internals } = worker();
        const item = sealed(4, {}, { text: { len: 30, since: 2, at: 10, cut: 1, add: 3 } });
        assert.equal(JSON.stringify(internals.toWindow(reordered(item))), JSON.stringify(internals.toWindow(item)));
        assert.deepEqual(Object.keys(internals.toWindow(reordered(item)).counts),
            ['corrections', 'reformulations', 'revisions', 'jumps', 'exits', 'back_keys', 'back_chars']);
    });

    await t.test('`sent` is this attempt\'s, and is kept nowhere', async () => {
        let attempts = 0;
        const { internals, storage, calls } = worker({
            stored: paired([sealed(0)]),
            metrics: () => (++attempts === 1 ? Promise.reject(new TypeError('network')) : json(null)),
        });

        await internals.drain();
        assert.equal(JSON.stringify(storage.read('queue')).includes('"sent"'), false);
        await internals.drain();

        const bodies = metricsOf(calls).map((call) => call.body);
        assert.equal(bodies.length, 2);
        assert.ok(bodies.every((body) => Number.isInteger(body.sent)), 'written on each attempt');
    });

    await t.test('the sensor\'s message becomes a window of the body', async () => {
        const { internals, onMessage, storage, calls } = worker({ stored: paired([]) });
        const { documentId, documentName, session, window } = sealed(7);
        onMessage.fn({ type: 'CERTIMENS_METRICS', documentId, documentName, reason: 'idle', session, window }, FROM_A_PAGE);
        await internals.drain();
        await internals.drain();

        const sent = metricsOf(calls).at(-1).body;
        assert.deepEqual(Object.keys(sent), ['session', 'sent', 'windows']);
        assert.equal(sent.windows[0].seq, 7);
        assert.equal('text' in sent.windows[0], false);
        assert.equal(storage.read('queue').length, 0);
    });

    // The message comes from a page. A session that is not one, a number that is not whole, a
    // window without runs: it is not a window of the body, and there is no other body for it
    // to leave in. It is dropped before it is queued.
    await t.test('a message that is not a window in full is dropped', async () => {
        for (const broken of [{ session: '../../admin' }, { session: 'court' }, { window: null },
            { block: { seq: -1 } }, { block: { seq: 1.5 } }, { block: { at: null } }, { block: { mono: -3 } },
            { block: { ms: undefined } }, { block: { why: undefined } }, { block: { why: 'pause' } },
            { block: { runs: [] } }, { block: { runs: undefined } }, { block: { counts: null } },
            { block: { sum: null } }, { block: { sum: { keys: 5 } } }, { block: { dwell: { rollover: 0 } } },
            { block: { text: { since: 0 } } }]) {
            const { internals, onMessage, storage, calls } = worker({ stored: paired([]) });
            const { documentId, documentName, session, window } = sealed(7, {}, broken.block);
            await quiet(async () => {
                onMessage.fn({ type: 'CERTIMENS_METRICS', documentId, documentName, session, window, ...broken, block: undefined },
                    FROM_A_PAGE);
                await internals.drain();
                await internals.drain();
            });

            assert.deepEqual(metricsOf(calls), [], JSON.stringify(broken));
            assert.equal(storage.read('queue').length, 0, JSON.stringify(broken));
        }
    });
});

test('live windows leave alone, a queue that waited leaves in batches', async (t) => {
    const waited = (seq, extra = {}) => sealed(seq, { offline: true, ...extra });
    const seqs = (calls) => metricsOf(calls).map((call) => call.body.windows.map((w) => w.seq));

    await t.test('two live windows are two requests', async () => {
        const { internals, calls } = worker({ stored: paired([sealed(0), sealed(1)]) });
        await internals.drain();
        assert.deepEqual(seqs(calls), [[0], [1]]);
    });

    await t.test('a queue caught up after an outage: 64 windows at most, in order, each flagged', async () => {
        const queue = Array.from({ length: 150 }, (_, seq) => waited(seq));
        const { internals, storage, calls } = worker({ stored: paired(queue) });

        await internals.drain();

        const batches = metricsOf(calls).map((call) => call.body.windows);
        assert.deepEqual(batches.map((batch) => batch.length), [64, 64, 22]);
        assert.deepEqual(batches.flat().map((w) => w.seq), queue.map((item) => item.window.seq));
        assert.ok(batches.flat().every((w) => w.offline === true));
        assert.equal(storage.read('queue').length, 0);
        // The cursor is still a number, written once per request and not once per window.
        assert.equal(storage.writes('queueSent'), 3 + 1);
    });

    await t.test('another session, or another document, is another request', async () => {
        const other = 'Zx9-other_session_id_0';
        const queue = [waited(0), waited(1), waited(0, { session: other }), waited(1, { session: other }),
            waited(2, { session: other, documentId: 'XyZ' })];
        const { internals, calls } = worker({ stored: paired(queue, { engineIds: { 'AbC': 'engine-1', 'XyZ': 'engine-2' } }) });

        await internals.drain();

        assert.deepEqual(metricsOf(calls).map((call) => [call.url.split('/').at(-2), call.body.session, call.body.windows.map((w) => w.seq)]),
            [['engine-1', SESSION, [0, 1]], ['engine-1', other, [0, 1]], ['engine-2', other, [2]]]);
    });

    await t.test('a number that does not go up starts another request', async () => {
        const { internals, calls } = worker({ stored: paired([waited(3), waited(4), waited(4), waited(2)]) });
        await internals.drain();
        assert.deepEqual(seqs(calls), [[3, 4], [4], [2]]);
    });

    await t.test('the window whose own send failed leaves alone: it was live', async () => {
        // `offline` is set when queueing, from the attempt before (see above): the window
        // that met the outage first carries no flag, and is not batched with those that do.
        const { internals, calls } = worker({ stored: paired([sealed(0), waited(1), waited(2)]) });
        await internals.drain();
        assert.deepEqual(seqs(calls), [[0], [1, 2]]);
    });

    await t.test('a window that is not `offline` ends a batch: every window of one is', async () => {
        // The engine flags a batch that holds a window which did not wait for the network.
        const { internals, calls } = worker({ stored: paired([waited(0), waited(1), sealed(2), waited(3), waited(4)]) });
        await internals.drain();
        assert.deepEqual(seqs(calls), [[0, 1], [2], [3, 4]]);
    });

    // There is one body. What an older build queued in another shape — a list of typed
    // measurements, a window with a period and counters — is not translated into it: it is
    // dropped where it stands, and the windows around it leave as they would have.
    await t.test('a queued entry in another shape is dropped, and blocks nothing', async () => {
        const typed = { documentId: 'AbC', documentName: 'Mémoire', offline: true,
            period: { start: '2026-10-09T08:00:00.000Z', end: '2026-10-09T08:00:02.000Z' }, values: { keystrokes_total: 9 } };
        const numbered = { ...typed, session: SESSION, seq: 2, mono: { start: 0, end: 2000 }, flush: 'idle',
            timeline: [['type', 9, 1500]], totals: { keystrokes: 9 } };
        const { internals, storage, calls } = worker({ stored: paired([typed, waited(0), waited(1), numbered, null, waited(3)]) });

        await internals.drain();

        assert.deepEqual(seqs(calls), [[0, 1], [3]]);
        assert.ok(metricsOf(calls).every((call) => Object.keys(call.body).join() === 'session,sent,windows'));
        assert.equal(storage.read('queue').length, 0);
        assert.equal(storage.read('status').state, 'synced');
    });

    await t.test('a batch cut by an outage leaves behind exactly what did not go', async () => {
        let requests = 0;
        const queue = Array.from({ length: 100 }, (_, seq) => waited(seq));
        const { internals, storage, calls } = worker({
            stored: paired(queue),
            metrics: () => (++requests === 2 ? Promise.reject(new TypeError('network')) : json(null)),
        });

        await internals.drain();
        assert.equal(storage.read('queueSent'), 64);
        await internals.drain();

        assert.deepEqual(metricsOf(calls).map((call) => call.body.windows.length), [64, 36, 36]);
        assert.equal(storage.read('queue').length, 0);
    });

    await t.test('a batch the engine refuses is sent again one by one, and only the refused window is lost', async () => {
        const { internals, storage, calls } = worker({
            stored: paired([waited(0), waited(1), waited(2), waited(3), waited(4)]),
            metrics: (body) => (body.windows.some((w) => w.seq === 1)
                ? json({ code: 'invalid_body', error: 'refused' }, { status: 400 })
                : json(null)),
        });
        await quiet(() => internals.drain());

        assert.deepEqual(seqs(calls), [[0, 1, 2, 3, 4], [0], [1], [2, 3, 4]]);
        assert.equal(storage.read('queue').length, 0);
    });

    await t.test('a number the engine already holds for another window does not block the queue', async () => {
        const { internals, storage, calls } = worker({
            stored: paired([sealed(0), sealed(1)]),
            metrics: (body) => (body.windows[0].seq === 0
                ? json({ code: 'window_conflict', error: 'conflict' }, { status: 409 })
                : json(null)),
        });
        await quiet(() => internals.drain());

        assert.equal(metricsOf(calls).length, 2);
        assert.equal(storage.read('queue').length, 0);
        assert.equal(storage.read('status').state, 'synced');
    });
});

test('no refusal makes the agent change body', async (t) => {
    // Whatever the engine answers, the window it refused is dropped and the next one leaves in
    // the same body: the agent neither falls back to another shape nor takes a measurement out
    // to be accepted, and it remembers nothing about the engine that refused.
    await t.test('a 400 drops the window, whatever its code, and the next one is the same body', async () => {
        for (const code of ['invalid_body', 'metrics_required', 'metric_type_unknown', '']) {
            const { internals, storage, session, calls } = worker({
                stored: paired([sealed(0), sealed(1)]),
                metrics: () => json({ code, error: 'refused' }, { status: 400 }),
            });
            await quiet(() => internals.drain());

            const bodies = metricsOf(calls).map((call) => call.body);
            assert.equal(bodies.length, 2, code + ': one attempt per window, no second try in another shape');
            assert.ok(bodies.every((body) => Object.keys(body).join() === 'session,sent,windows'), code);
            assert.deepEqual(bodies.map((body) => Object.keys(body.windows[0]).join()),
                Array(2).fill('seq,at,mono,ms,why,active,runs,counts,flight,dwell,sum'), code);
            assert.equal(storage.read('queue').length, 0, code);
            // `telemetryStarted` says the extension has started this session (SELF-TELEMETRY),
            // and nothing about any engine.
            assert.deepEqual([...session.map.keys()].filter((key) => key !== 'telemetryStarted'), [],
                code + ': nothing is remembered about that engine');
        }
    });

    await t.test('a document deleted on the engine is created again, once', async () => {
        let attempts = 0;
        const { internals, storage, calls } = worker({
            stored: paired([sealed(0)]),
            metrics: () => (++attempts === 1 ? json({ error: 'not found' }, { status: 404 }) : json(null)),
        });

        await internals.drain();

        assert.equal(metricsOf(calls).length, 2);
        assert.equal(storage.read('queue').length, 0);
    });

    // A portal or a proxy answers 404 with a page of its own: that says nothing of the document.
    // Forgetting it there opened a second document as soon as the engine was back.
    await t.test('a 404 the engine did not write forgets nothing', async () => {
        const { internals, storage, calls } = worker({ stored: paired([sealed(0)]), metrics: () => html(404) });

        await internals.drain();

        assert.equal(metricsOf(calls).length, 1);
        assert.equal(storage.read('engineIds').AbC, 'engine-1');
        assert.equal(storage.read('queue').length, 1, 'and the window waits');
        assert.ok(!calls.some((call) => call.method === 'POST' && call.url.endsWith('/api/documents')));
    });
});

test('the text of a Google Doc only goes back to the page that shows it', async (t) => {
    const exportOf = (text) => (url) => (url.includes('/export?format=txt')
        ? { ok: true, status: 200, headers: { get: () => 'text/plain' }, text: () => Promise.resolve(text) }
        : null);
    const ask = (onMessage, sender) => new Promise((resolve) => {
        onMessage.fn({ type: 'CERTIMENS_GDOCS_VOLUME', documentId: 'AbC-123' }, { id: EXTENSION_ID, ...sender }, resolve);
    });

    await t.test('the document\'s own page gets the text its size was counted on', async () => {
        const { onMessage } = worker({ routes: exportOf('Un\r\nmémoire 😀\n') });
        const answer = await ask(onMessage, { url: 'https://docs.google.com/document/d/AbC-123/edit?tab=t.0', tab: { id: 1 } });
        assert.equal(answer.volume, 11);
        assert.equal(answer.text, 'Unmémoire 😀');
    });

    await t.test('a page the student added gets nothing, and has no export made', async () => {
        for (const url of ['https://moodle.univ-exemple.fr/mod/assign/view.php?id=7', 'https://docs.google.com.example.fr/', undefined]) {
            const { onMessage, calls } = worker({ routes: exportOf('Un mémoire') });
            const answer = await ask(onMessage, { url, tab: { id: 1 } });
            assert.equal(answer.ok, false);
            assert.equal(calls.length, 0, String(url));
        }
    });

    await t.test('another document gets the size alone', async () => {
        for (const url of ['https://docs.google.com/document/d/AbC-1234/edit', 'https://docs.google.com/document/d/Other/edit']) {
            const { onMessage } = worker({ routes: exportOf('Un mémoire') });
            const answer = await ask(onMessage, { url, tab: { id: 1 } });
            assert.equal(answer.volume, 10);
            assert.equal('text' in answer, false, String(url));
        }
    });
});

// --- WHAT THE AGENT SAYS OF ITSELF ---
//
// docs/moteur.md, "Ce que l'agent dit de lui-même": counters of a closed vocabulary, persisted,
// sent at most every fifteen minutes when paired, to the engine's Faro receiver for agents with
// the agent's token, reset on a 2xx alone. The same cases as the
// four other agents' suites (word/tests/agent.test.mjs, vscode/tests/engine.test.mjs,
// libreoffice/tests/test_engine.py, jetbrains/…/core/EngineTest.kt).

const TELEMETRY = '/faro/agents';
// The door of an agent that holds no token.
const ANONYMOUS = '/faro/agents/anonymous';
const telemetryCalls = (calls) => calls.filter((c) => c.url.endsWith(TELEMETRY) || c.url.endsWith(ANONYMOUS));
// Started already counted for this run: the tests below begin from the counters they set.
const STARTED = { telemetryStarted: true };
// Lets the storage writes the worker starts on its own (at load, from a listener) land.
const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};
const counters = (storage) => ({ ...(storage.read('telemetry') || {}) });
// The receiver answering `status`, every other route answering as usual.
const telemetryAnswer = (status) => (url) => (url.endsWith(TELEMETRY) || url.endsWith(ANONYMOUS) ? json(null, { status }) : null);

test('what the agent counts about itself', async (t) => {
    await t.test('the vocabulary is the contract\'s, in its order', async () => {
        const { internals } = worker();
        assert.deepEqual([...internals.TELEMETRY_EVENTS], ['installed', 'updated', 'started',
            'error.runtime', 'error.engine', 'error.rejected', 'error.auth', 'error.rate_limited', 'error.not_json',
            'network.failure', 'network.timeout', 'network.dns', 'network.tls', 'network.refused',
            'queue.dropped', 'queue.backlog_10', 'queue.backlog_100', 'queue.stale_1h', 'queue.stale_1d',
            'window.rejected.future', 'window.rejected.overlap', 'window.rejected.too_long',
            'window.rejected.outdated', 'window.rejected.seq_conflict', 'window.rejected.too_large',
            'window.rejected.invalid',
            'clock.ahead_1m', 'clock.ahead_5m', 'clock.behind_5m',
            'sensor.unavailable']);
        assert.equal(internals.TELEMETRY_FLUSH_MS, 15 * 60 * 1000);
        assert.equal(internals.TELEMETRY_MAX_COUNT, 10000);
    });

    await t.test('a word of the vocabulary is counted and kept; anything else is not', async () => {
        const { internals, storage } = worker({ sessionStored: STARTED });
        await internals.countEvent('error.engine');
        await internals.countEvent('error.engine');
        await internals.countEvent('TypeError: le texte de l’étudiant');
        assert.deepEqual(counters(storage), { 'error.engine': 2 });
    });

    await t.test('each count stops at the cap', async () => {
        const { internals, storage } = worker({ sessionStored: STARTED, stored: { telemetry: { 'error.runtime': 9999 } } });
        for (let i = 0; i < 3; i++) await internals.countEvent('error.runtime');
        assert.equal(counters(storage)['error.runtime'], 10000);
    });

    await t.test('started once per run of the extension, not per wake of the worker', async () => {
        const first = worker();
        await settle();
        assert.deepEqual(counters(first.storage), { started: 1 });
        // The worker woken again within the same browser session: same session storage.
        const again = worker({ stored: { telemetry: counters(first.storage) },
            sessionStored: Object.fromEntries(first.session.map) });
        await settle();
        assert.deepEqual(counters(again.storage), { started: 1 });
    });

    await t.test('installed and updated, as the browser announces them', async () => {
        const { internals, storage } = worker({ sessionStored: STARTED });
        await internals.noteInstalled({ reason: 'install' });
        await internals.noteInstalled({ reason: 'update', previousVersion: '1.4.1' });
        // A reload of the same build, and the browser updating itself: neither is the agent's.
        await internals.noteInstalled({ reason: 'update', previousVersion: MANIFEST_VERSION });
        await internals.noteInstalled({ reason: 'chrome_update' });
        assert.deepEqual(counters(storage), { installed: 1, updated: 1 });
    });

    await t.test('the worker\'s own uncaught errors, and those our pages and sensors report', async () => {
        const { storage, scopeListeners, onMessage } = worker({ sessionStored: STARTED });
        scopeListeners.get('error')({ message: 'boom' });
        scopeListeners.get('unhandledrejection')({ reason: new Error('boom') });
        onMessage.fn({ type: 'CERTIMENS_RUNTIME_ERROR' }, { id: EXTENSION_ID, url: EXTENSION_ORIGIN + 'popup.html' });
        onMessage.fn({ type: 'CERTIMENS_RUNTIME_ERROR' }, { id: EXTENSION_ID, url: 'https://docs.google.com/document/d/x/edit', tab: { id: 1 } });
        // Another extension is nobody we count for.
        onMessage.fn({ type: 'CERTIMENS_RUNTIME_ERROR' }, { id: 'someone-else', url: 'https://x.test/' });
        await settle();
        assert.deepEqual(counters(storage), { 'error.runtime': 4 });
    });

    await t.test('the work\'s calls count what the engine answered, or that it did not', async () => {
        const cases = [
            [{ down: true }, { 'network.failure': 1 }],
            [{ fetchError: new DOMException('The operation timed out.', 'TimeoutError') }, { 'network.failure': 1, 'network.timeout': 1 }],
            [{ metrics: () => json({ error: 'down' }, { status: 503 }) }, { 'error.engine': 1 }],
            [{ metrics: () => json({ error: 'refused' }, { status: 400 }) }, { 'error.rejected': 1, 'window.rejected.invalid': 1 }],
            [{ metrics: () => json({ error: 'token' }, { status: 401 }) }, { 'error.auth': 1 }],
            [{ metrics: () => json({ error: 'slow down' }, { status: 429 }) }, { 'error.rate_limited': 1 }],
            // A proxy's page in the engine's place: not the engine refusing, whatever the status.
            [{ metrics: () => html(502) }, { 'error.not_json': 1 }],
            [{ metrics: () => html(200) }, { 'error.not_json': 1 }],
            // The front layer's 429 is often a page: it still says "slow down".
            [{ metrics: () => html(429) }, { 'error.rate_limited': 1 }],
            // A 201 with nothing to read is a success, whatever its type.
            [{ metrics: () => ({ ...html(201), headers: { get: () => 'text/plain; charset=utf-8' } }) }, {}],
        ];
        for (const [options, expected] of cases) {
            const { internals, storage } = worker({ sessionStored: STARTED, stored: paired([sealed(0)]), ...options });
            await quiet(() => internals.drain());
            assert.deepEqual(counters(storage), expected, JSON.stringify(expected));
        }
    });

    await t.test('a portal answering 200 in HTML is no answer: the window waits, and what follows is offline', async () => {
        const { internals, storage } = worker({ sessionStored: STARTED, stored: paired([sealed(0)]), metrics: () => html(200) });
        await quiet(() => internals.drain());
        assert.equal(storage.read('queue').length, 1);
        assert.equal(storage.read('status').reached, false);
    });

    await t.test('each window a refusal drops counts once, keyed by a closed table of codes', async () => {
        const cases = [
            [{ status: 400, code: 'metric_period_future' }, 'window.rejected.future'],
            [{ status: 400, code: 'metric_period_overlap' }, 'window.rejected.overlap'],
            [{ status: 400, code: 'metric_period_too_long' }, 'window.rejected.too_long'],
            [{ status: 400, code: 'field_unknown' }, 'window.rejected.outdated'],
            [{ status: 400, code: 'body_shape_unknown' }, 'window.rejected.outdated'],
            [{ status: 400, code: 'metric_type_unknown' }, 'window.rejected.outdated'],
            [{ status: 409, code: 'metric_seq_conflict' }, 'window.rejected.seq_conflict'],
            [{ status: 413, code: 'body_too_large' }, 'window.rejected.too_large'],
            // A code nobody wrote a word for, or one shaped to look like a word: `invalid`.
            [{ status: 400, code: 'metric_period_invalid' }, 'window.rejected.invalid'],
            [{ status: 400, code: 'future' }, 'window.rejected.invalid'],
            [{ status: 400, code: 'constructor' }, 'window.rejected.invalid'],
        ];
        for (const [{ status, code }, event] of cases) {
            const { internals, storage } = worker({ sessionStored: STARTED, stored: paired([sealed(0)]),
                metrics: () => json({ code, error: 'refused' }, { status }) });
            await quiet(() => internals.drain());
            assert.equal(storage.read('queue').length, 0, code);
            assert.equal(counters(storage)[event], 1, code);
            assert.equal(Object.keys(counters(storage)).filter((k) => k.startsWith('window.')).length, 1, code);
        }
    });

    await t.test('a refused batch counts only the window that was refused', async () => {
        const { internals, storage } = worker({ sessionStored: STARTED,
            stored: paired([sealed(0, { offline: true }), sealed(1, { offline: true }), sealed(2, { offline: true })]),
            metrics: (body) => (body.windows.length > 1 || body.windows[0].seq === 1
                ? json({ code: 'metric_period_overlap', error: 'overlap' }, { status: 400 }) : json(null, { status: 201 })) });
        await quiet(() => internals.drain());
        assert.equal(counters(storage)['window.rejected.overlap'], 1);
        assert.equal(storage.read('queue').length, 0);
    });

    await t.test('a 413 no longer holds the queue: the batch is split, the window too large is dropped', async () => {
        const { internals, storage, calls } = worker({ sessionStored: STARTED,
            stored: paired([sealed(0, { offline: true }), sealed(1, { offline: true })]),
            metrics: (body) => (body.windows.length > 1 || body.windows[0].seq === 0
                ? json({ error: 'too large' }, { status: 413 }) : json(null, { status: 201 })) });
        await quiet(() => internals.drain());
        assert.equal(storage.read('queue').length, 0);
        assert.equal(storage.read('status').state, 'synced');
        assert.deepEqual(metricsOf(calls).map((c) => c.body.windows.map((w) => w.seq)), [[0, 1], [0], [1]]);
        assert.equal(counters(storage)['window.rejected.too_large'], 1);
    });

    await t.test('a 400 or a 409 the engine did not write keeps the window; a 413 in HTML still drops it', async () => {
        for (const status of [400, 409]) {
            const { internals, storage } = worker({ sessionStored: STARTED, stored: paired([sealed(0)]), metrics: () => html(status) });
            await quiet(() => internals.drain());
            assert.equal(storage.read('queue').length, 1, String(status));
            assert.equal(storage.read('status').state, 'offline', String(status));
            assert.deepEqual(counters(storage), { 'error.not_json': 1 }, String(status));
        }
        const { internals, storage, calls } = worker({ sessionStored: STARTED,
            stored: paired([sealed(0, { offline: true }), sealed(1, { offline: true })]),
            metrics: (body) => (body.windows.length > 1 || body.windows[0].seq === 0 ? html(413) : json(null, { status: 201 })) });
        await quiet(() => internals.drain());
        assert.equal(storage.read('queue').length, 0);
        assert.deepEqual(metricsOf(calls).map((c) => c.body.windows.map((w) => w.seq)), [[0, 1], [0], [1]]);
        assert.equal(counters(storage)['window.rejected.too_large'], 1);
    });

    await t.test('a pairing still waiting for its confirmation is not a refusal', async () => {
        const { internals, storage } = worker({
            sessionStored: STARTED,
            routes: (url) => (url.endsWith('/api/auth/device/token')
                ? json({ code: 'device_authorization_pending', error: 'pending' }, { status: 400 }) : null),
        });
        assert.equal(await internals.pollPairing({ engineUrl: 'https://engine.test', deviceCode: 'd' }), null);
        assert.deepEqual(counters(storage), {});
        const limited = worker({ sessionStored: STARTED,
            routes: (url) => (url.endsWith('/api/auth/device/token') ? json({ error: 'too many' }, { status: 429 }) : null) });
        assert.equal(await limited.internals.pollPairing({ engineUrl: 'https://engine.test', deviceCode: 'd' }), null);
        assert.deepEqual(counters(limited.storage), {});
    });

    await t.test('a document looked up and gone is an answer, not a refusal', async () => {
        const { internals, storage } = worker({ sessionStored: STARTED, stored: paired([]),
            routes: (url, init) => (init.method === 'GET' && url.endsWith('/api/documents/engine-1')
                ? json({ error: 'not found' }, { status: 404 }) : null) });
        const info = await internals.REQUESTS.CERTIMENS_DOC_INFO({ documentId: 'AbC' });
        assert.equal(info.engineId, null);
        assert.deepEqual(counters(storage), {});
    });

    await t.test('what the agent refuses itself, without calling the engine, is counted nowhere', async () => {
        const { internals, storage, calls } = worker({ sessionStored: STARTED });
        await assert.rejects(() => internals.startPairing('http://8.8.8.8'));
        assert.equal(calls.length, 0);
        assert.deepEqual(counters(storage), {});
    });

    await t.test('a window a full queue pushes out is counted', async () => {
        const { internals, storage } = worker({ sessionStored: STARTED, stored: { queue: Array(5000).fill(sealed(0)) } });
        await internals.enqueue(sealed(1));
        assert.equal(storage.read('queue').length, internals.MAX_QUEUE);
        assert.deepEqual(counters(storage), { 'queue.dropped': 1 });
    });
});

// Values from the worker's realm, compared as data.
const plain = (value) => JSON.parse(JSON.stringify(value));

// Where the extension's code broke (constants.js, `faultOf`): its own frames, as positions in its
// published source, and nothing else a stack carries.
test('a fault is where our code broke, and nothing else', async (t) => {
    const { internals } = worker();
    const own = EXTENSION_ORIGIN;

    await t.test('V8: our frames, innermost first, without the message or the extension\'s address', () => {
        const stack = [
            'TypeError: Cannot read properties of undefined (reading \'Mon mémoire\')',
            `    ${own}content.js:1:1 is quoted in a message line, which is never read`,
            `    at flushTelemetry (${own}background.js:323:15)`,
            '    at https://docs.google.com/static/editor.js:10:2',
            `    at async Promise.all (index 0)`,
            `    at new Queue (${own}background.js:40:9)`,
            `    at ${own}background.js:387:5`,
        ].join('\n');
        assert.deepEqual(plain(internals.faultOf('TypeError', stack, own)), {
            type: 'TypeError',
            frames: ['flushTelemetry@background.js:323:15', 'Queue@background.js:40:9', 'background.js:387:5'],
        });
    });

    await t.test('Firefox and Safari: the same, from their dialect', () => {
        const ff = 'moz-extension://5b1c0e3a-uuid/';
        const stack = `flush@${ff}background.js:323:15\nasync*drain@${ff}background.js:12:3\nlisten/<@${ff}content.js:1630:13\n@https://example.org/a.js:1:1\n`;
        assert.deepEqual([...internals.faultOf('RangeError', stack, ff).frames],
            ['flush@background.js:323:15', 'drain@background.js:12:3', 'content.js:1630:13']);
    });

    await t.test('a type that is not a name, a file in a folder, no stack: nothing of them', () => {
        assert.equal(internals.faultOf('Cannot read \'Mon mémoire\'', '', own).type, 'Other');
        assert.deepEqual([...internals.faultOf('Error', `    at f (${own}lib/x.js:1:1)\n    at g (${own}x.js:2:2)`, own).frames], ['g@x.js:2:2']);
        assert.deepEqual([...internals.faultOf('Error', undefined, own).frames], []);
    });

    await t.test('at most a dozen frames', () => {
        const stack = '\n' + Array.from({ length: 20 }, (_, i) => `    at f${i} (${own}background.js:${i + 1}:1)`).join('\n');
        assert.equal(internals.faultOf('Error', stack, own).frames.length, 12);
    });
});

test('counting a fault', async (t) => {
    const stack = `TypeError: x\n    at flush (${EXTENSION_ORIGIN}background.js:323:15)`;

    await t.test('counted as error.runtime, kept once with its count', async () => {
        const { internals, storage } = worker({ sessionStored: STARTED });
        await internals.countRuntimeError('TypeError', stack);
        await internals.countRuntimeError('TypeError', stack);
        assert.deepEqual(counters(storage), { 'error.runtime': 2 });
        assert.deepEqual(plain(storage.read('telemetryFaults')), [{ type: 'TypeError', frames: ['flush@background.js:323:15'], count: 2 }]);
    });

    await t.test('ten distinct faults at most; the eleventh is still counted', async () => {
        const { internals, storage } = worker({ sessionStored: STARTED });
        for (let i = 1; i <= 11; i++) await internals.countRuntimeError('Error', `Error\n    at f (${EXTENSION_ORIGIN}background.js:${i}:1)`);
        assert.equal(storage.read('telemetryFaults').length, 10);
        assert.deepEqual(counters(storage), { 'error.runtime': 11 });
    });

    await t.test('from a page or a content script, by message', async () => {
        const { onMessage, storage } = worker({ sessionStored: STARTED });
        onMessage.fn({ type: 'CERTIMENS_RUNTIME_ERROR', name: 'TypeError', stack }, { id: EXTENSION_ID, url: EXTENSION_ORIGIN + 'popup.html' }, () => {});
        await settle();
        assert.deepEqual(plain(storage.read('telemetryFaults')), [{ type: 'TypeError', frames: ['flush@background.js:323:15'], count: 1 }]);
    });

    await t.test('the worker\'s own uncaught errors', async () => {
        const { scopeListeners, storage } = worker({ sessionStored: STARTED });
        const boom = new RangeError('le texte de l’étudiant');
        boom.stack = `RangeError: le texte de l’étudiant\n    at drain (${EXTENSION_ORIGIN}background.js:12:3)`;
        scopeListeners.get('unhandledrejection')({ reason: boom });
        scopeListeners.get('unhandledrejection')({ reason: 'not an error' });
        await settle();
        assert.deepEqual(plain(storage.read('telemetryFaults')), [
            { type: 'RangeError', frames: ['drain@background.js:12:3'], count: 1 },
            { type: 'Other', frames: [], count: 1 },
        ]);
        assert.doesNotMatch(JSON.stringify(storage.read('telemetryFaults')), /étudiant/);
    });
});

test('sending the counters', async (t) => {
    await t.test('the body is Faro\'s: who speaks, the counters in the vocabulary\'s order, the host — sent with the token alone', async () => {
        const { internals, calls } = worker({ sessionStored: STARTED, browserInfo: { name: 'Firefox', version: '128.0.3' },
            platform: { os: 'mac', arch: 'arm' },
            routes: telemetryAnswer(202),
            stored: { telemetry: { started: 3, 'error.runtime': 1, installed: 1 } } });
        await internals.flushTelemetry();
        const [call] = telemetryCalls(calls);
        assert.equal(call.url, 'https://engine.test' + TELEMETRY);
        assert.equal(call.method, 'POST');
        // Storage handed the keys back in another order; they leave in the table's.
        assert.equal(call.raw, '{"meta":{"sdk":{"name":"certimens-agent","version":"1"},'
            + `"app":{"name":"browser","namespace":"certimens-agents","version":"${MANIFEST_VERSION}"}},`
            + '"measurements":[{"type":"agent.counters","values":{"installed":1,"started":3,"error.runtime":1},'
            + '"context":{"host":"Firefox","host_version":"128","os":"macos"}}]}');
        // The agent's token in the header, never in the body; no agent header and no cookies.
        assert.deepEqual(plain(call.headers), { 'Authorization': 'Bearer api-token', 'Content-Type': 'application/json' });
        assert.ok(!('X-Certimens-Agent' in call.headers));
        assert.equal(call.credentials, 'omit');
        assert.doesNotMatch(call.raw, /api-token/);
    });

    await t.test('the faults leave with the counters as Faro exceptions, and are forgotten with them', async () => {
        const fault = { type: 'TypeError', frames: ['flush@background.js:323:15', 'Queue.<anonymous>@background.js:40:9', 'background.js:387:5'], count: 2 };
        const { internals, calls, storage } = worker({ sessionStored: STARTED, routes: telemetryAnswer(202),
            stored: { telemetry: { 'error.runtime': 2 }, telemetryFaults: [fault] } });
        await internals.flushTelemetry();
        const [call] = telemetryCalls(calls);
        assert.deepEqual(call.body.exceptions, [{
            type: 'TypeError', value: '',
            stacktrace: { frames: [
                { function: 'flush', filename: 'background.js', lineno: 323, colno: 15 },
                { function: 'Queue.<anonymous>', filename: 'background.js', lineno: 40, colno: 9 },
                { filename: 'background.js', lineno: 387, colno: 5 },
            ] },
            context: { count: '2' },
        }]);
        assert.deepEqual(call.body.measurements[0].values, { 'error.runtime': 2 });
        assert.deepEqual(plain(storage.read('telemetryFaults')), []);
    });

    await t.test('no fault, no `exceptions` key', async () => {
        const { internals, calls } = worker({ sessionStored: STARTED, routes: telemetryAnswer(202),
            stored: { telemetry: { started: 1 } } });
        await internals.flushTelemetry();
        assert.ok(!('exceptions' in telemetryCalls(calls)[0].body));
    });

    await t.test('a stored frame of any other form does not leave', async () => {
        const { internals } = worker();
        for (const frame of ['background.js:1', 'https://x.test/a.js:1:2', 'fn@/home/camille/a.js:1:2',
            'le texte@background.js:1:2', 'a@b@background.js:1:2', 'background.js:1:2 ', 42, null]) {
            assert.equal(internals.faroFrame(frame), null, String(frame));
        }
        assert.deepEqual(plain(internals.faroFrame('content.js:7:1')), { filename: 'content.js', lineno: 7, colno: 1 });
    });

    await t.test('the host is named, never the user agent string', async () => {
        const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15';
        const cases = [
            [{ navigator: { userAgentData: { brands: [{ brand: 'Not)A;Brand', version: '99' }, { brand: 'Google Chrome', version: '141.0.7390.54' },
                { brand: 'Chromium', version: '141.0.7390.54' }] } }, platform: { os: 'win', arch: 'x86-64' } },
            { host: 'Google Chrome', host_version: '141', os: 'windows' }],
            [{ navigator: { userAgentData: { brands: [{ brand: 'Chromium', version: '140' }, { brand: 'Microsoft Edge', version: '140' }] } },
                platform: { os: 'cros' } }, { host: 'Microsoft Edge', host_version: '140', os: 'chromeos' }],
            [{ navigator: { userAgentData: { brands: [{ brand: 'Opera', version: '122' }, { brand: 'Chromium', version: '138' }] } },
                platform: { os: 'android' } }, { host: 'Opera', host_version: '122', os: 'android' }],
            [{ navigator: { userAgent: ua }, platform: { os: 'ios' } }, { host: 'Safari', host_version: '18', os: 'ios' }],
            [{ browserInfo: { name: 'Firefox', version: '128.0.3' }, platform: { os: 'linux' } }, { host: 'Firefox', host_version: '128', os: 'linux' }],
            // A family the contract does not name, and a host that will not say: omitted, not guessed.
            [{ navigator: { userAgent: 'SomethingElse/1.0' }, platform: { os: 'openbsd' } }, {}],
            [{ platform: null }, {}],
            // Reduced to the allowed characters and 64 at most.
            [{ navigator: { userAgentData: { brands: [{ brand: 'X\n<Y>"é' + 'z'.repeat(100), version: '1' }] } }, platform: { os: 'constructor' } },
                { host: 'XY' + 'z'.repeat(62), host_version: '1' }],
        ];
        for (const [options, expected] of cases) {
            const { internals } = worker(options);
            assert.deepEqual(plain(await internals.hostContext()), expected, JSON.stringify(options));
        }
        const { internals, calls } = worker({ sessionStored: STARTED, navigator: { userAgent: ua }, routes: telemetryAnswer(202),
            stored: { telemetry: { started: 1 } } });
        await internals.flushTelemetry();
        assert.doesNotMatch(telemetryCalls(calls)[0].raw, /Mozilla|AppleWebKit|Macintosh/);
    });

    await t.test('kept for next time when the engine does not answer', async () => {
        const fault = { type: 'TypeError', frames: ['flush@background.js:323:15'], count: 2 };
        const { internals, storage } = worker({ sessionStored: STARTED, down: true,
            stored: { telemetry: { 'error.runtime': 2 }, telemetryFaults: [fault] } });
        await internals.flushTelemetry();
        assert.deepEqual(plain(storage.read('telemetryFaults')), [fault]);
    });

    await t.test('unpaired, they go to the anonymous door of the configured address, with no token', async () => {
        // An install that never pairs, or fails before it does, is heard of all the same — with
        // nothing that names it: no Authorization, no cookie, no agent header, the same body.
        const { internals, calls, storage } = worker({ sessionStored: STARTED, routes: telemetryAnswer(202),
            stored: { config: { engineUrl: 'https://engine.test' }, telemetry: { installed: 1 } } });
        await internals.flushTelemetry();
        const [call] = telemetryCalls(calls);
        assert.equal(calls.length, 1);
        assert.equal(call.url, 'https://engine.test' + ANONYMOUS);
        assert.deepEqual(plain(call.headers), { 'Content-Type': 'application/json' });
        assert.equal(call.credentials, 'omit');
        assert.deepEqual(Object.keys(call.body.meta), ['sdk', 'app']);
        assert.deepEqual(call.body.measurements[0].values, { installed: 1 });
        assert.deepEqual(counters(storage), {});
    });

    await t.test('paired, the token door and nothing else', async () => {
        const { internals, calls } = worker({ sessionStored: STARTED, routes: telemetryAnswer(202),
            stored: { telemetry: { installed: 1 } } });
        await internals.flushTelemetry();
        assert.deepEqual(calls.map((c) => c.url), ['https://engine.test' + TELEMETRY]);
    });

    await t.test('unpaired, an address the agent refuses gets nothing, and the counts wait', async () => {
        const { internals, calls, storage } = worker({ sessionStored: STARTED, routes: telemetryAnswer(202),
            stored: { config: { engineUrl: 'http://engine.example.fr' }, telemetry: { installed: 1 } } });
        await internals.flushTelemetry();
        assert.equal(calls.length, 0);
        assert.deepEqual(counters(storage), { installed: 1 });
    });

    await t.test('nothing leaves when there is nothing to say', async () => {
        const { internals, calls } = worker({ sessionStored: STARTED });
        await internals.flushTelemetry();
        assert.equal(calls.length, 0);
    });

    await t.test('at most once every fifteen minutes', async () => {
        const { internals, calls, time } = worker({ sessionStored: STARTED, routes: telemetryAnswer(503),
            stored: { telemetry: { started: 1 } } });
        await internals.flushTelemetry();
        time.advance(60);
        await internals.flushTelemetry();
        assert.equal(telemetryCalls(calls).length, 1, 'the minute tick does not send every minute');
        time.advance(15 * 60);
        await internals.flushTelemetry();
        assert.equal(telemetryCalls(calls).length, 2);
    });

    await t.test('a 2xx takes off what was sent, and keeps what was counted during the send', async () => {
        let answer;
        const { internals, storage } = worker({ sessionStored: STARTED,
            routes: (url) => (url.endsWith(TELEMETRY) ? new Promise((resolve) => { answer = resolve; }) : null),
            stored: { telemetry: { started: 2, 'error.engine': 1 } } });
        const flushing = internals.flushTelemetry();
        await settle();
        await internals.countEvent('error.engine');
        await internals.countEvent('network.failure');
        answer(json(null, { status: 202 }));
        await flushing;
        assert.deepEqual(counters(storage), { 'error.engine': 1, 'network.failure': 1 });
    });

    await t.test('no answer, a 5xx, a 429, a 404 or a 401: kept for next time, and not counted', async () => {
        for (const options of [{ down: true }, { routes: telemetryAnswer(500) }, { routes: telemetryAnswer(429) },
            { routes: telemetryAnswer(404) }, { routes: telemetryAnswer(401) }, { routes: telemetryAnswer(302) }]) {
            const { internals, storage } = worker({ sessionStored: STARTED, stored: { telemetry: { started: 1 } }, ...options });
            await internals.flushTelemetry();
            assert.deepEqual(counters(storage), { started: 1 }, JSON.stringify(options));
        }
    });

    await t.test('a 401 keeps them, is not counted as error.auth and does not sign the agent out', async () => {
        const { internals, storage } = worker({ sessionStored: STARTED, routes: telemetryAnswer(401),
            stored: { telemetry: { started: 1 } } });
        await internals.flushTelemetry();
        assert.deepEqual(counters(storage), { started: 1 });
        assert.equal(storage.read('config').token, 'api-token');
        assert.equal(storage.read('status'), undefined);
    });

    await t.test('the token is the one stored when the request leaves, and none means the anonymous door', async () => {
        for (const [config, expected] of [
            [{ engineUrl: 'https://engine.test', token: 'new-token' }, ['Bearer new-token']],
            [{ engineUrl: 'https://engine.test' }, [undefined]],
        ]) {
            // Re-paired, or signed out, while the attempt was being claimed: the host is read
            // after the claim and before the request.
            const run = {};
            const platform = { get os() { run.storage.map.set('config', config); return 'linux'; } };
            Object.assign(run, worker({ sessionStored: STARTED, routes: telemetryAnswer(202), platform,
                stored: { telemetry: { started: 1 } } }));
            await run.internals.flushTelemetry();
            assert.deepEqual(telemetryCalls(run.calls).map((c) => c.headers.Authorization), expected, JSON.stringify(config));
            assert.deepEqual(counters(run.storage), {});
        }
    });

    await t.test('a 2xx clears them; a 400 or a 413 drops them, and is not counted either', async () => {
        for (const status of [200, 202, 204, 400, 413]) {
            const { internals, storage } = worker({ sessionStored: STARTED, routes: telemetryAnswer(status),
                stored: { telemetry: { started: 1 } } });
            await internals.flushTelemetry();
            assert.deepEqual(counters(storage), {}, String(status));
        }
    });

    await t.test('signing out keeps the counters: they belong to no account', async () => {
        const { internals, storage } = worker({ sessionStored: STARTED, stored: { telemetry: { installed: 1 } } });
        await internals.REQUESTS.CERTIMENS_LOGOUT();
        assert.deepEqual(counters(storage), { installed: 1 });
    });
});

// The readings: a state, read once when the counters are due — not an event.
test('what is read when the counters leave', async (t) => {
    const HOUR = 60 * 60 * 1000;
    // A queue of `n` windows, the oldest begun `age` ms before the test's clock — moved first to a
    // date where a day ago is still a date.
    const queueOf = (n, age, time) => {
        if (time.now < AT) time.advance((AT - time.now) / 1000);
        return Array.from({ length: n }, (_, i) => sealed(i, {}, { at: time.now - age + i }));
    };

    await t.test('the queue\'s length and the age of its head, one bucket each, exclusive', async () => {
        const cases = [
            [0, 0, {}],
            [9, HOUR - 1000, {}],
            [10, 0, { 'queue.backlog_10': 1 }],
            [99, HOUR, { 'queue.backlog_10': 1, 'queue.stale_1h': 1 }],
            [100, 24 * HOUR - 1000, { 'queue.backlog_100': 1, 'queue.stale_1h': 1 }],
            [1, 24 * HOUR, { 'queue.stale_1d': 1 }],
        ];
        for (const [n, age, expected] of cases) {
            const run = worker({ sessionStored: STARTED, routes: telemetryAnswer(503), stored: { telemetry: { started: 1 } } });
            run.storage.map.set('queue', queueOf(n, age, run.time));
            await run.internals.flushTelemetry();
            const [call] = telemetryCalls(run.calls);
            assert.deepEqual(call.body.measurements[0].values, { started: 1, ...expected }, `${n} windows, ${age} ms`);
        }
    });

    await t.test('a stuck queue alone is something to say, and is read once per send', async () => {
        const run = worker({ sessionStored: STARTED, routes: telemetryAnswer(503) });
        run.storage.map.set('queue', queueOf(12, 2 * HOUR, run.time));
        await run.internals.flushTelemetry();
        run.time.advance(60);
        await run.internals.flushTelemetry();
        assert.equal(telemetryCalls(run.calls).length, 1);
        assert.deepEqual(counters(run.storage), { 'queue.backlog_10': 1, 'queue.stale_1h': 1 });
    });

    await t.test('a reading replaces the one a report that did not leave kept: never more than 1', async () => {
        const run = worker({ sessionStored: STARTED, routes: telemetryAnswer(503),
            stored: { telemetry: { started: 1, 'queue.backlog_100': 1, 'clock.ahead_5m': 1 } } });
        run.storage.map.set('queue', queueOf(12, 2 * HOUR, run.time));
        await run.internals.flushTelemetry();
        assert.deepEqual(counters(run.storage), { started: 1, 'queue.backlog_10': 1, 'queue.stale_1h': 1 });
        run.time.advance(16 * 60);
        await run.internals.flushTelemetry();
        const calls = telemetryCalls(run.calls);
        assert.equal(calls.length, 2);
        assert.deepEqual(calls[1].body.measurements[0].values, { started: 1, 'queue.backlog_10': 1, 'queue.stale_1h': 1 });
        // The queue emptied in between: the state it was in is no longer said.
        run.storage.map.set('queue', []);
        run.time.advance(16 * 60);
        await run.internals.flushTelemetry();
        assert.deepEqual(counters(run.storage), { started: 1 });
    });

    await t.test('unpaired, the clock a pairing answer gave is read, and leaves anonymously', async () => {
        const run = {};
        Object.assign(run, worker({ sessionStored: STARTED,
            stored: { config: { engineUrl: 'https://engine.test' }, telemetry: { started: 1 } },
            routes: (url) => {
                if (url.endsWith(ANONYMOUS)) return json(null, { status: 202 });
                if (url.endsWith('/api/auth/device')) {
                    return json({ device_code: 'device-1', user_code: 'CDFH-JKMN', verification_uri: 'https://engine.test/device',
                        expires_in: 600, interval: 5 }, { headers: { Date: new Date(run.time.now - 600 * 1000).toUTCString() } });
                }
                return null;
            } }));
        await run.internals.startPairing('https://engine.test');
        await run.internals.flushTelemetry();
        const [call] = telemetryCalls(run.calls);
        assert.ok(call.url.endsWith(ANONYMOUS));
        assert.deepEqual(call.body.measurements[0].values, { started: 1, 'clock.ahead_5m': 1 });
    });

    await t.test('the clock: the Date of the last engine answer, read once, never kept on disk', async () => {
        const cases = [
            [30, {}],
            [60, { 'clock.ahead_1m': 1 }],
            [299, { 'clock.ahead_1m': 1 }],
            [300, { 'clock.ahead_5m': 1 }],
            [-299, {}],
            [-300, { 'clock.behind_5m': 1 }],
        ];
        for (const [seconds, expected] of cases) {
            const run = {};
            Object.assign(run, worker({ sessionStored: STARTED, stored: paired([sealed(0)]),
                routes: (url) => (url.endsWith(TELEMETRY) ? json(null, { status: 503 }) : null),
                metrics: () => json(null, { status: 201, headers: { Date: new Date(run.time.now - seconds * 1000).toUTCString() } }) }));
            await run.internals.drain();
            assert.equal(run.storage.read('engineClock'), undefined, 'not in the local area');
            await run.internals.flushTelemetry();
            assert.deepEqual(counters(run.storage), expected, String(seconds));
            assert.equal(run.session.read('engineClock'), undefined, 'taken when read');
        }
    });

    await t.test('no Date, no clock word; an answer is not read at the next send again', async () => {
        const run = {};
        Object.assign(run, worker({ sessionStored: STARTED, stored: paired([sealed(0)]),
            routes: (url) => (url.endsWith(TELEMETRY) ? json(null, { status: 202 }) : null),
            metrics: () => json(null, { status: 201, headers: { Date: new Date(run.time.now - 600 * 1000).toUTCString() } }) }));
        await run.internals.drain();
        await run.internals.flushTelemetry();
        assert.equal(telemetryCalls(run.calls)[0].body.measurements[0].values['clock.ahead_5m'], 1);
        run.time.advance(16 * 60);
        await run.internals.countEvent('started');
        await run.internals.flushTelemetry();
        assert.deepEqual(telemetryCalls(run.calls)[1].body.measurements[0].values, { started: 1 });
    });

    await t.test('a sensor that found no editor is counted, from a sensor only', async () => {
        const { storage, onMessage } = worker({ sessionStored: STARTED });
        onMessage.fn({ type: 'CERTIMENS_SENSOR_UNAVAILABLE' }, { id: EXTENSION_ID, url: 'https://docs.google.com/document/d/x/edit', tab: { id: 1 } });
        onMessage.fn({ type: 'CERTIMENS_SENSOR_UNAVAILABLE' }, { id: EXTENSION_ID, url: EXTENSION_ORIGIN + 'popup.html' });
        onMessage.fn({ type: 'CERTIMENS_SENSOR_UNAVAILABLE' }, { id: 'someone-else', url: 'https://x.test/' });
        await settle();
        assert.deepEqual(counters(storage), { 'sensor.unavailable': 1 });
    });
});

// Firefox only lets an extension declare these counters as **optional** data
// (`technicalAndInteraction`): on the Firefox package, nothing leaves without that consent.
test('on Firefox, the counters leave only with the student\'s consent', async (t) => {
    const firefox = { browser_specific_settings: { gecko: { data_collection_permissions: {
        required: ['authenticationInfo'], optional: ['technicalAndInteraction'] } } } };

    await t.test('without it, nothing is sent and the counts stay on the machine', async () => {
        const { internals, calls, storage } = worker({ sessionStored: STARTED, manifest: firefox,
            stored: { telemetry: { installed: 1 } } });
        await internals.flushTelemetry();
        assert.equal(telemetryCalls(calls).length, 0);
        assert.deepEqual(counters(storage), { installed: 1 });
    });

    await t.test('with it, they leave as anywhere else', async () => {
        const { internals, calls } = worker({ sessionStored: STARTED, manifest: firefox, dataConsent: true,
            routes: telemetryAnswer(202), stored: { telemetry: { installed: 1 } } });
        await internals.flushTelemetry();
        assert.equal(telemetryCalls(calls).length, 1);
    });
});

// The engine keeps one living document per name and per account. A document created from a
// sealed window is created with nobody watching, so a name already taken is not a refusal to
// pass on: it is a name to change.
test('a document whose name is taken', async (t) => {
    const nameTaken = () => json({ error: 'taken', code: 'document_name_taken' }, { status: 409 });
    const creation = (refusals) => (url, init) => (init.method === 'POST' && url.endsWith('/api/documents') && refusals-- > 0
        ? nameTaken() : null);
    const created = (calls) => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/documents')).map((c) => c.body.name);

    await t.test('from a sealed window, it takes a free name and the window leaves', async () => {
        const { internals, calls, storage } = worker({ routes: creation(1) });
        await internals.enqueue(window_());
        await internals.drain();
        const names = created(calls);
        assert.equal(names[0], 'Mémoire');
        assert.match(names[1], /^Mémoire \(\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\)$/);
        assert.equal(metricsOf(calls).length, 1);
        assert.equal(storage.read('queue').length, 0);
    });

    await t.test('typed by the student, it is said and nothing is created behind them', async () => {
        const { internals, calls } = worker({ routes: creation(5) });
        await assert.rejects(() => internals.createFileFor('AbC', 'Mémoire', 'Mémoire'),
            (err) => err.code === 'document_name_taken' && err.message === 'error.nameTaken');
        assert.equal(created(calls).length, 1);
    });

    await t.test('a creation refused keeps the window: it is not the window that was refused', async () => {
        const { internals, storage } = worker({ routes: creation(5) });
        await internals.enqueue(window_());
        await internals.drain();
        assert.equal(storage.read('queue').length, 1);
        assert.equal(storage.read('setAside')['AbC'].message, 'error.nameTaken');
    });
});

// The read of a document serves public ones too, so the engine answers a caller it cannot name
// as it would a stranger: 404. That word alone does not say the document is gone.
test('a document the engine does not find', async (t) => {
    const lookedUp = (answer) => (url, init) => {
        if (init.method === 'GET' && url.endsWith('/api/documents/engine-1')) return json({ error: 'not found' }, { status: 404 });
        if (url.endsWith('/api/auth/me')) return answer();
        return null;
    };

    await t.test('is kept when it is the token that died, and the refusal is the one surfaced', async () => {
        const { internals, storage } = worker({
            stored: paired([]),
            routes: lookedUp(() => json({ error: 'invalid token' }, { status: 401 })),
        });

        await assert.rejects(() => internals.docInfo('AbC'), (err) => err.status === 401);

        assert.equal(storage.read('engineIds')['AbC'], 'engine-1');
    });

    await t.test('is forgotten when the account is still there to say so', async () => {
        const { internals, storage, calls } = worker({
            stored: paired([]),
            routes: lookedUp(() => null),
        });

        const info = await internals.docInfo('AbC');

        assert.equal(info.engineId, null);
        assert.equal(info.file, null);
        assert.equal('AbC' in storage.read('engineIds'), false);
        assert.deepEqual(calls.map((c) => c.url.replace('https://engine.test', '')), ['/api/documents/engine-1', '/api/auth/me']);
    });
});

test('a pairing is finished once, by whoever asks', async (t) => {
    const PAIRING = { engineUrl: 'https://engine.test', deviceCode: 'device-1', userCode: 'CDFH-JKMN', expiresAt: Date.now() + 600000 };

    await t.test('the alarm and the popup asking together poll the code once', async () => {
        const { internals, calls, storage } = worker({
            stored: { config: { engineUrl: 'https://engine.test' }, pairing: PAIRING },
            routes: (url) => (url.endsWith('/api/auth/device/token') ? json({ token: 'api-token' }) : null),
        });
        const [one, two] = await Promise.all([internals.advancePairing(), internals.advancePairing()]);
        assert.equal(one.email, 'a@b.fr');
        assert.equal(two.email, 'a@b.fr');
        assert.equal(calls.filter((c) => c.url.endsWith('/api/auth/device/token')).length, 1);
        assert.equal(storage.read('pairing'), undefined);
    });

    await t.test('a token handed out is kept until it is adopted, not lost to a call that failed', async () => {
        let lookups = 0;
        const { internals, calls, storage } = worker({
            stored: { config: { engineUrl: 'https://engine.test' }, pairing: PAIRING },
            routes: (url) => {
                if (url.endsWith('/api/auth/device/token')) return json({ token: 'api-token' });
                // The first read of the account gets no answer at all.
                if (url.endsWith('/api/auth/me') && lookups++ === 0) throw new Error('Failed to fetch');
                return null;
            },
        });
        assert.equal(await internals.advancePairing(), null);
        assert.equal(storage.read('pairing').token, 'api-token');
        const me = await internals.advancePairing();
        assert.equal(me.email, 'a@b.fr');
        assert.equal(calls.filter((c) => c.url.endsWith('/api/auth/device/token')).length, 1, 'the code is not asked about twice');
        assert.equal(storage.read('config').token, 'api-token');
        assert.equal(storage.read('pairing'), undefined);
    });

    await t.test('and only the engine refusing that token lets go of it', async () => {
        const HELD = { ...PAIRING, token: 'api-token' };
        const unpaired = { engineUrl: 'https://engine.test' };
        const polls = (calls) => calls.filter((c) => c.url.endsWith('/api/auth/device/token')).length;

        // An engine that failed and a limiter say nothing of the token: it waits a turn.
        for (const status of [503, 429]) {
            let lookups = 0;
            const { internals, calls, storage } = worker({
                stored: { config: unpaired, pairing: HELD },
                routes: (url) => (url.endsWith('/api/auth/me') && lookups++ === 0
                    ? json({ error: 'not now' }, { status }) : null),
            });
            assert.equal(await internals.advancePairing(), null, `a ${status} is not a refusal`);
            assert.equal(storage.read('pairing').token, 'api-token', `the token survives a ${status}`);
            assert.equal(storage.read('config').token, undefined);
            const me = await internals.advancePairing();
            assert.equal(me.email, 'a@b.fr');
            assert.equal(storage.read('config').token, 'api-token');
            assert.equal(storage.read('pairing'), undefined);
            assert.equal(polls(calls), 0, 'a code already exchanged is not asked about again');
        }

        // The engine saying this token is not one is the only answer that ends it.
        for (const status of [401, 403]) {
            const { internals, storage } = worker({
                stored: { config: unpaired, pairing: HELD },
                routes: (url) => (url.endsWith('/api/auth/me') ? json({ error: 'no' }, { status }) : null),
            });
            await assert.rejects(() => internals.advancePairing(), (err) => err.status === status);
            assert.equal(storage.read('pairing'), undefined);
            assert.equal(storage.read('config').token, undefined);
        }

        // The code ran out while the token waited: only the code did.
        const late = worker({ stored: { config: unpaired, pairing: { ...HELD, expiresAt: 0 } } });
        const me = await late.internals.advancePairing();
        assert.equal(me.email, 'a@b.fr');
        assert.equal(late.storage.read('config').token, 'api-token');
        assert.equal(late.storage.read('pairing'), undefined);
        assert.equal(polls(late.calls), 0);
    });

    await t.test('the token a new pairing replaces is revoked, not left behind', async () => {
        const { internals, calls } = worker({
            stored: { config: { engineUrl: 'https://engine.test', token: 'old-token', tokenId: 'tok-0', email: 'a@b.fr' } },
        });
        await internals.adoptToken('https://engine.test', 'api-token');
        const revoked = calls.filter((c) => c.url.endsWith('/api/auth/logout'));
        assert.deepEqual(revoked.map((c) => [c.method, c.headers.Authorization]), [['POST', 'Bearer old-token']]);
        assert.equal((await internals.REQUESTS.CERTIMENS_PAIR_STATE()).tokenLeft, false);
    });

    await t.test('one that could not be revoked is said, once', async () => {
        const { internals } = worker({
            stored: { config: { engineUrl: 'https://engine.test', token: 'old-token', email: 'a@b.fr' } },
            routes: (url) => (url.endsWith('/api/auth/logout') ? json({ error: 'boom' }, { status: 503 }) : null),
        });
        await internals.adoptToken('https://engine.test', 'api-token');
        assert.equal((await internals.REQUESTS.CERTIMENS_PAIR_STATE()).tokenLeft, true);
        assert.equal((await internals.REQUESTS.CERTIMENS_PAIR_STATE()).tokenLeft, false);
    });

    await t.test('the same address on another engine is another account', async () => {
        const { internals, storage } = worker({
            stored: { config: { engineUrl: 'https://old.example.fr', token: 't', email: 'a@b.fr' }, queue: [window_()] },
        });
        await internals.adoptToken('https://engine.test', 'api-token');
        assert.equal(storage.read('queue'), undefined);
    });
});

// What a session leaves behind, key by key. Every key of types/storage.d.ts is on one side or the
// other: one added there and forgotten here fails the first test.
test('signing out leaves nothing for the next account', async (t) => {
    const KEPT = ['config', 'signedIn', 'accountEpoch', 'paused', 'sites', 'debug', 'seenVersion', 'telemetry', 'telemetryFaults', 'telemetryAt'];
    const KEPT_SESSION = ['telemetryStarted', 'engineClock'];
    const OLD = { engineUrl: 'https://engine.test', token: 'old-token', email: 'a@b.fr', accountId: 'user-1', language: 'fr' };
    const FULL = {
        config: OLD, signedIn: true, accountEpoch: 4, paused: true, sites: ['https://moodle.example.fr/*'], debug: true, seenVersion: '1.4.2',
        telemetry: {}, telemetryFaults: [], telemetryAt: 1,
        engineIds: { 'AbC': 'engine-1' }, titles: { 'AbC': 'T' }, syncedTitles: { 'AbC': 'T' }, queue: [], queueSent: 0,
        setAside: { 'site:x': { until: 1, message: 'no' } }, closed: { 'AbC': 'engine-1' }, status: { state: 'synced' }, proposedSites: { sites: [], at: 1 },
        debugLog: [{ documentName: 'Mémoire' }], pairing: { deviceCode: 'device-1', expiresAt: 1 },
    };
    const FULL_SESSION = { prompted: ['AbC'], storageFailed: true, tokenLeft: true, telemetryStarted: true, engineClock: 1 };
    const keysOf = (name) => {
        const types = readFileSync(new URL('../types/storage.d.ts', import.meta.url), 'utf8');
        const body = types.slice(types.indexOf(`interface ${name} {`)).split('\n}')[0];
        return [...body.matchAll(/^ {4}(\w+)\??:/gm)].map((m) => m[1]).sort();
    };

    await t.test('every stored key is either cleared or kept on purpose', () => {
        const { internals } = worker();
        assert.deepEqual([...internals.ACCOUNT_KEYS, ...KEPT].sort(), keysOf('CertimensStored'));
        assert.deepEqual([...internals.ACCOUNT_SESSION_KEYS, ...KEPT_SESSION].sort(), keysOf('CertimensSession'));
        assert.deepEqual(Object.keys(FULL).sort(), keysOf('CertimensStored'), 'and this test fills them all');
        assert.deepEqual(Object.keys(FULL_SESSION).sort(), keysOf('CertimensSession'));
    });

    await t.test('and the window sealed on the way out is neither queued nor journaled', async () => {
        const { internals, storage, session, onMessage } = worker({ stored: FULL, sessionStored: FULL_SESSION });
        const { revoked } = await internals.REQUESTS.CERTIMENS_LOGOUT();
        onMessage.fn({ type: 'CERTIMENS_METRICS', reason: 'logout', ...window_() }, { id: EXTENSION_ID, url: 'https://docs.google.com/', tab: { id: 1 } });
        onMessage.fn({ type: 'CERTIMENS_DOC_TITLE', documentId: 'AbC', documentName: 'T' }, { id: EXTENSION_ID, url: 'https://docs.google.com/', tab: { id: 1 } });
        await settle();
        assert.equal(revoked, true);
        assert.deepEqual([...storage.map.keys()].filter((key) => key !== 'status').sort(), [...KEPT].sort());
        assert.deepEqual([...session.map.keys()].sort(), [...KEPT_SESSION].sort());
        assert.deepEqual({ ...storage.read('config') }, { engineUrl: 'https://engine.test', language: 'fr' });
        assert.equal(storage.read('signedIn'), false);
        assert.equal(storage.read('paused'), false);
        assert.equal(storage.read('accountEpoch'), 5, 'the open pages are told');
    });

    const identity = (me) => ({ stored: FULL, sessionStored: FULL_SESSION,
        routes: (url) => (url.endsWith('/api/auth/me') ? json(me) : null) });

    await t.test('another account pairing without a sign-out is a sign-out for all of it', async () => {
        for (const me of [
            { id: 'user-2', email: 'a@b.fr' }, // the same address, another account
            { email: 'c@d.fr' },
            { email: '' }, // cannot tell
        ]) {
            const { internals, storage, session } = worker(identity(me));
            await internals.adoptToken('https://engine.test', 'new-token');
            for (const key of ['engineIds', 'titles', 'syncedTitles', 'queue', 'setAside', 'debugLog', 'pairing']) {
                assert.equal(storage.read(key), undefined, `${key} for ${JSON.stringify(me)}`);
            }
            assert.equal(session.read('prompted'), undefined);
            assert.equal(storage.read('paused'), false);
            assert.equal(storage.read('config').token, 'new-token');
            // The open pages hear the end of the old session before the start of the new one.
            assert.equal(storage.writes('signedIn'), 2);
            assert.equal(storage.read('accountEpoch'), 5);
        }
    });

    await t.test('the same account keeps its documents, by its id whatever its address became', async () => {
        const { internals, storage } = worker(identity({ id: 'user-1', email: 'new@b.fr' }));
        await internals.adoptToken('https://engine.test', 'new-token');
        assert.deepEqual({ ...storage.read('engineIds') }, { 'AbC': 'engine-1' });
        assert.equal(storage.writes('signedIn'), 1);
        assert.equal(storage.read('accountEpoch'), 4, 'nothing ended');
    });

    await t.test('the previous account\'s queue leaves under its own token, and its open window with nobody', async () => {
        const run = worker(identity({ id: 'user-2', email: 'c@d.fr' }));
        run.storage.map.set('queue', [window_(0)]);
        run.time.advance((AT + 60_000 - run.time.now) / 1000);
        await run.internals.adoptToken('https://engine.test', 'new-token');
        assert.deepEqual(metricsOf(run.calls).map((c) => c.headers.Authorization), ['Bearer old-token']);
        await run.internals.enqueue(sealed(1)); // begun before the new account's session
        assert.equal(run.storage.read('queue'), undefined);
        await run.internals.enqueue(sealed(20)); // begun after
        assert.equal(run.storage.read('queue').length, 1);
    });
});

// "Revoked" is a word of the engine's: its 204, and nothing that resembles it.
test('a sign-out says the token is revoked only when it is', async (t) => {
    const stored = { config: { engineUrl: 'https://engine.test', token: 'api-token', tokenId: 'tok-1' }, signedIn: true };
    const logout = (answer, more = () => null) => worker({ stored,
        routes: (url, init) => (url.endsWith('/api/auth/logout') ? answer() : more(url, init)) });

    await t.test('a page, a limiter, a failure or no answer leave it alive', async () => {
        for (const answer of [() => html(200), () => html(401), () => html(404), () => json({ error: 'x' }, { status: 401 }),
            () => json({ error: 'x' }, { status: 429 }), () => json({ error: 'x' }, { status: 503 }), () => json({}),
            () => { throw new TypeError('Failed to fetch'); }]) {
            const { internals, storage, calls } = logout(answer);
            assert.equal((await internals.REQUESTS.CERTIMENS_LOGOUT()).revoked, false);
            assert.equal(storage.read('config').token, undefined, 'and the session ends here all the same');
            assert.equal(calls.filter((c) => c.method === 'DELETE').length, 0);
        }
    });

    const older = () => json({ error: 'no', code: 'agent_scope_forbidden' }, { status: 403 });
    await t.test('an older engine: by its id, then checked on the token itself', async () => {
        for (const [refused, expected] of [[true, true], [false, false]]) {
            // `refused: false`: the id was another agent's, and this token still opens the account.
            const { internals, calls } = logout(older, (url, init) => {
                if (init.method === 'DELETE') return NO_CONTENT;
                return url.endsWith('/api/auth/me') && refused ? json({ error: 'invalid' }, { status: 401 }) : null;
            });
            assert.equal((await internals.REQUESTS.CERTIMENS_LOGOUT()).revoked, expected);
            assert.deepEqual(calls.filter((c) => c.method === 'DELETE').map((c) => c.url), ['https://engine.test/api/auth/tokens/tok-1']);
        }
    });

    await t.test('an older engine: the deletion acknowledged, then no answer', async () => {
        for (const check of [() => { throw new TypeError('Failed to fetch'); }, () => json({ error: 'x' }, { status: 503 }), () => html(401)]) {
            const { internals } = logout(older, (url, init) => {
                if (init.method === 'DELETE') return NO_CONTENT;
                return url.endsWith('/api/auth/me') ? check() : null;
            });
            assert.equal((await internals.REQUESTS.CERTIMENS_LOGOUT()).revoked, false);
        }
    });

    await t.test('an older engine behind a proxy that answers in its place', async () => {
        for (const status of [401, 404]) {
            const { internals } = logout(older, (url, init) => (init.method === 'DELETE' ? html(status) : null));
            assert.equal((await internals.REQUESTS.CERTIMENS_LOGOUT()).revoked, false);
        }
    });
});

test('a pairing ends with the gesture that ends it', async (t) => {
    const PAIRING = { engineUrl: 'https://engine.test', deviceCode: 'device-0', userCode: 'CDFH-JKMN', expiresAt: 1_600_000 };
    const revocations = (calls) => calls.filter((c) => c.url.endsWith('/api/auth/logout')).map((c) => c.headers.Authorization);
    const issued = () => json({ token: 'late-token', token_id: 'tok-9', user_id: 'user-9' });
    // A worker whose poll — or whose read of the account — answers when the test says so.
    const held = (path, answer, stored = {}) => {
        let release;
        const gate = new Promise((resolve) => { release = () => resolve(answer()); });
        const run = worker({ stored: { config: { engineUrl: 'https://engine.test' }, pairing: PAIRING, ...stored },
            routes: (url, init) => {
                if (url.endsWith(path) && !init.headers?.Authorization?.includes('old-token')) return gate;
                return url.endsWith('/api/auth/device/token') ? issued() : null;
            } });
        return { ...run, release };
    };
    const ends = {
        cancel: (run) => run.internals.REQUESTS.CERTIMENS_PAIR_CANCEL(),
        'sign-out': (run) => run.internals.REQUESTS.CERTIMENS_LOGOUT(),
        'new code': (run) => run.internals.REQUESTS.CERTIMENS_PAIR_START({ engineUrl: 'https://engine.test' }),
    };

    for (const [name, end] of Object.entries(ends)) {
        await t.test(`${name}, while the engine is being asked about the code`, async () => {
            const run = held('/api/auth/device/token', issued);
            const advance = run.internals.advancePairing();
            await settle();
            await end(run);
            run.release();
            assert.equal(await advance, null);
            assert.equal(run.storage.read('config').token, undefined, 'nobody is signed in');
            assert.deepEqual(revocations(run.calls), ['Bearer late-token']);
            assert.equal(run.storage.read('pairing')?.deviceCode, name === 'new code' ? 'device-1' : undefined);
        });

        await t.test(`${name}, while the token is being adopted`, async () => {
            const run = held('/api/auth/me', () => json({ id: 'user-9', email: 'a@b.fr' }));
            const advance = run.internals.advancePairing();
            await settle();
            await end(run);
            run.release();
            assert.equal(await advance, null);
            assert.equal(run.storage.read('config').token, undefined);
            assert.ok(revocations(run.calls).includes('Bearer late-token'));
        });
    }

    await t.test('a token held by a pairing that is cancelled is revoked', async () => {
        const run = worker({ stored: { config: { engineUrl: 'https://engine.test' }, pairing: { ...PAIRING, token: 'held', expiresAt: 0 } } });
        await run.internals.REQUESTS.CERTIMENS_PAIR_CANCEL();
        await settle();
        assert.deepEqual(revocations(run.calls), ['Bearer held']);
        assert.equal(await run.internals.advancePairing(), null);
    });

    await t.test('the ids the engine gives with the token are kept', async () => {
        const run = worker({ stored: { config: { engineUrl: 'https://engine.test' }, pairing: PAIRING },
            routes: (url) => (url.endsWith('/api/auth/device/token') ? issued() : null) });
        await run.internals.advancePairing();
        assert.equal(run.storage.read('config').tokenId, 'tok-9', 'not the newest of the list');
        assert.equal(run.storage.read('config').accountId, 'user-9');
    });
});

// One document must not hold the others' measurements back.
test('a document the engine refuses to create is set aside', async (t) => {
    const other = (seq) => sealed(seq, { documentId: 'Other', documentName: 'Autre' });
    const refusing = (name) => (url, init, body) => (init.method === 'POST' && url.endsWith('/api/documents') && body.name.startsWith(name)
        ? json({ error: 'not allowed', code: 'x' }, { status: 403 }) : null);
    const documents = (queue) => [...queue].map((item) => item.documentId).join(' ');

    await t.test('the others leave, its windows wait, and the windows say so', async () => {
        const { internals, storage, calls, time } = worker({ stored: { queue: [window_(0), other(0), window_(1), other(1)] }, routes: refusing('Mémoire') });
        await internals.drain();
        assert.equal(metricsOf(calls).length, 2);
        assert.equal(documents(storage.read('queue')), 'AbC AbC');
        assert.equal([...storage.read('queue')].map((item) => item.window.seq).join(), '0,1', 'in their order');
        const status = await internals.REQUESTS.CERTIMENS_STATUS();
        assert.deepEqual({ ...status.refused }, { count: 1, message: 'not allowed' });
        assert.equal(status.queued, 2);

        // Not asked again at every minute; asked again after a while, or at once by a person.
        const creations = () => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/documents') && c.body.name === 'Mémoire').length;
        await internals.enqueue(other(2));
        await internals.drain();
        assert.equal(creations(), 1);
        assert.equal(metricsOf(calls).length, 3, 'a window behind the refused ones leaves');
        await internals.REQUESTS.CERTIMENS_SEND_NOW();
        assert.equal(creations(), 2);
        time.advance(internals.ASIDE_RETRY_MS / 1000 + 1);
        await internals.drain();
        assert.equal(creations(), 3);
    });

    await t.test('created by hand, it leaves with everything it held', async () => {
        const { internals, storage, calls } = worker({ stored: { queue: [window_(0), window_(1)] }, routes: refusing('Mémoire') });
        await internals.drain();
        await internals.createFileFor('AbC', 'Autre nom', 'Mémoire');
        await internals.drain();
        assert.equal(metricsOf(calls).length, 2);
        assert.equal(storage.read('queue').length, 0);
        assert.equal((await internals.REQUESTS.CERTIMENS_STATUS()).refused, null);
    });

    await t.test('a title the engine refuses does not cost the document: it takes a neutral name', async () => {
        const { internals, calls } = worker({ stored: { queue: [window_()] },
            routes: (url, init, body) => (init.method === 'POST' && url.endsWith('/api/documents') && body.name === 'Mémoire'
                ? json({ error: 'invalid name' }, { status: 400 }) : null) });
        await internals.drain();
        assert.match(calls.filter((c) => c.url.endsWith('/api/documents'))[1].body.name, /^Document \(/);
        assert.equal(metricsOf(calls).length, 1);
    });

    await t.test('an engine that failed or a proxy says nothing of the document: the queue waits', async () => {
        for (const answer of [() => json({ error: 'x' }, { status: 500 }), () => html(403)]) {
            const { internals, storage } = worker({ stored: { queue: [window_()] },
                routes: (url, init) => (init.method === 'POST' && url.endsWith('/api/documents') ? answer() : null) });
            await internals.drain();
            assert.equal(storage.read('status').state, 'offline');
            assert.equal(Object.keys(storage.read('setAside') || {}).length, 0);
        }
    });
});

test('what a page chooses is bounded before it is kept', async (t) => {
    await t.test('titles: their length, their number, and the documents written in stay', async () => {
        const { internals, storage } = worker({ stored: { engineIds: { 'site:mine': 'engine-1' }, titles: { 'site:mine': 'Copie' }, syncedTitles: { 'site:mine': 'Copie' } } });
        await internals.noteTitle('site:long', 'x'.repeat(10_000));
        assert.equal(storage.read('titles')['site:long'].length, 255);
        await internals.noteTitle('site:' + 'x'.repeat(3000), 'T');
        assert.equal(Object.keys(storage.read('titles')).length, 2);
        for (let i = 0; i < internals.TITLES_MAX; i++) await internals.noteTitle(`site:${i}`, 'T');
        assert.ok(Object.keys(storage.read('titles')).length <= internals.TITLES_MAX);
        assert.equal(storage.read('titles')['site:mine'], 'Copie');
    });

    await t.test('a write the browser refuses is said, until one passes', async () => {
        const { internals, storage } = worker({ stored: paired([]) });
        storage.refusal.of = (values) => 'queue' in values;
        await internals.enqueue(window_());
        assert.equal((await internals.REQUESTS.CERTIMENS_STATUS()).storageFailed, true);
        storage.refusal.of = () => false;
        await internals.enqueue(window_());
        assert.equal((await internals.REQUESTS.CERTIMENS_STATUS()).storageFailed, false);
    });
});

test('a permission taken back in the browser\'s settings stops the site', async () => {
    const SITES = ['https://moodle.example.fr/*', 'https://wiki.example.fr/*'];
    const { storage, registered, permissionRemoved } = worker({ stored: { sites: SITES }, granted: (origin) => origin !== SITES[0] });
    permissionRemoved.fn({ origins: [SITES[0]] });
    await settle();
    assert.deepEqual([...storage.read('sites')], [SITES[1]]);
    assert.deepEqual([...registered[0].matches], [SITES[1]]);
});

test('no call that carries the token follows a redirect', async () => {
    const { internals, calls } = worker({ stored: { ...paired([window_()]), telemetry: { started: 1 } }, sessionStored: STARTED });
    await internals.drain();
    await internals.flushTelemetry();
    await internals.REQUESTS.CERTIMENS_LOGOUT();
    assert.ok(calls.length >= 3);
    for (const call of calls) assert.equal(call.redirect, 'error', call.url);
});

// --- THE PROBLEM REPORT ---

// "Signaler un problème" opens the help form of the Certimens space, prefilled with a block that
// describes the agent (docs/moteur.md, "Signaler un problème"). What is pinned here is the
// contract: the address, the fragment, the eleven keys in their order, `unknown` for what the
// worker cannot say — and above all what is never in it.
test('the problem report', async (t) => {
    const ORIGIN = 'chrome-extension://certimens-test-id/';
    const ask = (onMessage, message, sender) => new Promise((resolve) => {
        if (onMessage.fn(message, sender, resolve) !== true) resolve(null);
    });
    // The block a link carries, decoded, as `[key, value]` lines.
    const blockOf = (url) => {
        const fragment = new URL(url).hash;
        const details = new URLSearchParams(fragment.slice(fragment.indexOf('?') + 1)).get('details');
        return details.split('\n').map((line) => [line.slice(0, line.indexOf(': ')), line.slice(line.indexOf(': ') + 2)]);
    };
    const CHROME = {
        brands: [{ brand: 'Not)A;Brand', version: '99' }, { brand: 'Google Chrome', version: '141.0.7390.54' },
            { brand: 'Chromium', version: '141.0.7390.54' }],
    };

    await t.test('the link opens the form in problem mode, on the engine, in the fragment', async () => {
        const { internals } = worker({ navigator: { userAgentData: CHROME } });
        const url = await internals.reportLink();
        assert.match(url, /^https:\/\/engine\.test\/#report\?kind=problem&details=[^&#]+$/);
        // The fragment is the shared declaration, not a spelling of this worker's own.
        assert.ok(url.startsWith(`https://engine.test/${internals.REPORT_FRAGMENT}?`));
    });

    await t.test('eleven lines, in the contract\'s order, every one of them present', async () => {
        const { internals } = worker({
            navigator: { userAgentData: CHROME },
            stored: {
                queue: [window_(0), window_(1), window_(2)], queueSent: 1,
                status: { state: 'offline', reached: false, message: 'Failed to fetch https://engine.test/x' },
                paused: true, telemetry: { 'network.failure': 5, 'error.runtime': 2, 'not.a.word': 7 },
            },
        });
        const lines = blockOf(await internals.reportLink());
        assert.deepEqual(lines.map(([key]) => key), [...internals.REPORT_KEYS]);
        assert.deepEqual([...internals.REPORT_KEYS], ['agent', 'host', 'os', 'language', 'engine', 'signed_in',
            'paused', 'status', 'queued', 'counters', 'at']);
        const values = Object.fromEntries(lines);
        assert.equal(values.agent, `browser/${MANIFEST_VERSION}`, 'the X-Certimens-Agent declaration');
        assert.equal(values.host, 'Chrome 141');
        assert.equal(values.os, 'linux x86-64');
        assert.equal(values.language, 'fr');
        assert.equal(values.engine, 'https://engine.test');
        assert.equal(values.signed_in, 'yes');
        assert.equal(values.paused, 'yes');
        // The state and whether the engine answered — never the status message, which carries
        // an address.
        assert.equal(values.status, 'offline (unreachable)');
        assert.equal(values.queued, '2');
        // Known words only, in the vocabulary's order.
        assert.equal(values.counters, 'error.runtime=2 network.failure=5');
        assert.match(values.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    });

    await t.test('what the worker cannot say is unknown, not guessed', async () => {
        const { internals } = worker({ platform: null, stored: { status: { state: 'offline', reached: true } } });
        const values = Object.fromEntries(blockOf(await internals.reportLink()));
        // No navigator, no client hints, no getBrowserInfo: nothing to name the browser by.
        assert.equal(values.host, 'unknown');
        assert.equal(values.os, 'unknown');
        assert.equal(values.status, 'offline (reached)');
        assert.equal(values.counters, 'none');
        assert.equal(values.queued, '0');
    });

    await t.test('the browser is named by what it says of itself', async () => {
        const cases = [
            [{ browserInfo: { name: 'Firefox', version: '128.0.3' } }, 'Firefox 128'],
            [{ navigator: { userAgentData: { brands: [{ brand: 'Chromium', version: '140' }, { brand: 'Microsoft Edge', version: '140' }, { brand: 'Not=A?Brand', version: '24' }] } } }, 'Edge 140'],
            [{ navigator: { userAgentData: { brands: [{ brand: 'Chromium', version: '139' }] } } }, 'Chromium 139'],
            [{ navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15' } }, 'Safari 18'],
            [{ navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0' } }, 'Firefox 128'],
            [{ navigator: { userAgent: 'SomethingElse/1.0' } }, null],
        ];
        for (const [options, expected] of cases) {
            const { internals } = worker(options);
            assert.equal(await internals.browserName(), expected, JSON.stringify(options));
        }
    });

    await t.test('no token, no device code, no e-mail, no document — even when they are all stored', async () => {
        const { internals } = worker({
            navigator: { userAgentData: CHROME },
            stored: {
                config: { engineUrl: 'https://engine.test/espace/', token: 'secret-api-token', tokenId: 'tok-9',
                    email: 'etudiante@univ-exemple.fr', displayName: 'Camille Martin', language: 'fr' },
                pairing: { deviceCode: 'device-secret', userCode: 'CDFH-JKMN', token: 'pending-secret' },
                queue: [window_(0)], engineIds: { 'AbC': 'engine-1', 'site:moodle.univ-exemple.fr/devoir': 'engine-2' },
                titles: { 'AbC': 'Mémoire de master' }, sites: ['https://moodle.univ-exemple.fr/*'],
            },
        });
        const url = await internals.reportLink();
        const block = decodeURIComponent(url);
        for (const secret of ['secret-api-token', 'tok-9', 'etudiante', 'Camille', 'device-secret', 'CDFH-JKMN',
            'pending-secret', 'AbC', 'engine-1', 'Mémoire', 'moodle', '/espace']) {
            assert.ok(!block.includes(secret), `${secret} is in the report`);
        }
        // The engine is named by its origin alone.
        assert.equal(Object.fromEntries(blockOf(url)).engine, 'https://engine.test');
    });

    await t.test('an engine address the rule refuses sends the link to the default engine', async () => {
        for (const engineUrl of REFUSED) {
            const { internals } = worker({ stored: { config: { engineUrl, token: 'api-token' } } });
            const url = await internals.reportLink();
            assert.ok(url.startsWith('https://monespace.certimens.fr/#report?kind=problem&details='), `${engineUrl}: ${url}`);
        }
    });

    await t.test('the block stays under 1,500 characters, cut on a line, and one value is one line', async () => {
        const { internals } = worker({ navigator: { userAgentData: { brands: [{ brand: 'X\nY', version: '1' }] } } });
        const values = Object.fromEntries(blockOf(await internals.reportLink()));
        assert.equal(values.host, 'X Y 1', 'a newline inside a value would forge a line of its own');

        // Values no host would hand over, every one at its longest.
        const long = Object.fromEntries(internals.REPORT_KEYS.map((key) => [key, 'z'.repeat(5000)]));
        const block = internals.reportBlock(long);
        assert.ok(block.length <= 1500, `${block.length} characters`);
        const lines = block.split('\n');
        assert.ok(lines.length > 1 && lines.length < internals.REPORT_KEYS.length, 'cut, and not to nothing');
        // Whole lines, in order: a line cut in the middle would read as a value that is not.
        lines.forEach((line, i) => assert.ok(line.startsWith(`${internals.REPORT_KEYS[i]}: `) && line.endsWith('z'), line.slice(0, 20)));

        // Nothing given: every key still has its line.
        assert.equal(internals.reportBlock({}), internals.REPORT_KEYS.map((key) => `${key}: unknown`).join('\n'));
    });

    await t.test('the request opens a tab on the link, from a window of ours', async () => {
        const { onMessage, opened } = worker({ navigator: { userAgentData: CHROME } });
        const answer = await ask(onMessage, { type: 'CERTIMENS_REPORT' }, { id: EXTENSION_ID, url: ORIGIN + 'popup.html' });
        assert.equal(answer.ok, true);
        assert.equal(opened.length, 1);
        assert.match(opened[0].url, /^https:\/\/engine\.test\/#report\?kind=problem&details=/);
    });

    await t.test('and never from a sensor, which runs in somebody else\'s page', async () => {
        const { onMessage, opened } = worker();
        const answer = await ask(onMessage, { type: 'CERTIMENS_REPORT' },
            { id: EXTENSION_ID, url: 'https://moodle.univ-exemple.fr/mod/assign/view.php?id=7', tab: { id: 4, windowId: 1 } });
        assert.equal(answer, null);
        assert.deepEqual(opened, []);
    });
});

// --- WHAT THE ENGINE KNEW AND THE AGENT DID NOT SAY ---
//
// Four things read from answers the worker already receives (docs/moteur.md): the token's end
// date, the account's exemption from measurement, a delay the engine asked for, and — in the
// popup, see ui.test.mjs — what it holds of the document. The cases are those of the three other
// agents' suites. Everything read is data from a server whose address the student may change.

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;
// What was started without being awaited — the read of an old install's expiry, the note of an
// exemption — given the turns it needs to land.
const landed = async (internals) => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
    await internals.withLock(() => {});
};
const iso = (ms) => new Date(ms).toISOString();
const tokensRoute = (tokens, extra = () => null) => (url, init, body) => (url.endsWith('/api/auth/tokens')
    ? json(tokens) : extra(url, init, body));

test('the token says when it expires, and the popup says it first', async (t) => {
    const UNPAIRED = { config: { engineUrl: 'https://engine.test' } };

    await t.test('adoption keeps the end date of its own token, beside its id', async () => {
        const { internals, storage } = worker({
            stored: UNPAIRED,
            routes: tokensRoute([{ id: 'tok-9', label: 'this one', expires_at: '2027-06-08T10:00:00+02:00' },
                { id: 'tok-1', label: 'an older one', expires_at: '2026-12-25T00:00:00Z' }]),
        });
        await internals.adoptToken('https://engine.test', 'api-token');
        assert.equal(storage.read('config').tokenId, 'tok-9');
        assert.equal(storage.read('config').tokenExpiresAt, '2027-06-08T08:00:00.000Z');
    });

    await t.test('a token that does not expire, or a date that is not one, is kept as "none"', async () => {
        for (const expires of [undefined, null, '', 'never', 1796724000, '2027', { at: 1 }]) {
            const { internals, storage } = worker({ stored: UNPAIRED, routes: tokensRoute([{ id: 'tok-1', expires_at: expires }]) });
            await internals.adoptToken('https://engine.test', 'api-token');
            assert.equal(storage.read('config').tokenExpiresAt, '', JSON.stringify(expires));
        }
    });

    await t.test('the date read is the token\'s own, never a neighbour\'s', () => {
        const { internals } = worker();
        const tokens = [{ id: 'a', expires_at: '2027-01-01T00:00:00Z' }, null, 'x', { id: 'b' }];
        assert.equal(internals.tokenExpiry(tokens, 'a'), '2027-01-01T00:00:00.000Z');
        assert.equal(internals.tokenExpiry(tokens, 'b'), '');
        assert.equal(internals.tokenExpiry(tokens, 'c'), '');
        assert.equal(internals.tokenExpiry(tokens, ''), '');
        assert.equal(internals.tokenExpiry({ id: 'a', expires_at: '2027-01-01T00:00:00Z' }, 'a'), '', 'not a list');
    });

    await t.test('the warning starts fourteen days before, and not one day earlier', async () => {
        const days = async (expiresAt) => {
            const { internals, time } = worker({ stored: { config: { engineUrl: 'https://engine.test', token: 'api-token',
                tokenId: 'tok-1', tokenExpiresAt: typeof expiresAt === 'number' ? iso(1_000_000 + expiresAt) : expiresAt } } });
            assert.equal(time.now, 1_000_000);
            return (await internals.REQUESTS.CERTIMENS_STATUS()).tokenExpiresInDays;
        };
        assert.equal(internals_days(), 14);
        assert.equal(await days(14 * DAY), 14);
        assert.equal(await days(15 * DAY), null);
        assert.equal(await days(2 * DAY), 2);
        assert.equal(await days(DAY), 1);
        assert.equal(await days(0), 0);
        assert.equal(await days(-2 * DAY), null, 'past its date, the refusal is what speaks');
        assert.equal(await days(''), null, 'a token that does not expire');
        assert.equal(await days('soon'), null);
        function internals_days() {
            return worker().internals.TOKEN_EXPIRY_WARN_DAYS;
        }
    });

    await t.test('days are days of the calendar, not spans of twenty-four hours', () => {
        const { internals } = worker();
        const lateEvening = new Date(2026, 11, 10, 23, 0).getTime();
        // Two hours away, and tomorrow all the same.
        assert.equal(internals.tokenDaysLeft(iso(new Date(2026, 11, 11, 1, 0).getTime()), lateEvening), 1);
        // Forty-seven hours away is the day after tomorrow, not "one day and a bit".
        assert.equal(internals.tokenDaysLeft(iso(new Date(2026, 11, 12, 22, 0).getTime()), lateEvening), 2);
        assert.equal(internals.tokenDaysLeft(iso(new Date(2026, 11, 10, 23, 30).getTime()), lateEvening), 0);
    });

    await t.test('the popup is told a number of days, never the token, its id or its date', async () => {
        const { internals } = worker({ stored: { config: { engineUrl: 'https://engine.test', token: 'api-token',
            tokenId: 'tok-1', tokenExpiresAt: iso(1_000_000 + 3 * DAY) } } });
        const status = await internals.REQUESTS.CERTIMENS_STATUS();
        assert.equal(status.tokenExpiresInDays, 3);
        assert.ok(!JSON.stringify(status).includes('api-token'));
        assert.ok(!('tokenId' in status) && !('tokenExpiresAt' in status) && !('token' in status) && !('config' in status));
    });

    await t.test('nobody signed in is warned of nothing', async () => {
        const { internals } = worker({ stored: { config: { engineUrl: 'https://engine.test', tokenExpiresAt: iso(1_000_000 + DAY) } } });
        assert.equal((await internals.REQUESTS.CERTIMENS_STATUS()).tokenExpiresInDays, null);
    });

    await t.test('pairing again clears it', async () => {
        const { internals, storage } = worker({
            stored: { config: { engineUrl: 'https://engine.test', email: 'a@b.fr', token: 'old', tokenId: 'tok-0', tokenExpiresAt: iso(1_000_000 + DAY) } },
            routes: tokensRoute([{ id: 'tok-1', expires_at: iso(1_000_000 + 180 * DAY) }]),
        });
        await internals.adoptToken('https://engine.test', 'api-token');
        assert.equal(storage.read('config').tokenExpiresAt, iso(1_000_000 + 180 * DAY));
        assert.equal((await internals.REQUESTS.CERTIMENS_STATUS()).tokenExpiresInDays, null);
    });

    const OLD_INSTALL = { config: { engineUrl: 'https://engine.test', email: 'a@b.fr', token: 'api-token', tokenId: 'tok-1' } };
    const listed = (calls) => calls.filter((c) => c.url.endsWith('/api/auth/tokens')).length;

    await t.test('an install paired before reads the list once, when a window asks for the state', async () => {
        const { internals, storage, calls } = worker({
            stored: OLD_INSTALL,
            routes: tokensRoute([{ id: 'tok-0' }, { id: 'tok-1', expires_at: iso(1_000_000 + 5 * DAY) }]),
        });
        const first = await internals.REQUESTS.CERTIMENS_STATUS();
        assert.equal(first.tokenExpiresInDays, null, 'the window does not wait on the engine');
        await landed(internals);
        assert.equal(storage.read('config').tokenExpiresAt, iso(1_000_000 + 5 * DAY));
        assert.equal(storage.read('config').token, 'api-token', 'the rest of the configuration is as it was');
        assert.equal((await internals.REQUESTS.CERTIMENS_STATUS()).tokenExpiresInDays, 5);
        await landed(internals);
        assert.equal(listed(calls), 1, 'once, not at every refresh');
        assert.equal(calls.find((c) => c.url.endsWith('/api/auth/tokens')).headers.Authorization, 'Bearer api-token');
    });

    await t.test('a token with no end date is remembered as asked', async () => {
        const { internals, storage, calls } = worker({ stored: OLD_INSTALL, routes: tokensRoute([{ id: 'tok-1' }]) });
        await internals.learnTokenExpiry();
        assert.equal(storage.read('config').tokenExpiresAt, '');
        // Another run of the worker: the storage says it was asked.
        const next = worker({ stored: { config: storage.read('config') } });
        await next.internals.learnTokenExpiry();
        assert.equal(listed(calls) + listed(next.calls), 1);
    });

    await t.test('an engine that could not be asked leaves the question open, for another run', async () => {
        for (const answer of [() => { throw new Error('Failed to fetch'); }, () => json({ error: 'later' }, { status: 503 }),
            () => json({ error: 'slow down' }, { status: 429 }), () => json({ error: 'no' }, { status: 401 })]) {
            const { internals, storage, calls } = worker({
                stored: OLD_INSTALL, routes: (url) => (url.endsWith('/api/auth/tokens') ? answer() : null),
            });
            await internals.REQUESTS.CERTIMENS_STATUS();
            await landed(internals);
            await internals.REQUESTS.CERTIMENS_STATUS();
            await landed(internals);
            assert.equal(storage.read('config').tokenExpiresAt, undefined);
            assert.equal(listed(calls), 1, 'and it is not asked again at every refresh of this run');
        }
    });

    await t.test('an engine too old for the question has answered it', async () => {
        const { internals, storage } = worker({
            stored: OLD_INSTALL, routes: (url) => (url.endsWith('/api/auth/tokens') ? json({ error: 'not found' }, { status: 404 }) : null),
        });
        await internals.learnTokenExpiry();
        assert.equal(storage.read('config').tokenExpiresAt, '');
    });

    await t.test('a sign-out made while the list was read is not undone by the answer', async () => {
        const run = worker({
            stored: OLD_INSTALL,
            routes: (url) => {
                if (!url.endsWith('/api/auth/tokens')) return null;
                run.storage.map.set('config', { engineUrl: 'https://engine.test' });
                return json([{ id: 'tok-1', expires_at: iso(1_000_000 + DAY) }]);
            },
        });
        await run.internals.learnTokenExpiry();
        assert.equal(run.storage.read('config').token, undefined);
        assert.equal(run.storage.read('config').tokenExpiresAt, undefined);
    });

    await t.test('without a token id there is nothing to look up', async () => {
        const { internals, calls } = worker();
        await internals.learnTokenExpiry();
        assert.equal(listed(calls), 0);
    });
});

test('an account exempt from measurement sends nothing', async (t) => {
    const meRoute = (me) => (url) => (url.endsWith('/api/auth/me') ? json({ email: 'a@b.fr', role: 'student', ...me() }) : null);
    const SIGNED_IN = { config: { engineUrl: 'https://engine.test', email: 'a@b.fr', token: 'api-token' }, engineIds: { 'AbC': 'engine-1' } };

    await t.test('adoption keeps what `me` says, and a window is refused where a signed-out one is', async () => {
        const { internals, storage, calls } = worker({
            stored: { config: { engineUrl: 'https://engine.test' } }, routes: meRoute(() => ({ measurement_exempt: true })),
        });
        await internals.adoptToken('https://engine.test', 'api-token');
        assert.equal(storage.read('config').exempt, true);
        await internals.enqueue(window_());
        await internals.drain();
        assert.equal(storage.read('queue'), undefined, 'nothing is queued');
        assert.equal(metricsOf(calls).length, 0, 'and nothing is sent');
    });

    await t.test('absent, or anything but `true`, is not an exemption', async () => {
        for (const value of [undefined, false, null, 'true', 1]) {
            const { internals, storage } = worker({
                stored: { config: { engineUrl: 'https://engine.test' } }, routes: meRoute(() => ({ measurement_exempt: value })),
            });
            await internals.adoptToken('https://engine.test', 'api-token');
            assert.equal(storage.read('config').exempt, false, JSON.stringify(value));
            await internals.enqueue(window_());
            assert.equal(storage.read('queue').length, 1);
        }
    });

    await t.test('it never reads "synced", and the popup is told so by name', async () => {
        const { internals, storage } = worker({ stored: { ...SIGNED_IN, config: { ...SIGNED_IN.config, exempt: true } } });
        await internals.drain();
        assert.notEqual(storage.read('status').state, 'synced');
        const status = await internals.REQUESTS.CERTIMENS_STATUS();
        assert.equal(status.exempt, true);
    });

    await t.test('every `me` the worker already reads refreshes it, both ways', async () => {
        let exempt = true;
        const { internals, storage, calls } = worker({ stored: SIGNED_IN, routes: meRoute(() => ({ measurement_exempt: exempt })) });
        // The assignment list, which the popup asks for at every opening.
        await internals.REQUESTS.CERTIMENS_ASSIGNMENTS();
        await landed(internals);
        assert.equal(storage.read('config').exempt, true);
        assert.equal(storage.read('config').token, 'api-token');
        await internals.enqueue(window_());
        assert.equal(storage.read('queue'), undefined);
        // The exemption is lifted: the next read says so, and measuring starts again.
        exempt = false;
        await internals.REQUESTS.CERTIMENS_WHOAMI();
        await landed(internals);
        assert.equal(storage.read('config').exempt, false);
        await internals.enqueue(window_());
        await internals.drain();
        assert.equal(metricsOf(calls).length, 1);
    });

    await t.test('no call is made to ask: a drain and a state read `me` not once', async () => {
        const { internals, calls } = worker({ stored: SIGNED_IN });
        await internals.drain();
        await internals.REQUESTS.CERTIMENS_STATUS();
        await landed(internals);
        assert.equal(calls.filter((c) => c.url.endsWith('/api/auth/me')).length, 0);
    });

    await t.test('an answer that lands after a sign-out does not bring the token back', async () => {
        const run = worker({
            stored: SIGNED_IN,
            routes: (url) => {
                if (!url.endsWith('/api/auth/me')) return null;
                run.storage.map.set('config', { engineUrl: 'https://engine.test' });
                return json({ email: 'a@b.fr', role: 'teacher', measurement_exempt: true });
            },
        });
        await run.internals.REQUESTS.CERTIMENS_ASSIGNMENTS();
        await landed(run.internals);
        assert.deepEqual({ ...run.storage.read('config') }, { engineUrl: 'https://engine.test' });
    });

    await t.test('nor is it written onto the account that paired meanwhile', async () => {
        const OTHER = { engineUrl: 'https://engine.test', email: 'c@d.fr', token: 'other-token' };
        const run = worker({
            stored: SIGNED_IN,
            routes: (url) => {
                if (!url.endsWith('/api/auth/me')) return null;
                run.storage.map.set('config', OTHER);
                return json({ email: 'a@b.fr', role: 'teacher', measurement_exempt: true });
            },
        });
        await run.internals.REQUESTS.CERTIMENS_ASSIGNMENTS();
        await landed(run.internals);
        assert.deepEqual({ ...run.storage.read('config') }, OTHER);
    });

    await t.test('signing out forgets it with the account', async () => {
        const { internals, storage } = worker({ stored: { ...SIGNED_IN, config: { ...SIGNED_IN.config, exempt: true, tokenExpiresAt: '' } } });
        await internals.REQUESTS.CERTIMENS_LOGOUT();
        assert.deepEqual(Object.keys(storage.read('config')).sort(), ['engineUrl', 'language']);
    });
});

test('the queue made visible', async (t) => {
    await t.test('how many windows wait, and since when the oldest of them does', async () => {
        const { internals } = worker({ stored: { ...paired([window_(0), window_(1), window_(2)]), queueSent: 1 } });
        const status = await internals.REQUESTS.CERTIMENS_STATUS();
        assert.equal(status.queued, 2);
        assert.equal(status.queuedSince, AT + 5000, 'the head past the cursor, not a window already sent');
    });

    await t.test('nothing waiting, or a head this build did not write, gives no instant', async () => {
        assert.equal((await worker({ stored: paired([]) }).internals.REQUESTS.CERTIMENS_STATUS()).queuedSince, null);
        const odd = worker({ stored: paired([{ documentId: 'x', window: { at: 'yesterday' } }]) });
        assert.equal((await odd.internals.REQUESTS.CERTIMENS_STATUS()).queuedSince, null);
    });

    await t.test('"send now" runs the drain and answers the state it leaves', async () => {
        const { internals, storage, calls } = worker({ stored: { ...paired([window_()]), status: { state: 'offline' } } });
        const status = await internals.REQUESTS.CERTIMENS_SEND_NOW();
        assert.equal(metricsOf(calls).length, 1);
        assert.equal(status.queued, 0);
        assert.equal(status.status.state, 'synced');
        assert.equal(storage.read('queue').length, 0);
    });

    await t.test('it is the same drain: a token the engine refuses is still a refusal', async () => {
        const { internals, storage } = worker({
            stored: paired([window_()]), metrics: () => json({ error: 'no' }, { status: 401 }),
        });
        const status = await internals.REQUESTS.CERTIMENS_SEND_NOW();
        assert.equal(status.status.state, 'auth_error');
        assert.equal(storage.read('queue').length, 1, 'and the window waits');
    });

    await t.test('a sensor cannot ask for it', async () => {
        const { onMessage, calls } = worker({ stored: paired([window_()]) });
        const answered = onMessage.fn({ type: 'CERTIMENS_SEND_NOW' },
            { id: EXTENSION_ID, url: 'https://moodle.univ-exemple.fr/x', tab: { id: 4 } }, () => {});
        assert.equal(answered, false);
        assert.deepEqual(calls, []);
    });

    await t.test('signing out tries once more to send what waits, before it clears it', async () => {
        const { internals, storage, calls } = worker({
            stored: { ...paired([window_()], { signedIn: true }), config: { engineUrl: 'https://engine.test', token: 'api-token', tokenId: 'tok-1' },
                status: { state: 'offline', reached: true, retryAt: 1_000_000 + 5 * MINUTE } },
        });
        await internals.REQUESTS.CERTIMENS_LOGOUT();
        const order = calls.map((c) => (c.url.endsWith('/metrics') ? 'metrics' : c.url.endsWith('/api/auth/logout') ? 'revoke' : 'other'));
        assert.deepEqual(order.filter((step) => step !== 'other'), ['metrics', 'revoke'], 'under the token that measured it');
        assert.equal(storage.read('queue'), undefined);
    });

    await t.test('and with nothing waiting it sends nothing', async () => {
        const { internals, calls } = worker({ stored: paired([], { signedIn: true }) });
        await internals.REQUESTS.CERTIMENS_LOGOUT();
        assert.deepEqual(calls.map((c) => c.url), ['https://engine.test/api/auth/logout']);
    });
});

test('Retry-After is honoured, and never trusted', async (t) => {
    await t.test('seconds or an HTTP date, clamped to [1 s, 15 min]; anything else is null', () => {
        const { internals } = worker();
        const NOW = Date.parse('2026-12-10T12:00:00Z');
        const ms = (value) => internals.retryAfterMs(value, NOW);
        assert.equal(internals.RETRY_AFTER_MAX_MS, 15 * MINUTE);
        assert.equal(ms('120'), 120_000);
        assert.equal(ms(' 30 '), 30_000);
        assert.equal(ms('Thu, 10 Dec 2026 12:05:00 GMT'), 5 * MINUTE);
        // The clamp, at both ends.
        assert.equal(ms('0'), 1000);
        assert.equal(ms('86400'), 15 * MINUTE);
        assert.equal(ms('99999999999999999999999'), 15 * MINUTE);
        assert.equal(ms('Thu, 10 Dec 2026 11:00:00 GMT'), 1000, 'a date already past');
        assert.equal(ms('Fri, 11 Dec 2026 12:00:00 GMT'), 15 * MINUTE);
        for (const unreadable of [null, undefined, '', '  ', '-5', '1.5', '1e3', '0x10', 'soon', '12 seconds', 120,
            '2026-12-10T12:05:00Z', 'Thu, 10 Dec 2026 12:05:00', 'application/json', {}]) {
            assert.equal(ms(unreadable), null, JSON.stringify(unreadable));
        }
    });

    const limited = (status, headers) => () => json({ error: 'not now' }, { status, headers });

    for (const status of [429, 503]) {
        await t.test(`a ${status} that says when: the queue waits until then, whoever wakes the worker`, async () => {
            let answer = limited(status, { 'Retry-After': '120' });
            const { internals, storage, calls, time } = worker({ stored: paired([window_()]), metrics: (body) => answer(body) });
            await internals.drain();
            const stored = storage.read('status');
            assert.equal(stored.state, 'offline');
            assert.equal(stored.reached, true);
            assert.equal(stored.retryAt, time.now + 120_000);
            assert.equal((await internals.REQUESTS.CERTIMENS_STATUS()).retryAt, time.now + 120_000);

            // The alarm, and a window just sealed: neither insists.
            answer = () => json(null);
            await internals.drain();
            await internals.enqueue(window_(1));
            await internals.drain();
            assert.equal(metricsOf(calls).length, 1);
            assert.equal(storage.read('status').retryAt, stored.retryAt, 'the status is left as it stands');
            assert.equal(storage.read('queue').length, 2);
            // A window queued behind an engine that answered was not written offline.
            assert.equal(storage.read('queue')[1].offline, undefined);

            // The delay is over: the next alarm sends, and a send that succeeds clears it.
            time.advance(121);
            await internals.drain();
            assert.equal(storage.read('queue').length, 0);
            assert.equal(storage.read('status').state, 'synced');
            assert.equal(storage.read('status').retryAt, undefined);
            assert.equal((await internals.REQUESTS.CERTIMENS_STATUS()).retryAt, null);
        });
    }

    await t.test('the delay is in the stored status: another run of the worker reads it there', async () => {
        const first = worker({ stored: paired([window_()]), metrics: limited(429, { 'Retry-After': '600' }) });
        await first.internals.drain();
        const next = worker({ stored: Object.fromEntries(first.storage.map) });
        await next.internals.drain();
        assert.equal(metricsOf(next.calls).length, 0);
    });

    await t.test('"send now" does not wait: a person asked', async () => {
        const { internals, calls, storage } = worker({
            stored: { ...paired([window_()]), status: { state: 'offline', reached: true, retryAt: 1_000_000 + 10 * MINUTE } },
        });
        await internals.drain();
        assert.equal(metricsOf(calls).length, 0);
        await internals.REQUESTS.CERTIMENS_SEND_NOW();
        assert.equal(metricsOf(calls).length, 1);
        assert.equal(storage.read('status').retryAt, undefined);
    });

    await t.test('without the header, or on another answer, nothing changes', async () => {
        for (const answer of [limited(429, {}), limited(503, { 'Retry-After': 'soon' }), limited(500, { 'Retry-After': '120' })]) {
            const { internals, storage, calls } = worker({ stored: paired([window_()]), metrics: answer });
            await internals.drain();
            assert.equal(storage.read('status').retryAt, undefined);
            await internals.drain();
            assert.equal(metricsOf(calls).length, 2, 'tried again at the next turn, as before');
        }
    });

    await t.test('a day asked for is fifteen minutes waited', async () => {
        const { internals, storage, time } = worker({ stored: paired([window_()]), metrics: limited(429, { 'Retry-After': '86400' }) });
        await internals.drain();
        assert.equal(storage.read('status').retryAt, time.now + 15 * MINUTE);
    });

    await t.test('an instant no clamp could have written is not waited for', async () => {
        // A clock set back, or a storage that holds something else.
        for (const retryAt of [1_000_000 + 16 * MINUTE, Number.MAX_SAFE_INTEGER, 'later', null]) {
            const { internals, calls } = worker({ stored: { ...paired([window_()]), status: { state: 'offline', reached: true, retryAt } } });
            await internals.drain();
            assert.equal(metricsOf(calls).length, 1, String(retryAt));
        }
    });

    await t.test('a new pairing clears it', async () => {
        const { internals, storage } = worker({
            stored: { ...paired([]), status: { state: 'offline', reached: true, retryAt: 1_000_000 + 10 * MINUTE } },
        });
        await internals.adoptToken('https://engine.test', 'api-token');
        assert.equal(storage.read('status').retryAt, undefined);
    });

    await t.test('a pairing poll told to wait is not asked again before the delay', async () => {
        const PAIRING = { engineUrl: 'https://engine.test', deviceCode: 'device-1', userCode: 'CDFH-JKMN', expiresAt: 1_000_000 + 10 * MINUTE };
        let answer = () => json({ error: 'too many requests' }, { status: 429, headers: { 'Retry-After': '120' } });
        const { internals, storage, calls, time } = worker({
            stored: { config: { engineUrl: 'https://engine.test' }, pairing: PAIRING },
            routes: (url) => (url.endsWith('/api/auth/device/token') ? answer() : null),
        });
        const polls = () => calls.filter((c) => c.url.endsWith('/api/auth/device/token')).length;
        assert.equal(await internals.advancePairing(), null);
        assert.equal(storage.read('pairing').retryAt, time.now + 120_000, 'kept with the pairing: the worker may stop');
        assert.equal(storage.read('pairing').deviceCode, 'device-1');
        // The alarm a minute later, the popup opening: the code is still there, and not asked about.
        time.advance(60);
        assert.equal(await internals.advancePairing(), null);
        assert.equal(polls(), 1);
        const shown = await internals.REQUESTS.CERTIMENS_PAIR_STATE();
        assert.equal(shown.pairing.userCode, 'CDFH-JKMN');
        assert.ok(!('retryAt' in shown.pairing) && !('deviceCode' in shown.pairing));
        assert.equal(polls(), 1);
        time.advance(61);
        answer = () => json({ token: 'api-token' });
        const me = await internals.advancePairing();
        assert.equal(me.email, 'a@b.fr');
        assert.equal(polls(), 2);
    });

    await t.test('a 429 that names no delay is polled again at the next turn, as before', async () => {
        const PAIRING = { engineUrl: 'https://engine.test', deviceCode: 'device-1', userCode: 'CDFH-JKMN', expiresAt: 1_000_000 + 10 * MINUTE };
        const { internals, storage, calls } = worker({
            stored: { config: { engineUrl: 'https://engine.test' }, pairing: PAIRING },
            routes: (url) => (url.endsWith('/api/auth/device/token') ? json({ error: 'too many' }, { status: 429 }) : null),
        });
        await internals.advancePairing();
        await internals.advancePairing();
        assert.equal(calls.filter((c) => c.url.endsWith('/api/auth/device/token')).length, 2);
        assert.equal(storage.read('pairing').retryAt, undefined);
    });

    await t.test('a pairing cancelled while its poll was in flight is not written back', async () => {
        const PAIRING = { engineUrl: 'https://engine.test', deviceCode: 'device-1', userCode: 'CDFH-JKMN', expiresAt: 1_000_000 + 10 * MINUTE };
        const run = worker({
            stored: { config: { engineUrl: 'https://engine.test' }, pairing: PAIRING },
            routes: (url) => {
                if (!url.endsWith('/api/auth/device/token')) return null;
                run.storage.map.delete('pairing');
                return json({ error: 'too many' }, { status: 429, headers: { 'Retry-After': '120' } });
            },
        });
        await run.internals.advancePairing();
        assert.equal(run.storage.read('pairing'), undefined);
    });
});

// A handout as the engine serves one: bytes, under the type of its extension.
function file(bytes, { type = 'application/pdf', length = bytes.length } = {}) {
    const sent = { 'content-type': type, 'content-length': String(length) };
    return {
        ok: true, status: 200, statusText: 'OK',
        headers: { get: (name) => sent[String(name).toLowerCase()] ?? null },
        arrayBuffer: () => Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
        json: () => Promise.reject(new SyntaxError('not JSON')),
    };
}

test('the statement of the assignment a document answers', async (t) => {
    const STORED = { config: { engineUrl: 'https://engine.test', email: 'a@b.fr', token: 'api-token' }, signedIn: true };
    const ASSIGNMENT = 'https://engine.test/api/assignments/assign-1';
    const answers = (table) => (url) => (Object.hasOwn(table, url) ? table[url] : null);
    const telemetry = (storage) => ({ ...(storage.read('telemetry') || {}) });

    await t.test('the description comes back as text, with the handouts by name and size', async () => {
        const { internals, calls } = worker({ stored: STORED, routes: answers({
            [ASSIGNMENT]: json({ id: 'assign-1', title: 'Dissertation', deadline: '2026-12-18T17:00:00Z',
                description: '<p>Rédigez <em>deux</em> parties.</p><script>alert(1)</script>' }),
            [ASSIGNMENT + '/attachments']: json([{ id: 'att-1', name: 'sujet.pdf', content_type: 'application/pdf', size: 2048 }]),
        }) });
        const { statement } = await internals.REQUESTS.CERTIMENS_STATEMENT({ assignmentId: 'assign-1' });
        assert.deepEqual(JSON.parse(JSON.stringify(statement)), {
            title: 'Dissertation', deadline: '2026-12-18T17:00:00.000Z', examMinutes: null, examAgents: null, waiting: false,
            text: 'Rédigez deux parties.', attachments: [{ id: 'att-1', name: 'sujet.pdf', size: 2048 }],
        });
        // Under the token, declared as the agent, and following no redirect.
        for (const call of calls) {
            assert.equal(call.method, 'GET');
            assert.equal(call.headers.Authorization, 'Bearer api-token');
            assert.equal(call.redirect, 'error');
        }
    });

    await t.test('an exam the teacher has not started: said, and the handouts are not even asked for', async () => {
        const { internals, calls } = worker({ stored: STORED, routes: answers({
            [ASSIGNMENT]: json({ id: 'assign-1', title: 'Partiel', description: '', exam_minutes: 90, exam_waiting: true }),
        }) });
        const { statement } = await internals.REQUESTS.CERTIMENS_STATEMENT({ assignmentId: 'assign-1' });
        assert.equal(statement.waiting, true);
        assert.equal(statement.text, '');
        assert.deepEqual(calls.map((call) => call.url), [ASSIGNMENT]);
    });

    await t.test('an assignment that has not started, or is gone, is a 404 — an answer, not a refusal counted', async () => {
        const { internals, storage } = worker({ stored: STORED, routes: answers({
            [ASSIGNMENT]: json({ error: 'not found', code: 'not_found' }, { status: 404 }),
        }) });
        await assert.rejects(internals.REQUESTS.CERTIMENS_STATEMENT({ assignmentId: 'assign-1' }), (err) => err.status === 404);
        assert.equal(telemetry(storage)['error.rejected'], undefined);
    });

    await t.test('handouts refused or missing leave a statement without them', async () => {
        for (const status of [403, 404]) {
            const { internals, storage } = worker({ stored: STORED, routes: answers({
                [ASSIGNMENT]: json({ id: 'assign-1', title: 'Dissertation', description: '' }),
                [ASSIGNMENT + '/attachments']: json({ error: 'no', code: 'exam_not_started' }, { status }),
            }) });
            const { statement } = await internals.REQUESTS.CERTIMENS_STATEMENT({ assignmentId: 'assign-1' });
            assert.deepEqual([...statement.attachments], []);
            assert.equal(statement.text, '');
            assert.equal(telemetry(storage)['error.rejected'], undefined);
        }
    });

    await t.test('an engine that fails is still a failure', async () => {
        const { internals } = worker({ stored: STORED, routes: answers({
            [ASSIGNMENT]: json({ id: 'assign-1', title: 'Dissertation' }),
            [ASSIGNMENT + '/attachments']: json({ error: 'boom' }, { status: 500 }),
        }) });
        await assert.rejects(internals.REQUESTS.CERTIMENS_STATEMENT({ assignmentId: 'assign-1' }), (err) => err.status === 500);
    });

    await t.test('an identifier that is not one never reaches a path', async () => {
        const { internals, calls } = worker({ stored: STORED });
        for (const id of ['../auth/tokens', 'a/b', '', null, 'x'.repeat(65), 'a?b']) {
            await assert.rejects(internals.REQUESTS.CERTIMENS_STATEMENT({ assignmentId: id }), (err) => err.status === 404);
            await assert.rejects(internals.REQUESTS.CERTIMENS_STATEMENT_ATTACHMENT({ assignmentId: 'assign-1', attachmentId: id }));
            await assert.rejects(internals.REQUESTS.CERTIMENS_STATEMENT_ATTACHMENT({ assignmentId: id, attachmentId: 'att-1' }));
        }
        assert.equal(calls.length, 0);
    });

    await t.test('a handout is downloaded under the token and handed over as bytes', async () => {
        const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);
        const { internals, calls } = worker({ stored: STORED, routes: answers({ [ASSIGNMENT + '/attachments/att-1']: file(bytes) }) });
        const res = await internals.REQUESTS.CERTIMENS_STATEMENT_ATTACHMENT({ assignmentId: 'assign-1', attachmentId: 'att-1' });
        assert.deepEqual([...Buffer.from(res.bytes, 'base64')], [...bytes]);
        assert.equal(calls[0].headers.Authorization, 'Bearer api-token');
        assert.equal(calls[0].redirect, 'error');
    });

    await t.test('refused while the exam has not started: the engine\'s code reaches the popup', async () => {
        const { internals } = worker({ stored: STORED, routes: answers({
            [ASSIGNMENT + '/attachments/att-1']: json({ error: 'not started', code: 'exam_not_started' }, { status: 403 }),
        }) });
        await assert.rejects(internals.readAttachment('assign-1', 'att-1'), (err) => err.status === 403 && err.code === 'exam_not_started');
    });

    await t.test('a page in the engine\'s place, or more than a handout can weigh, is no handout', async () => {
        const portal = worker({ stored: STORED, routes: answers({ [ASSIGNMENT + '/attachments/att-1']: html(200) }) });
        await assert.rejects(portal.internals.readAttachment('assign-1', 'att-1'), (err) => err.code === 'not_json');
        const small = new Uint8Array(4);
        const announced = worker({ stored: STORED, routes: answers({
            [ASSIGNMENT + '/attachments/att-1']: file(small, { length: portal.internals.STATEMENT_MAX_BYTES + 1 }),
        }) });
        await assert.rejects(announced.internals.readAttachment('assign-1', 'att-1'), (err) => err.status === 413);
    });

    await t.test('a sensor cannot ask for either', async () => {
        const { onMessage, calls } = worker({ stored: STORED });
        for (const type of ['CERTIMENS_STATEMENT', 'CERTIMENS_STATEMENT_ATTACHMENT']) {
            let answered = null;
            onMessage.fn({ type, assignmentId: 'assign-1', attachmentId: 'att-1' },
                { id: EXTENSION_ID, url: 'https://moodle.example/page', tab: { id: 3 } }, (res) => { answered = res; });
            await new Promise((resolve) => setImmediate(resolve));
            assert.ok(!answered || answered.ok === false, type);
        }
        assert.equal(calls.length, 0);
    });
});
