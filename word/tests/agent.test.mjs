// Sending to the engine from the Word add-in (src/agent.js).
//
// What this file covers is what leaves, not the network: who the add-in says it is, which
// document a file feeds, and the body of a measurement — one shape, pinned here byte for byte,
// because the engine refuses anything else and a window refused is a window lost.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, load, officeGlobals } from './helpers/sandbox.mjs';
import { ALLOWED, REFUSED } from './helpers/engine-url.mjs';

const INTERNALS = ['verificationUri', 'uuid', 'save', 'load', 'timeoutSignal', 'takeLease', 'LEASE_MS', 'startPairing', 'pollPairing', 'adoptToken', 'revokeToken', 'pushItem', 'getState', 'getConfig',
    'updatedVersion', 'engineUrlAllowed', 'documentId', 'resumeEngineDocument', 'stampEngineDocument',
    'startResume', 'createFileFor', 'enqueue', 'drain', 'countEvent', 'flushTelemetry', 'noteLaunch',
    'watchErrors', 'watchOtherPanes', 'countRuntimeError', 'faultOf', 'logout', 'docInfo', 'documentName', 'startAgent',
    'movedDocumentPending', 'movedDocumentQuestion', 'settleRelocation', 'onDocumentIdChange', 'TELEMETRY_EVENTS', 'TELEMETRY_FLUSH_MS', 'TELEMETRY_MAX_COUNT', 'MAX_QUEUE',
    'retryAfterMs', 'tokenDaysLeft', 'tokenExpiry', 'learnTokenExpiry', 'accountNotices', 'syncView', 'sendNow',
    'isClosed', 'measuring', 'accountEpoch', 'onAccountChange', 'listAssignments', 'onStatusChange', 'TOKEN_EXPIRY_WARN_DAYS', 'RETRY_AFTER_MAX_MS',
    'reportLink', 'reportValues', 'reportBlock', 'REPORT_KEYS', 'REPORT_FRAGMENT', 'submitDocument', 'readStatement'];
const PREFIX = 'certimens.';

function fakeStorage(initial = {}) {
    const map = new Map(Object.entries(initial).map(([k, v]) => [PREFIX + k, JSON.stringify(v)]));
    return {
        map,
        getItem: (key) => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => map.set(key, value),
        removeItem: (key) => map.delete(key),
        read: (key) => (map.has(PREFIX + key) ? JSON.parse(map.get(PREFIX + key)) : undefined),
    };
}

// `headers` are the response's own, beside its content type — and only the ones the engine
// *exposes* to another origin (`Date` and `Retry-After`): a header nobody set reads null, which
// is also what this pane gets from an engine that sends one without exposing it.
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

// The open Word document, as Office hands it over: its custom properties — where the identity
// and the engine document it feeds are written, under the names the LibreOffice agent reads —
// and the requirement set that decides whether they exist at all.
function wordDocument({ properties = {}, customProperties = true, answers = true, url = 'https://sp.test/Documents/Mémoire.docx',
    diagnostics = { host: 'Word', platform: 'PC', version: '16.0.18129.20158' } } = {}) {
    const props = { ...properties };
    const settings = {};
    const Office = {
        context: {
            document: {
                url,
                settings: {
                    get: (key) => settings[key],
                    set: (key, value) => { settings[key] = value; },
                    saveAsync: (callback) => callback(),
                },
            },
            requirements: { isSetSupported: (set, version) => customProperties && set === 'WordApi' && version === '1.3' },
            // Which Word this is, for the problem report: absent on a Word too old to say.
            ...(diagnostics ? { diagnostics } : {}),
        },
    };
    const Word = {
        // `answers: false` is a document Word will not hand over — closed under the pane's
        // feet, or locked by the host.
        run: (body) => (answers ? body({
            document: {
                properties: {
                    customProperties: {
                        getItemOrNullObject: (name) => ({
                            isNullObject: !(name in props),
                            value: props[name],
                            load: () => {},
                        }),
                        add: (name, value) => { props[name] = value; },
                    },
                },
            },
            sync: () => Promise.resolve(),
        }) : Promise.reject(new Error('document unavailable'))),
    };
    return { Office, Word, props, settings };
}

// agent loads the shipped script with the globals it expects from its siblings (i18n.js, config)
// and from the browser. `routes` answers one request each; `metrics` is the answer to a
// measurement push, which a test can change between attempts. `documents` is what the engine
// holds, for the file that names the one it feeds. `me` is the answer to "whose token is this",
// the one call here that an engine never answers without knowing the caller. `dictionary` loads
// the shared i18n.js in front, as taskpane.html does, in place of a `t` that hands the key back:
// for the tests that are about the sentence the student reads.
function agent({ stored = {}, metrics = () => json(null), device = null, webview = {}, devicePoll = () => json({ token: 'api-token' }),
    documents = {}, documentStatus = 0, role = 'student', document: doc = wordDocument(),
    telemetry = () => json(null, { status: 202 }), down = false, creation = () => null, update = () => null,
    me = () => json({ email: 'a@b.fr', display_name: 'A B', language: 'fr', role }), dictionary = false,
    tokens = () => json([{ id: 'tok-1', label: 'Complément Word — 2026-10-10' }]),
    revoke = () => json(null, { status: 204 }),
    // What a test makes the engine answer to one address; null leaves it to the routes below.
    routes = () => null,
    // By default an engine older than an agent's own sign-out: it is revoked by its id.
    logout = () => json({ code: 'agent_scope_forbidden', error: 'forbidden' }, { status: 403 }) } = {}) {
    const time = clock();
    const storage = fakeStorage(stored);
    const calls = [];
    // What the pane listens for on its window: its uncaught errors.
    const windowListeners = new Map();
    const fetchStub = (url, init) => {
        const body = init.body ? JSON.parse(init.body) : null;
        // `raw` is the body as it left: the key order and the absence of indentation are part
        // of the contract, and neither survives being parsed.
        calls.push({ url, method: init.method, body, raw: init.body, headers: init.headers || {}, signal: init.signal, redirect: init.redirect });
        // No network at all: what a fetch does offline, or on a DNS or TLS failure — or, with
        // `down: 'timeout'`, what the call's own signal does when its delay runs out.
        if (down === 'timeout') return Promise.reject(Object.assign(new Error('signal timed out'), { name: 'TimeoutError' }));
        if (down) return Promise.reject(new TypeError('Failed to fetch'));
        const routed = routes(url, init);
        if (routed) return Promise.resolve(routed);
        if (url.endsWith('/faro/agents') || url.endsWith('/faro/agents/anonymous')) return Promise.resolve(telemetry(body));
        // No password anywhere: the add-in asks for a code, polls, then reads who the token
        // belongs to. See the pairing section of the agent.
        if (url.endsWith('/api/auth/device')) {
            if (device) return Promise.resolve(device());
            return Promise.resolve(json({
                device_code: 'device-1', user_code: 'CDFH-JKMN',
                verification_uri: 'https://engine.test/device',
                verification_uri_complete: 'https://engine.test/device?code=CDFH-JKMN',
                expires_in: 600, interval: 5,
            }));
        }
        if (url.endsWith('/api/auth/device/token')) return Promise.resolve(devicePoll());
        if (url.endsWith('/api/auth/logout')) return Promise.resolve(logout());
        if (url.endsWith('/api/auth/me')) return Promise.resolve(me());
        if (init.method === 'GET' && /\/api\/documents\/[^/]+$/.test(url)) {
            if (documentStatus) return Promise.resolve(json({ error: 'refused' }, { status: documentStatus }));
            const id = url.split('/').pop();
            return Promise.resolve(id in documents
                ? json({ id, name: documents[id], user_id: 'u1' })
                : json({ error: 'not found' }, { status: 404 }));
        }
        // The account's tokens, newest first: the one just handed out, and when it expires.
        if (url.endsWith('/api/auth/tokens')) return Promise.resolve().then(tokens);
        if (init.method === 'DELETE') return Promise.resolve(revoke(url));
        if (url.endsWith('/metrics')) return Promise.resolve(metrics(body, url));
        // A creation or an update the test wants refused; otherwise it goes through like any other.
        const refused = init.method === 'POST' && url.endsWith('/api/documents') ? creation(body)
            : init.method === 'PUT' ? update(body) : null;
        return Promise.resolve(refused || json({ id: 'engine-1' }));
    };
    let minted = 0;
    const globals = {
        ...officeGlobals(time),
        ...doc,
        localStorage: storage,
        fetch: fetchStub,
        // UUID-shaped: what the add-in mints, it reads back and checks the shape of.
        crypto: { randomUUID: () => `0000000${minted++}-0000-4000-8000-000000000000` },
        ...(dictionary ? {} : { t: (key) => key, dateLocale: () => 'fr-FR', currentLanguage: () => 'en' }),
        window: { addEventListener: (type, fn) => windowListeners.set(type, fn) },
        // What a call's limit is made of: here, a record of the delay it was given.
        AbortSignal: { timeout: (ms) => ({ timeoutMs: ms }) },
        location: { origin: 'https://certimens.fr', href: 'https://certimens.fr/plugins/word/taskpane.html' },
        navigator: { onLine: true },
        // What a test says this webview has or lacks, over the defaults above.
        ...webview,
    };
    return { storage, calls, time, windowListeners, properties: doc.props, settings: doc.settings,
        // report.js before agent.js, as taskpane.html lists them: a link into the extension, and
        // the same block its service worker builds.
        internals: load([...(dictionary ? [new URL('../src/i18n.js', import.meta.url)] : []),
            new URL('../src/rules.js', import.meta.url), new URL('../src/report.js', import.meta.url), new URL('../src/agent.js', import.meta.url)],
        { globals, expose: dictionary ? [...INTERNALS, 'MESSAGES'] : INTERNALS }) };
}

// The engine stores what measured a window and flags a push that names nothing, so this header
// is not an extra: omitting it would raise a signal on every honest window written in Word.
//
// It matters more here than for the three others. The pane and the engine's own editor are both
// pages in a browser, indistinguishable by their transport signature: without this declaration,
// nothing could say which of the two wrote a copy.
test('every call names this agent', async () => {
    const { calls, internals } = agent({ stored: PAIRED });

    await internals.pushItem(internals.getConfig(), internals.getState(), WINDOW);

    const pushed = calls.filter((c) => c.url.endsWith('/metrics'));
    assert.ok(pushed.length, 'no measurement sent');
    for (const call of pushed) {
        // A checkout still holds the build placeholder, which is the agent not knowing its own
        // build: it then sends its kind alone, which the engine accepts. `make build` stamps the
        // version in, so what is pinned here is the shape and not the number.
        assert.match(call.headers['X-Certimens-Agent'], /^word(\/[A-Za-z0-9._+-]{1,32})?$/);
    }
    assert.ok(calls.every((c) => c.headers['X-Certimens-Agent']));
});

test('pairing asks for no password and keeps the token returned', async () => {
    const { storage, calls, internals } = agent();

    const pairing = await internals.startPairing('https://engine.test');
    assert.equal(pairing.userCode, 'CDFH-JKMN');
    // What the add-in calls itself, shown to the student at the moment they confirm.
    assert.equal(calls[0].body.client, 'pair.clientWord');

    const token = await internals.pollPairing(pairing);
    await internals.adoptToken(pairing.engineUrl, token);

    const config = storage.read('config');
    assert.equal(config.token, 'api-token');
    assert.equal(config.tokenId, 'tok-1');
    assert.equal(config.displayName, 'A B');
    // Nothing resembling a password was ever sent.
    assert.ok(!calls.some((call) => call.body && 'password' in call.body));
});

test('as long as nobody has confirmed, pairing answers "not yet" rather than an error', async () => {
    const { internals } = agent({
        devicePoll: () => json({ code: 'device_authorization_pending', error: 'not yet' }, { status: 400 }),
    });

    const pairing = await internals.startPairing('https://engine.test');

    // null, not a throw: the add-in keeps asking. A refusal that is not "not yet" — an expired
    // code, a refusal — does throw, and the pane shows it.
    assert.equal(await internals.pollPairing(pairing), null);
});

test('a pairing polled too often waits longer, it does not give up', async () => {
    // A 429 comes from the rate limiter, not from the exchange: two students pairing from the
    // same institution address are enough to hit it. Reading it as a failure would drop a code
    // its owner is about to confirm.
    const { internals } = agent({ devicePoll: () => json({ error: 'too many requests' }, { status: 429 }) });

    const pairing = await internals.startPairing('https://engine.test');
    const interval = pairing.interval;

    assert.equal(await internals.pollPairing(pairing), null);
    // And the next attempt waits longer, as RFC 8628 requires.
    assert.ok(pairing.interval > interval);
});

test('a refused pairing is told in the student\'s language', async () => {
    // The engine answers in English, its only language. This is the one moment the student is
    // waiting in front of a screen: the sentence they read must say what happened.
    const { internals } = agent({
        devicePoll: () => json({ code: 'device_denied', error: 'this authorization was refused' }, { status: 401 }),
    });

    const pairing = await internals.startPairing('https://engine.test');

    await assert.rejects(() => internals.pollPairing(pairing), (err) => err.message === 'pair.denied');
});

// One sealed window, as the sensor queues it: where it goes (the document, its name), then the
// window itself, under the names the engine reads.
const WINDOW = {
    documentId: 'doc1',
    documentName: 'Mémoire.docx',
    session: 'p3Vq0hJmR2aXw9LkT1yZ5g',
    seq: 4,
    at: 1794478471120,
    mono: 61050,
    ms: 2000,
    why: 'idle',
    active: 1800,
    runs: [['gap', 5750], ['type', 12, 0], ['move', 2], ['paste', 73], ['self', 40], ['other', 1, 0]],
    counts: { corrections: 1, reformulations: 0, revisions: 1, jumps: 2 },
    text: { len: 96, since: 3, at: 11, cut: 0, add: 85, kept: 0 },
    sum: { keys: 40, chars: 73, pastes: 1 },
};

const PAIRED = { signedIn: true, engineIds: { doc1: 'engine-1' }, config: { engineUrl: 'https://engine.test', token: 'api-token' } };

// --- the file says which document it feeds ---
//
// A dissertation begun in Writer and carried on in Word is one piece of work. What makes it one
// record is written in the file itself, in the custom properties every editor reads, and taken
// back here — which is the one place where something read out of a student's file decides which
// document the engine is asked for.
const UUID = '0000000a-0000-4000-8000-000000000000';
const SOURCE = 'https://sp.test/Documents/Mémoire.docx';
const CARRIED = { CertimensDocumentId: UUID, CertimensEngineDocument: 'f9' };

test('the identity is written in the file, under the name the other agents read', async () => {
    const { properties, internals } = agent();

    const id = await internals.documentId();

    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.equal(properties.CertimensDocumentId, id);
    // Opened again, the same file is the same document: nothing is minted a second time.
    assert.equal(await internals.documentId(), id);
});

test('a file that names its engine document is taken back, not opened twice', async () => {
    const { calls, storage, internals } = agent({
        stored: { config: PAIRED.config },
        document: wordDocument({ properties: CARRIED }),
        documents: { f9: 'Mémoire' },
    });

    const file = await internals.resumeEngineDocument(UUID, SOURCE);

    assert.equal(file.id, 'f9');
    assert.equal(storage.read('engineIds')[UUID], 'f9');
    // The name the engine holds, so a rename made in Word since is still seen as one.
    assert.equal(storage.read('syncedTitles')[UUID], 'Mémoire');
    calls.length = 0;
    await internals.pushItem(internals.getConfig(), internals.getState(), { ...WINDOW, documentId: UUID });
    assert.equal(calls.filter((c) => c.url.endsWith('/api/documents')).length, 0, 'a second document was opened');
    assert.ok(calls.some((c) => c.url.endsWith('/api/documents/f9/metrics')));
});

test('a window measured while the document is being taken back joins it', async () => {
    // The take-back is a network call the pane does not wait on, and the queue drains every
    // minute: without this, a window could open a second record beside the one it is rejoining.
    const { calls, internals } = agent({
        stored: { config: PAIRED.config },
        document: wordDocument({ properties: CARRIED }),
        documents: { f9: 'Mémoire' },
    });

    const resume = internals.startResume(UUID);
    await internals.pushItem(internals.getConfig(), internals.getState(), { ...WINDOW, documentId: UUID });
    await resume;

    assert.equal(calls.filter((c) => c.url.endsWith('/api/documents')).length, 0, 'a second document was opened');
    assert.ok(calls.some((c) => c.url.endsWith('/api/documents/f9/metrics')));
});

test('a document that is not this account\'s is not taken back', async () => {
    // A file a classmate sent carries their id: it is a file like any other here.
    const { storage, internals } = agent({
        stored: { config: PAIRED.config },
        document: wordDocument({ properties: CARRIED }),
        documentStatus: 403,
    });

    assert.equal(await internals.resumeEngineDocument(UUID, SOURCE), null);
    assert.equal(storage.read('engineIds'), undefined);
    // An answer, not a refusal: nothing is counted (SELF-TELEMETRY).
    assert.equal(storage.read('telemetry'), undefined);
});

test('a document that no longer exists is not taken back', async () => {
    const { storage, internals } = agent({
        stored: { config: PAIRED.config },
        document: wordDocument({ properties: CARRIED }),
    });

    assert.equal(await internals.resumeEngineDocument(UUID, SOURCE), null);
    assert.equal(storage.read('engineIds'), undefined);
    assert.equal(storage.read('telemetry'), undefined);
});

test('an id the engine cannot even read is nothing to take back', async () => {
    // What a file names is a claim, and a file can name anything: the engine answers 400 to an
    // identifier that is not one of its own. That is one more way of having nothing to resume —
    // read as a failure, it left the file without a document and its windows waiting for good.
    const { calls, storage, internals } = agent({
        stored: { config: PAIRED.config, signedIn: true },
        document: wordDocument({ properties: CARRIED }),
        documentStatus: 400,
    });

    assert.equal(await internals.startResume(UUID), null);
    assert.equal(storage.read('engineIds'), undefined);
    // An answer, not a refusal: nothing is counted (SELF-TELEMETRY).
    assert.equal(storage.read('telemetry'), undefined);

    // The file is a file like any other: it gets its own document, and its windows leave.
    await internals.enqueue({ ...WINDOW, documentId: UUID });
    assert.equal(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/documents')).length, 1);
    assert.equal(storage.read('engineIds')[UUID], 'engine-1');
    assert.ok(calls.some((c) => c.url.endsWith('/api/documents/engine-1/metrics')));
    assert.deepEqual(storage.read('queue'), []);
});

test('a take-back asked with nobody signed in says so in a sentence', async () => {
    // The message of this error is shown as it is. It was built from a key the shared
    // dictionary never held, and `t` hands an unknown key back: the student read the key.
    const { calls, internals } = agent({ document: wordDocument({ properties: CARRIED }), dictionary: true });

    await assert.rejects(() => internals.resumeEngineDocument(UUID, SOURCE), (err) => {
        assert.equal(err.status, 401);
        assert.doesNotMatch(err.message, /^[A-Za-z]+(\.[A-Za-z_]+)+$/, 'a dictionary key, not a sentence');
        assert.ok(Object.values(internals.MESSAGES.fr).includes(err.message), `« ${err.message} » is not in the dictionary`);
        return true;
    });
    assert.equal(calls.length, 0);
});

test('only a student takes a document back', async () => {
    // A teacher is allowed to read a copy handed in to them, so the engine would answer 200:
    // their own keystrokes would land in their student's record.
    const { calls, storage, internals } = agent({
        stored: { config: PAIRED.config },
        document: wordDocument({ properties: CARRIED }),
        documents: { f9: 'Mémoire' },
        role: 'teacher',
    });

    assert.equal(await internals.resumeEngineDocument(UUID, SOURCE), null);
    assert.equal(storage.read('engineIds'), undefined);
    assert.equal(calls.filter((c) => c.url.includes('/api/documents/')).length, 0);
});

test('an id shaped like a route never reaches one', async () => {
    // The value is read out of a file, where whoever produced or last held it could have
    // written anything. A slash in it would not be an id: it would be another route, called
    // with the student's token.
    for (const forged of ['../auth/tokens', 'f9/metrics', '', 'f'.repeat(65)]) {
        const { calls, internals } = agent({
            stored: { config: PAIRED.config },
            document: wordDocument({ properties: { CertimensDocumentId: UUID, CertimensEngineDocument: forged } }),
        });

        assert.equal(await internals.resumeEngineDocument(UUID, SOURCE), null);
        assert.equal(calls.length, 0, `${forged} reached the engine`);
    }
});

test('a copy of a document does not take back the original\'s record', async () => {
    // Saved under another name, kept beside the original, sent back by a corrector: the file
    // carries the identity and the engine document of the one it was copied from. The engine
    // cannot tell the two apart — both are this student's — so the refusal lives here.
    const { storage, internals } = agent({
        stored: {
            config: PAIRED.config,
            engineIds: { [UUID]: 'f9' },
            engineSources: { [UUID]: 'https://sp.test/Documents/Original.docx' },
        },
        document: wordDocument({ properties: CARRIED }),
        documents: { f9: 'Mémoire' },
    });

    const id = await internals.documentId();

    assert.notEqual(id, UUID, 'the copy kept the original identity');
    assert.equal(await internals.resumeEngineDocument(id, SOURCE), null);
    assert.equal(storage.read('engineIds')[id], undefined);
});

// The second property a file carries is a claim too. Refused only through the first one, a file
// naming a record already bound to another file joined it in silence: renamed it, and measured
// into it.
test('a record bound to another file is not taken back', async (t) => {
    const ORIGINAL = 'https://sp.test/Documents/Original.docx';
    const BOUND = {
        config: PAIRED.config,
        signedIn: true,
        engineIds: { [UUID]: 'f9' },
        engineSources: { [UUID]: ORIGINAL },
    };
    const RECEIVED = '0000000b-0000-4000-8000-000000000000';
    const left = (storage) => Object.fromEntries([...storage.map]
        .map(([key, value]) => [key.slice(PREFIX.length), JSON.parse(value)]));
    const writes = (calls) => calls.filter((c) => c.method !== 'GET' && c.url.includes('/api/documents'))
        .map((c) => c.method + ' ' + c.url.split('/api/')[1]);

    for (const [what, properties] of [
        ['no identity of its own', { CertimensEngineDocument: 'f9' }],
        ['a new identity', { CertimensDocumentId: RECEIVED, CertimensEngineDocument: 'f9' }],
    ]) {
        await t.test(`a received file carrying the id and ${what}`, async () => {
            const { calls, storage, internals } = agent({
                stored: BOUND, document: wordDocument({ properties }), documents: { f9: 'Original' },
            });
            const id = await internals.documentId();
            assert.equal(await internals.startResume(id), null);
            await internals.enqueue({ ...WINDOW, documentId: id });
            assert.equal(storage.read('engineIds')[UUID], 'f9');
            assert.equal(storage.read('engineIds')[id], 'engine-1');
            assert.deepEqual(writes(calls), ['POST documents', 'POST documents/engine-1/metrics']);
        });
    }

    for (const answered of [true, false]) {
        await t.test(`a copy saved, closed and opened again (${answered ? 'answered' : 'no answer'})`, async () => {
            const first = agent({ stored: BOUND, document: wordDocument({ properties: CARRIED }), documents: { f9: 'Original' }, down: true });
            const id = await first.internals.documentId();
            assert.notEqual(id, UUID);
            if (answered) await first.internals.settleRelocation(false);
            assert.equal(first.properties.CertimensEngineDocument, '', 'the copy still names the original\'s record');

            // Even where Word did not take that write, the record stays the original's.
            for (const kept of ['', 'f9']) {
                const again = agent({
                    stored: left(first.storage), documents: { f9: 'Original' },
                    document: wordDocument({ properties: { CertimensDocumentId: id, CertimensEngineDocument: kept } }),
                });
                assert.equal(await again.internals.documentId(), id);
                assert.equal(await again.internals.startResume(id), null);
                assert.equal(again.storage.read('engineIds')[id], undefined);
            }
        });
    }

    await t.test('bound while the engine was answering', async () => {
        const world = agent({
            stored: { config: PAIRED.config, signedIn: true }, document: wordDocument({ properties: CARRIED }), documents: { f9: 'Original' },
            me: () => {
                world.storage.setItem(PREFIX + 'engineIds', JSON.stringify({ [RECEIVED]: 'f9' }));
                return json({ email: 'a@b.fr', role: 'student' });
            },
        });
        assert.equal(await world.internals.resumeEngineDocument(UUID, SOURCE), null);
        assert.equal(world.storage.read('engineIds')[UUID], undefined);
    });

    await t.test('the file at that very location is that file', async () => {
        const { storage, internals } = agent({
            stored: { ...BOUND, engineSources: { [UUID]: SOURCE } }, documents: { f9: 'Original' },
            document: wordDocument({ properties: { CertimensEngineDocument: 'f9' } }),
        });
        const id = await internals.documentId();
        assert.equal((await internals.resumeEngineDocument(id, SOURCE)).id, 'f9');
        assert.equal(storage.read('engineIds')[id], 'f9');
    });
});

test('a public document of somebody else is not taken back', async () => {
    // The engine serves it to anybody: a 200 is not ownership, the owner it names is.
    const carrying = (id) => agent({
        stored: { config: PAIRED.config }, document: wordDocument({ properties: CARRIED }), documents: { f9: 'Mémoire' },
        me: () => json({ id, email: 'a@b.fr', role: 'student' }),
    });
    const stranger = carrying('u2');
    assert.equal(await stranger.internals.resumeEngineDocument(UUID, SOURCE), null);
    assert.equal(stranger.storage.read('engineIds'), undefined);
    assert.equal((await carrying('u1').internals.resumeEngineDocument(UUID, SOURCE)).id, 'f9');
});

test('a document with no file yet does not take the identity of one', async (t) => {
    // Created from a template saved out of a linked file: the properties came with it.
    const opened = () => agent({
        stored: {
            config: PAIRED.config, signedIn: true, engineIds: { [UUID]: 'f9' },
            engineSources: { [UUID]: SOURCE },
        },
        document: wordDocument({ properties: CARRIED, url: '' }), documents: { f9: 'Mémoire' },
    });

    await t.test('it is asked about, and measured apart until then', async () => {
        const { calls, internals } = opened();
        const id = await internals.documentId();
        assert.notEqual(id, UUID);
        assert.equal(internals.movedDocumentPending(), true);
        await internals.enqueue({ ...WINDOW, documentId: id });
        assert.deepEqual(pushes(calls), []);
        await internals.settleRelocation(false);
        await internals.drain();
        assert.deepEqual(pushes(calls).map((c) => c.url.split('/').at(-2)), ['engine-1']);
    });

    await t.test('an answer given with no location binds nothing', async () => {
        const { storage, internals } = opened();
        await internals.documentId();
        assert.equal((await internals.settleRelocation(true)).docId, UUID);
        assert.equal(storage.read('engineSources')[UUID], SOURCE);
        assert.equal(storage.read('relocations'), undefined);
    });
});

// --- renamed or moved, or a copy ---
//
// `mémoire.docx` renamed `mémoire_v2.docx` presents the identity it has always carried from a
// location it was never bound to, exactly as a copy kept beside the original does. Word cannot
// tell the two apart, so the student is asked — and until they answer, nothing of the file
// leaves: a window sent before the answer would have had to go to one record or the other.
test('a file renamed or moved, or a copy', async (t) => {
    const ORIGINAL = 'https://sp.test/Documents/Original.docx';
    const MOVED = {
        config: PAIRED.config,
        signedIn: true,
        engineIds: { [UUID]: 'f9' },
        engineSources: { [UUID]: ORIGINAL },
    };
    const opened = (options = {}) => agent({
        stored: MOVED,
        document: wordDocument({ properties: CARRIED }),
        documents: { f9: 'Original' },
        ...options,
    });
    // Everything the add-in left in storage, to open the same file again in another pane.
    const left = (storage) => Object.fromEntries([...storage.map]
        .map(([key, value]) => [key.slice(PREFIX.length), JSON.parse(value)]));
    const created = (calls) => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/documents'));
    const pushedTo = (calls) => pushes(calls).map((c) => [c.url.split('/').at(-2), c.body.windows.map((w) => w.seq)]);

    await t.test('the question is asked only of a file bound elsewhere', async () => {
        // In place, the file is its own document: nothing to ask.
        const { internals } = opened({ stored: { ...MOVED, engineSources: { [UUID]: SOURCE } } });
        assert.equal(await internals.documentId(), UUID);
        assert.equal(internals.movedDocumentPending(), false);
        assert.equal(await internals.movedDocumentQuestion(), null);
    });

    await t.test('nothing measured before the answer leaves', async () => {
        const { calls, storage, internals } = opened();
        const id = await internals.documentId();
        assert.notEqual(id, UUID);
        assert.equal(internals.movedDocumentPending(), true);

        await internals.enqueue({ ...WINDOW, documentId: id, seq: 0 });
        await internals.enqueue({ ...WINDOW, documentId: id, seq: 1 });

        assert.deepEqual(pushes(calls), []);
        assert.deepEqual(created(calls), [], 'a record was opened before the student answered');
        assert.equal(storage.read('queue').length, 2, 'the windows wait');
    });

    await t.test('the question names the record the file would rejoin', async () => {
        const { internals } = opened();
        await internals.documentId();
        // The name the engine holds, and the file the identity was last seen as.
        assert.deepEqual({ ...await internals.movedDocumentQuestion() }, { name: 'Original', previous: 'Original' });
    });

    await t.test('an engine out of reach still asks, without the name', async () => {
        const { internals } = opened({ down: true });
        await internals.documentId();
        assert.deepEqual({ ...await internals.movedDocumentQuestion() }, { name: '', previous: 'Original' });
        // "Same" needs the engine's word on whose record it is: nothing is decided without it.
        await assert.rejects(() => internals.settleRelocation(true));
        assert.equal(internals.movedDocumentPending(), true);
    });

    await t.test('the same document: its windows go on into its record', async () => {
        const { calls, storage, properties, internals } = opened();
        const id = await internals.documentId();
        const followed = [];
        internals.onDocumentIdChange((docId) => followed.push(docId));
        await internals.enqueue({ ...WINDOW, documentId: id, seq: 0 });
        await internals.enqueue({ ...WINDOW, documentId: id, seq: 1 });

        const settled = await internals.settleRelocation(true);
        await internals.drain();

        assert.equal(settled.docId, UUID);
        assert.equal(settled.file.name, 'Original');
        // The pane and its sensor measure under the original identity from now on.
        assert.deepEqual(followed, [UUID]);
        assert.equal(await internals.documentId(), UUID);
        assert.equal(internals.movedDocumentPending(), false);
        // No new identity in the file, no second record, and the windows sealed before the
        // answer in the original one.
        assert.equal(properties.CertimensDocumentId, UUID);
        assert.deepEqual(created(calls), [], 'a second record was opened');
        assert.deepEqual(pushedTo(calls), [['f9', [0]], ['f9', [1]]]);
        assert.equal(storage.read('queue').length, 0);
        // The binding moved with the file, and the record is renamed after it.
        assert.equal(storage.read('engineSources')[UUID], SOURCE);
        assert.equal(storage.read('engineSources')[id], undefined);
        assert.ok(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/api/documents/f9') && c.body.name === 'Mémoire'),
            'the record kept its old name');

        // Opened again, the file is simply where its identity is bound: nothing to ask.
        const again = agent({ stored: left(storage), document: wordDocument({ properties: { ...properties } }) });
        assert.equal(await again.internals.documentId(), UUID);
        assert.equal(again.internals.movedDocumentPending(), false);
    });

    await t.test('a location answered for as the same document follows without a word', async () => {
        const { storage, internals } = opened({ stored: { ...MOVED, relocations: { [UUID]: { [SOURCE]: 'same' } } } });
        assert.equal(await internals.documentId(), UUID);
        assert.equal(internals.movedDocumentPending(), false);
        assert.equal(storage.read('engineSources')[UUID], SOURCE);
    });

    await t.test('a copy: what happened before the question existed', async () => {
        const { calls, storage, properties, internals } = opened();
        const id = await internals.documentId();
        await internals.enqueue({ ...WINDOW, documentId: id, seq: 0 });

        const settled = await internals.settleRelocation(false);
        await internals.drain();

        assert.equal(settled.docId, id);
        assert.equal(settled.refused, false);
        assert.equal(properties.CertimensDocumentId, id);
        assert.equal(created(calls).length, 1);
        assert.deepEqual(pushedTo(calls), [['engine-1', [0]]]);
        assert.equal(storage.read('engineIds')[UUID], 'f9', 'the original lost its record');
        assert.equal(storage.read('engineSources')[UUID], ORIGINAL);
        assert.equal(await internals.resumeEngineDocument(id, SOURCE), null);

        // The answer is kept: even a file left unsaved, still carrying the original identity,
        // is not asked about again at this location.
        const again = agent({ stored: left(storage), document: wordDocument({ properties: CARRIED }) });
        assert.notEqual(await again.internals.documentId(), UUID);
        assert.equal(again.internals.movedDocumentPending(), false);
    });

    await t.test('no answer is a copy', async () => {
        const { calls, internals, windowListeners } = opened();
        const id = await internals.documentId();
        internals.startAgent();
        await internals.enqueue({ ...WINDOW, documentId: id, seq: 0 });
        assert.deepEqual(pushes(calls), []);

        windowListeners.get('pagehide')();      // the document closed, the question unanswered
        await internals.drain();

        assert.equal(internals.movedDocumentPending(), false);
        assert.equal(created(calls).length, 1);
        assert.deepEqual(pushedTo(calls), [['engine-1', [0]]]);
    });

    await t.test('a pane gone without a word holds nothing for ever', async () => {
        // Another pane drains a queue where a hold has run out — long before the test's clock —
        // and its windows leave as a copy's.
        const { calls, internals } = agent({
            stored: { ...PAIRED, held: { 'p-1': 1000 }, queue: [{ ...WINDOW, documentId: 'p-1', id: 'w1' }] },
        });
        await internals.drain();
        assert.deepEqual(pushedTo(calls), [['engine-1', [4]]]);
    });

    await t.test('a held window does not hold up the other documents', async () => {
        const { calls, storage, internals } = agent({
            stored: {
                ...PAIRED,
                held: { 'p-1': Number.MAX_SAFE_INTEGER },
                queue: [{ ...WINDOW, documentId: 'p-1', id: 'w1' }, { ...WINDOW, id: 'w2' }],
            },
        });
        await internals.drain();
        assert.deepEqual(pushedTo(calls), [['engine-1', [4]]]);
        assert.deepEqual(storage.read('queue').map((item) => item.id), ['w1']);
    });

    await t.test('a record that is not this account\'s cannot be rejoined', async () => {
        // The identity travels inside the file: the engine's ownership check stays the
        // authorisation, whatever the student answers.
        const asked = opened({ documentStatus: 403 });
        const id = await asked.internals.documentId();
        assert.equal(await asked.internals.movedDocumentQuestion(), null, 'asked about somebody else\'s record');
        assert.equal(asked.internals.movedDocumentPending(), false);
        await asked.internals.enqueue({ ...WINDOW, documentId: id, seq: 0 });
        assert.deepEqual(pushedTo(asked.calls), [['engine-1', [0]]]);

        const answered = opened({ documentStatus: 403 });
        const other = await answered.internals.documentId();
        const settled = await answered.internals.settleRelocation(true);
        assert.equal(settled.docId, other);
        assert.equal(settled.refused, true);
        assert.equal(answered.properties.CertimensDocumentId, other);
        assert.equal(answered.storage.read('engineSources')[UUID], ORIGINAL);
        assert.equal(answered.storage.read('relocations'), undefined, 'a refusal was remembered as an answer');
    });

    await t.test('too late: the provisional identity already has its record', async () => {
        // The hold ran out — a pane put to sleep long enough — and a window opened a record.
        const { calls, storage, internals } = opened();
        const id = await internals.documentId();
        storage.setItem(PREFIX + 'engineIds', JSON.stringify({ ...storage.read('engineIds'), [id]: 'engine-1' }));
        const settled = await internals.settleRelocation(true);
        assert.equal(settled.refused, true);
        assert.equal(settled.docId, id);
        assert.equal(storage.read('engineSources')[UUID], ORIGINAL);
        assert.deepEqual(pushes(calls), []);
    });

    await t.test('signing out ends the question: what waited leaves first, as a copy', async () => {
        const { calls, internals } = opened();
        const id = await internals.documentId();
        await internals.enqueue({ ...WINDOW, documentId: id, seq: 0 });
        await internals.logout();
        assert.equal(internals.movedDocumentPending(), false);
        assert.deepEqual(pushedTo(calls), [['engine-1', [0]]]);
    });
});

test('the file is stamped with the document it feeds, once', async () => {
    const { properties, internals } = agent({ stored: PAIRED });

    await internals.stampEngineDocument('doc1');
    assert.equal(properties.CertimensEngineDocument, 'engine-1');

    // Every window close goes through here: what is already written is not written again.
    delete properties.CertimensEngineDocument;
    await internals.stampEngineDocument('doc1');
    assert.equal(properties.CertimensEngineDocument, undefined);
});

test('creating the document from the pane writes it into the file at once', async () => {
    const { properties, internals } = agent({ stored: { config: PAIRED.config } });

    const id = await internals.documentId();
    await internals.createFileFor(id, 'Mémoire', 'Mémoire');

    assert.equal(properties.CertimensEngineDocument, 'engine-1');
});

test('a host without custom properties keeps measuring, and does not travel', async () => {
    // Below WordApi 1.3 the identity falls back to the add-in's own settings, in a part of the
    // .docx no other editor reads: one agent, one record, as before.
    const { settings, properties, internals } = agent({
        stored: { config: PAIRED.config },
        document: wordDocument({ customProperties: false }),
    });

    const id = await internals.documentId();

    assert.match(id, /^[0-9a-f]{8}-/);
    assert.equal(settings.certimensDocumentId, id);
    assert.equal(await internals.resumeEngineDocument(id, SOURCE), null);
    await internals.stampEngineDocument(id);
    assert.deepEqual(properties, {});
});

test('a document Word will not answer for costs the measurement, not the pane', async () => {
    // Reading the identity is the first thing the pane does. A rejection there would leave the
    // student with no pane at all, for a file that is merely not measurable this time.
    const { internals } = agent({
        stored: { config: PAIRED.config },
        document: wordDocument({ properties: CARRIED, answers: false }),
    });

    const id = await internals.documentId();

    assert.match(id, /^[0-9a-f]{8}-/);
    assert.equal(await internals.resumeEngineDocument(id, SOURCE), null);
    await internals.stampEngineDocument(id);
});

// --- the body ---
//
// What is pinned here is what the engine reads: the bytes, in their order. The vocabulary is
// closed — an unknown key is a refusal — so a key that moves or appears is a change of contract.

// A window of the same session, `seq` places further on.
const windowAt = (seq, extra = {}) => ({ ...WINDOW, seq, at: WINDOW.at + seq * 60000, mono: seq * 60000, ...extra });

const pushes = (calls) => calls.filter((c) => c.url.endsWith('/metrics'));

test('the body of a measurement is these bytes', async (t) => {
    await t.test('a window measured with the engine in reach leaves alone, in this order', async () => {
        const { calls, internals } = agent({ stored: PAIRED });

        await internals.pushItem(internals.getConfig(), internals.getState(), WINDOW);

        assert.equal(pushes(calls)[0].raw, '{"session":"p3Vq0hJmR2aXw9LkT1yZ5g","sent":1000000,'
            + '"unseen":["hesitations"],"windows":[{"seq":4,"at":1794478471120,"mono":61050,"ms":2000,'
            + '"why":"idle","active":1800,'
            + '"runs":[["gap",5750],["type",12,0],["move",2],["paste",73],["self",40],["other",1,0]],'
            + '"counts":{"corrections":1,"reformulations":0,"revisions":1,"jumps":2},'
            + '"text":{"len":96,"since":3,"at":11,"cut":0,"add":85,"kept":0},'
            + '"sum":{"keys":40,"chars":73,"pastes":1}}]}');
    });

    // Word delivers no keystroke: a silence under three seconds is never recorded, and the
    // engine must not read that absence as a writer who never searched for a word.
    await t.test('every request says what this sensor cannot see', async () => {
        const { calls, internals } = agent({ stored: PAIRED });

        await internals.pushItem(internals.getConfig(), internals.getState(), WINDOW, [windowAt(5)]);

        assert.deepEqual(pushes(calls)[0].body.unseen, ['hesitations']);
        assert.equal(Object.keys(pushes(calls)[0].body).join(','), 'session,sent,unseen,windows');
    });

    await t.test('`offline` between the reason and the effective time, and only when it is true', async () => {
        const { calls, internals } = agent({ stored: PAIRED });

        await internals.pushItem(internals.getConfig(), internals.getState(), { ...WINDOW, offline: true });
        await internals.pushItem(internals.getConfig(), internals.getState(), WINDOW);

        const [late, live] = pushes(calls).map((c) => Object.keys(c.body.windows[0]).join(','));
        assert.equal(late, 'seq,at,mono,ms,why,offline,active,runs,counts,text,sum');
        assert.equal(live, 'seq,at,mono,ms,why,active,runs,counts,text,sum');
    });

    // This sensor sees neither a key going down nor the document losing focus: no rhythm, no
    // departure, nothing dated from a return. Absent, never zero.
    await t.test('what Word cannot measure is in no window', async () => {
        const { calls, internals } = agent({ stored: PAIRED });

        await internals.pushItem(internals.getConfig(), internals.getState(),
            { ...WINDOW, flight: { med: 1, mad: 1, bins: [] }, dwell: { bins: [], rollover: 0 },
              counts: { ...WINDOW.counts, exits: 0, back_keys: 0, back_chars: 0 } });

        const [window] = pushes(calls)[0].body.windows;
        assert.ok(!('flight' in window) && !('dwell' in window));
        assert.deepEqual(Object.keys(window.counts), ['corrections', 'reformulations', 'revisions', 'jumps']);
    });

    // Rewritten matter is an optional count: sent when the sensor measured it, zero included,
    // and never made up for a window queued by a build that did not.
    await t.test('`rewrites` leaves when the window has it, and only then', async () => {
        const { calls, internals } = agent({ stored: PAIRED });

        await internals.pushItem(internals.getConfig(), internals.getState(),
            { ...WINDOW, counts: { rewrites: 26, ...WINDOW.counts } });
        await internals.pushItem(internals.getConfig(), internals.getState(),
            { ...WINDOW, counts: { ...WINDOW.counts, rewrites: 0 } });
        await internals.pushItem(internals.getConfig(), internals.getState(), WINDOW);
        await internals.pushItem(internals.getConfig(), internals.getState(),
            { ...WINDOW, counts: { ...WINDOW.counts, rewrites: 'the big house' } });

        const [counted, none, absent, text] = pushes(calls).map((c) => c.body.windows[0].counts);
        assert.deepEqual(counted, { corrections: 1, reformulations: 0, revisions: 1, rewrites: 26, jumps: 2 });
        assert.deepEqual(Object.keys(counted), ['corrections', 'reformulations', 'revisions', 'rewrites', 'jumps']);
        assert.equal(none.rewrites, 0);
        assert.ok(!('rewrites' in absent));
        assert.ok(!('rewrites' in text), 'what is not a count does not leave');
    });

    await t.test('a first reading gives its size alone, and nothing is ever sent empty', async () => {
        const { calls, internals } = agent({ stored: PAIRED });

        await internals.pushItem(internals.getConfig(), internals.getState(), { ...WINDOW, text: { len: 96 } });

        assert.ok(pushes(calls)[0].raw.includes('"text":{"len":96},"sum"'));
        assert.ok(!pushes(calls)[0].raw.includes('null'));
    });

    await t.test('`kept` is left out when the sensor did not work it out', async () => {
        const { calls, internals } = agent({ stored: PAIRED });
        const text = { len: 9181, since: 3, at: 11, cut: 9000, add: 9085 };

        await internals.pushItem(internals.getConfig(), internals.getState(), { ...WINDOW, text });

        assert.equal(Object.keys(pushes(calls)[0].body.windows[0].text).join(','), 'len,since,at,cut,add');
    });

    await t.test('the order is rebuilt, whatever the queue hands back', async () => {
        // The window comes out of storage, which promises nothing about the order of its keys.
        const { calls, internals } = agent({ stored: PAIRED });
        const scrambled = {
            sum: { pastes: 1, chars: 73, keys: 40 },
            text: { kept: 0, add: 85, cut: 0, at: 11, since: 3, len: 96 },
            counts: { jumps: 2, revisions: 1, reformulations: 0, corrections: 1 },
            runs: WINDOW.runs, active: 1800, why: 'idle', ms: 2000, mono: 61050,
            at: WINDOW.at, seq: 4, session: WINDOW.session,
            documentName: 'Mémoire.docx', documentId: 'doc1',
        };

        await internals.pushItem(internals.getConfig(), internals.getState(), scrambled);
        await internals.pushItem(internals.getConfig(), internals.getState(), WINDOW);

        const [first, second] = pushes(calls);
        assert.equal(first.raw, second.raw);
    });

    await t.test('`sent` is the clock at each attempt, not at the sealing', async () => {
        // The first attempt meets a document deleted on the engine side: it is created again,
        // and the window leaves a second time — with the clock of that second time.
        let missing = 1;
        const { calls, time, internals } = agent({
            stored: PAIRED,
            metrics: () => {
                time.advance(30);
                return missing-- > 0 ? json({ error: 'not found' }, { status: 404 }) : json(null);
            },
        });

        await internals.pushItem(internals.getConfig(), internals.getState(), WINDOW);

        const [first, second] = pushes(calls).map((c) => c.body.sent);
        assert.equal(first, 1_000_000);
        assert.equal(second - first, 30000);
        assert.equal(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/documents')).length, 1);
    });
});

// There is one body. Whatever the engine answers, the add-in does not look for another one to
// send: a refusal is this window being refused, and it is the caller's to drop.
test('no refusal makes the add-in send anything else', async (t) => {
    for (const code of ['invalid_body', 'unknown_field', 'metric_value_invalid']) {
        await t.test(`400 ${code} is a refusal, tried once`, async () => {
            const { calls, storage, internals } = agent({
                stored: PAIRED,
                metrics: () => json({ code, error: 'refused' }, { status: 400 }),
            });

            await assert.rejects(() => internals.pushItem(internals.getConfig(), internals.getState(), WINDOW));
            await assert.rejects(() => internals.pushItem(internals.getConfig(), internals.getState(), WINDOW));

            const sent = pushes(calls);
            assert.equal(sent.length, 2, 'one request per push, no second try');
            assert.equal(sent[0].raw, sent[1].raw);
            assert.deepEqual(Object.keys(sent[1].body), ['session', 'sent', 'unseen', 'windows']);
            // And nothing is remembered about the engine that refused — the refusal is counted
            // (SELF-TELEMETRY), which says nothing about that engine.
            assert.deepEqual([...storage.map.keys()].sort(), ['certimens.config', 'certimens.engineIds', 'certimens.signedIn', 'certimens.telemetry']);
            assert.deepEqual(storage.read('telemetry'), { 'error.rejected': 2 });
        });
    }

    await t.test('a document that stays missing is given up on after one new document', async () => {
        const { calls, internals } = agent({
            stored: PAIRED,
            metrics: () => json({ error: 'not found' }, { status: 404 }),
        });

        await assert.rejects(() => internals.pushItem(internals.getConfig(), internals.getState(), WINDOW));

        assert.equal(pushes(calls).length, 2);
    });
});

// The queue is one `localStorage`, shared by every document open in this Word, and whichever
// pane holds the lease drains all of it — its own windows and the others'.
test('a queue filled offline is caught up in batches', async (t) => {
    const queued = (windows) => windows.map((window, i) => ({ ...window, id: `w${i}` }));
    const late = (seq, extra) => windowAt(seq, { offline: true, ...extra });
    const seqs = (calls) => pushes(calls).map((c) => c.body.windows.map((w) => w.seq));

    await t.test('at most 64 windows of one session per request, in the order they were sealed', async () => {
        const windows = Array.from({ length: 70 }, (_, seq) => late(seq));
        const { calls, storage, internals } = agent({ stored: { ...PAIRED, queue: queued(windows) } });

        await internals.drain();

        assert.deepEqual(seqs(calls).map((batch) => batch.length), [64, 6]);
        assert.deepEqual(seqs(calls).flat(), windows.map((window) => window.seq));
        assert.ok(pushes(calls).every((c) => c.body.windows.every((w) => w.offline === true)));
        assert.deepEqual(storage.read('queue'), []);
    });

    await t.test('windows measured with the engine in reach leave one at a time', async () => {
        const { calls, internals } = agent({ stored: { ...PAIRED, queue: queued([windowAt(0), windowAt(1), late(2), late(3)]) } });

        await internals.drain();

        assert.deepEqual(seqs(calls), [[0], [1], [2, 3]]);
    });

    await t.test('two panes are two sessions, and never share a request', async () => {
        // Two documents measured at once fill the one queue in turns. Each pane numbered its
        // own windows, in its own memory: the numbers repeat, the sessions do not.
        const other = { session: 'B'.repeat(22), documentId: 'doc2' };
        const windows = [late(0), late(1), late(0, other), late(2), late(1, other), late(2, other)];
        const { calls, internals } = agent({
            stored: { ...PAIRED, engineIds: { doc1: 'engine-1', doc2: 'engine-2' }, queue: queued(windows) },
        });

        await internals.drain();

        const sent = pushes(calls);
        assert.deepEqual(seqs(calls), [[0, 1], [0], [2], [1, 2]]);
        assert.deepEqual(sent.map((c) => c.body.session === WINDOW.session), [true, false, true, false]);
        assert.deepEqual(sent.map((c) => c.url.split('/').at(-2)), ['engine-1', 'engine-2', 'engine-1', 'engine-2']);
        for (const session of [WINDOW.session, other.session]) {
            const own = sent.filter((c) => c.body.session === session).flatMap((c) => c.body.windows.map((w) => w.seq));
            assert.deepEqual(own, [0, 1, 2]);
        }
    });

    await t.test('the same session on two documents is never one request either', async () => {
        const { calls, internals } = agent({
            stored: { ...PAIRED, engineIds: { doc1: 'engine-1', doc2: 'engine-2' },
                      queue: queued([late(0), late(1, { documentId: 'doc2' })]) },
        });

        await internals.drain();

        assert.deepEqual(seqs(calls), [[0], [1]]);
    });

    await t.test('a window the engine refuses costs the batch nothing but itself', async () => {
        const windows = Array.from({ length: 5 }, (_, seq) => late(seq));
        const { calls, storage, internals } = agent({
            stored: { ...PAIRED, queue: queued(windows) },
            metrics: (body) => (body.windows.some((w) => w.seq === 2)
                ? json({ code: 'metric_value_invalid', error: 'refused' }, { status: 400 })
                : json(null)),
        });

        await internals.drain();

        const accepted = pushes(calls).filter((c) => !c.body.windows.some((w) => w.seq === 2));
        assert.deepEqual(accepted.flatMap((c) => c.body.windows.map((w) => w.seq)), [0, 1, 3, 4]);
        assert.deepEqual(storage.read('queue'), []);
        assert.equal(storage.read('status').state, 'synced');
    });

    await t.test('a number the engine already holds with another instant does not block the queue', async () => {
        const { calls, storage, internals } = agent({
            stored: { ...PAIRED, queue: queued([windowAt(0), windowAt(1)]) },
            metrics: (body) => (body.windows[0].seq === 0
                ? json({ code: 'conflict', error: 'conflict' }, { status: 409 })
                : json(null)),
        });

        await internals.drain();

        assert.deepEqual(seqs(calls), [[0], [1]]);
        assert.deepEqual(storage.read('queue'), []);
    });

    await t.test('each window dropped counts once, under the word its refusal maps to', async () => {
        const refusal = {
            0: [400, 'metric_period_future'], 1: [400, 'metric_period_overlap'], 2: [400, 'metric_period_too_long'],
            3: [400, 'field_unknown'], 4: [400, 'body_shape_unknown'], 5: [400, 'metric_type_unknown'],
            6: [409, 'seq_taken'], 7: [413, ''], 8: [400, 'metric_period_invalid'], 9: [400, 'a_code_from_tomorrow'],
        };
        const windows = Array.from({ length: 11 }, (_, seq) => late(seq));
        const { calls, storage, internals } = agent({
            stored: { ...PAIRED, queue: queued(windows) },
            metrics: (body) => {
                // A batch carrying a refused window is refused whole, as the engine does.
                const refused = body.windows.map((w) => refusal[w.seq]).find(Boolean);
                return refused ? json({ code: refused[1], error: 'refused' }, { status: refused[0] }) : json(null);
            },
        });

        await internals.drain();

        assert.deepEqual(storage.read('queue'), []);
        assert.ok(seqs(calls).some((batch) => batch.length === 1 && batch[0] === 10), 'the window nobody refused left');
        const counted = counters(storage);
        assert.deepEqual(Object.fromEntries(Object.entries(counted).filter(([name]) => name.startsWith('window.'))), {
            'window.rejected.future': 1, 'window.rejected.overlap': 1, 'window.rejected.too_long': 1,
            'window.rejected.outdated': 3, 'window.rejected.seq_conflict': 1, 'window.rejected.too_large': 1,
            'window.rejected.invalid': 2,
        });
        // No name is ever built from the engine's code.
        assert.ok(Object.keys(counted).every((name) => internals.TELEMETRY_EVENTS.includes(name)));
    });

    await t.test('a document that could not be created drops no window and counts none', async () => {
        const { storage, internals } = agent({
            stored: { ...PAIRED, engineIds: {}, queue: queued([late(0)]) },
            creation: () => json({ code: 'field_unknown', error: 'refused' }, { status: 400 }),
        });

        await internals.drain();

        assert.equal(storage.read('queue').length, 1);
        assert.ok(!Object.keys(counters(storage)).some((name) => name.startsWith('window.')));
    });

    await t.test('an engine out of reach keeps every window, and what left does not leave twice', async () => {
        let reachable = true;
        const windows = Array.from({ length: 70 }, (_, seq) => late(seq));
        const { calls, storage, internals } = agent({
            stored: { ...PAIRED, queue: queued(windows) },
            metrics: () => {
                if (reachable) {
                    reachable = false;
                    return json(null);
                }
                return json({ error: 'unavailable' }, { status: 503 });
            },
        });

        await internals.drain();
        assert.equal(storage.read('queueSent'), 'w63');
        assert.equal(storage.read('status').state, 'offline');

        reachable = true;
        calls.length = 0;
        await internals.drain();
        assert.deepEqual(seqs(calls), [[64, 65, 66, 67, 68, 69]]);
    });

    // The queue outlives the code that filled it. An entry that is not a window this build can
    // send has no body to be turned into: it is dropped, and costs the others nothing.
    await t.test('an entry in any other shape is dropped, and the windows around it leave', async () => {
        const strangers = [
            { documentId: 'doc1', documentName: 'Mémoire.docx', values: { keystrokes_total: 5 },
              period: { start: '2026-10-09T08:00:00.000Z', end: '2026-10-09T08:00:02.000Z' } },
            { ...WINDOW, runs: [] },
            { ...WINDOW, runs: undefined },
            { ...WINDOW, at: '2026-10-09T08:00:00.000Z' },
            null,
        ];
        const queue = queued([windowAt(0), ...strangers.slice(0, 2), windowAt(1), ...strangers.slice(2), windowAt(2)]);
        const { calls, storage, internals } = agent({ stored: { ...PAIRED, queue } });

        assert.equal(internals.getState().queue.length, 3);
        await internals.drain();

        assert.deepEqual(seqs(calls), [[0], [1], [2]]);
        assert.deepEqual(storage.read('queue'), []);
        assert.equal(storage.read('status').state, 'synced');
    });

    await t.test('a queue holding nothing else is emptied by the next window measured', async () => {
        const { calls, storage, internals } = agent({
            stored: { ...PAIRED, queue: [{ id: 'old', documentId: 'doc1', values: { keystrokes_total: 5 } }] },
        });

        await internals.drain();
        assert.equal(pushes(calls).length, 0);

        await internals.enqueue(WINDOW);
        assert.deepEqual(seqs(calls), [[4]]);
        assert.deepEqual(storage.read('queue'), []);
    });
});

// "Certimens has been updated" — the same rule as in the three other agents, against the pane's
// own storage (browser/tests/update.test.mjs, vscode/tests/panel.test.mjs,
// libreoffice/tests/test_engine.py).
//
// The trap is the first opening: a pane that has never written the key has just been installed,
// and reading that as an update would tell every student already using the add-in, the day this
// ships, that they moved to the version they have been running for a month.
test('what the student is told about a new build', async (t) => {
    await t.test('a first opening says nothing, and remembers the build', () => {
        const { internals, storage } = agent();
        assert.equal(internals.updatedVersion('1.5.0'), '');
        assert.equal(storage.read('seenVersion'), '1.5.0');
    });

    await t.test('the build that changed is announced, once', () => {
        const { internals, storage } = agent({ stored: { seenVersion: '1.4.0' } });
        assert.equal(internals.updatedVersion('1.5.0'), '1.5.0');
        assert.equal(storage.read('seenVersion'), '1.5.0');
        // Every document open in this Word shares that storage: the first pane says it, the
        // others stay quiet. That is the right number of times to say it.
        assert.equal(internals.updatedVersion('1.5.0'), '');
    });

    // The pane reads the build from <body data-build>, which the build templates. A page served
    // without it — an old cached copy — must not be announced as a version of its own.
    await t.test('no build, nothing said and nothing written', () => {
        const { internals, storage } = agent({ stored: { seenVersion: '1.4.0' } });
        assert.equal(internals.updatedVersion(''), '');
        assert.equal(storage.read('seenVersion'), '1.4.0');
    });
});

// --- WHERE THE TOKEN MAY TRAVEL ---

test('the addresses an engine may be reached at', async (t) => {
    // The same table as the three other agents (tests/helpers/engine-url.mjs): `make check`
    // compares the four patterns character for character, and this says whether the pattern is
    // the right one.
    await t.test('https anywhere, http only where the request cannot leave the building', () => {
        const { internals } = agent();
        for (const url of ALLOWED) assert.equal(internals.engineUrlAllowed(url), true, url);
        for (const url of REFUSED) assert.equal(internals.engineUrlAllowed(url), false, url);
    });

    // This pane keeps the token in a localStorage it shares with every page GitHub Pages serves
    // from the same account (SECURITY.md). An address written there by one of them is refused
    // here rather than called.
    await t.test('and the client refuses to call one of the others', async () => {
        const { internals, calls } = agent();

        await assert.rejects(() => internals.startPairing('http://engine.example.fr'),
            (err) => err.code === 'engine_url_refused');
        assert.deepEqual(calls, [], 'nothing left the machine');
    });

    await t.test('including one already in the configuration', async () => {
        const { internals, calls } = agent({
            stored: { config: { engineUrl: 'http://engine.example.fr', token: 'a-token' } },
        });

        await assert.rejects(() => internals.pushItem(internals.getConfig(), internals.getState(), WINDOW),
            (err) => err.code === 'engine_url_refused');
        assert.deepEqual(calls, []);
    });
});

// --- WHAT THE AGENT SAYS OF ITSELF ---
//
// docs/moteur.md, "Ce que l'agent dit de lui-même": counters of a closed vocabulary, persisted,
// sent at most every fifteen minutes to the engine's Faro receiver — with the token when paired,
// to its anonymous door otherwise —, reset on a 2xx.
// The same cases as the other agents' suites (browser/tests/background.test.mjs,
// vscode/tests/engine.test.mjs, libreoffice/tests/test_engine.py).

const telemetryCalls = (calls) => calls.filter((c) => c.url.endsWith('/faro/agents') || c.url.endsWith('/faro/agents/anonymous'));
const counters = (storage) => ({ ...(storage.read('telemetry') || {}) });
const answer = (status) => () => json(null, { status });

test('what the add-in counts about itself', async (t) => {
    await t.test('the vocabulary is the contract\'s, in its order', () => {
        const { internals } = agent();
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

    await t.test('a word of the vocabulary is counted and kept; anything else is not', () => {
        const { internals, storage } = agent();
        internals.countEvent('error.engine');
        internals.countEvent('error.engine');
        internals.countEvent('TypeError: le texte de l’étudiant');
        assert.deepEqual(counters(storage), { 'error.engine': 2 });
    });

    await t.test('each count stops at the cap', () => {
        const { internals, storage } = agent({ stored: { telemetry: { 'error.runtime': 9999 } } });
        for (let i = 0; i < 3; i++) internals.countEvent('error.runtime');
        assert.equal(counters(storage)['error.runtime'], 10000);
    });

    await t.test('a first opening is an install, every opening a start', () => {
        const { internals, storage } = agent();
        internals.noteLaunch();
        internals.noteLaunch();
        assert.deepEqual(counters(storage), { installed: 1, started: 2 });
    });

    await t.test('a build that changed is an update', () => {
        const { internals, storage } = agent({ stored: { telemetryVersion: '1.0.0' } });
        internals.noteLaunch();
        assert.deepEqual(counters(storage), { updated: 1, started: 1 });
    });

    await t.test('an add-in in use before it counted anything is updated, not installed', () => {
        for (const key of ['seenVersion', 'config']) {
            const { internals, storage } = agent({ stored: { [key]: key === 'config' ? { engineUrl: 'https://engine.test' } : '1.0.0' } });
            internals.noteLaunch();
            assert.deepEqual(counters(storage), { updated: 1, started: 1 }, key);
        }
    });

    await t.test('the work\'s calls count what the engine answered, or that it did not', async () => {
        const cases = [
            [{ down: true }, 'network.failure'],
            [{ metrics: () => json({ error: 'down' }, { status: 503 }) }, 'error.engine'],
            [{ metrics: () => json({ error: 'refused' }, { status: 409 }) }, 'error.rejected'],
            [{ metrics: () => json({ error: 'token' }, { status: 401 }) }, 'error.auth'],
        ];
        for (const [options, event] of cases) {
            const { internals, storage } = agent({ stored: PAIRED, ...options });
            await assert.rejects(() => internals.pushItem(internals.getConfig(), internals.getState(), WINDOW));
            assert.deepEqual(counters(storage), { [event]: 1 }, event);
        }
    });

    await t.test('a call whose delay ran out is a failure, and says which', async () => {
        const { internals, storage, calls } = agent({ stored: PAIRED, down: 'timeout' });
        await assert.rejects(() => internals.pushItem(internals.getConfig(), internals.getState(), WINDOW),
            (err) => err.status === 0);
        assert.deepEqual(counters(storage), { 'network.failure': 1, 'network.timeout': 1 });
        assert.equal(calls[0].signal.timeoutMs, 30 * 1000);
    });

    await t.test('a 429 off the pairing poll is the engine asking to slow down, not a refusal', async () => {
        const { internals, storage } = agent({ stored: PAIRED, metrics: () => json({ error: 'too many' }, { status: 429 }) });
        await assert.rejects(() => internals.pushItem(internals.getConfig(), internals.getState(), WINDOW));
        assert.deepEqual(counters(storage), { 'error.rate_limited': 1 });
    });

    // A captive portal, or a proxy answering in HTML in the engine's place: not the engine
    // speaking, whatever the status says.
    const html = (status) => () => ({
        ok: status >= 200 && status < 300, status, statusText: 'status ' + status,
        headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'text/html' : null) },
        json: () => Promise.reject(new SyntaxError('Unexpected token <')),
    });

    await t.test('a body that is not JSON is counted as such, instead of its status', async () => {
        for (const status of [400, 502, 503]) {
            const { internals, storage } = agent({ stored: PAIRED, metrics: html(status) });
            await assert.rejects(() => internals.pushItem(internals.getConfig(), internals.getState(), WINDOW));
            assert.deepEqual(counters(storage), { 'error.not_json': 1 }, String(status));
        }
    });

    await t.test('a 429 in plain text is still a 429, not a page in the engine\'s place', async () => {
        const { internals, storage } = agent({ stored: PAIRED, metrics: html(429) });
        await assert.rejects(() => internals.pushItem(internals.getConfig(), internals.getState(), WINDOW));
        assert.deepEqual(counters(storage), { 'error.rate_limited': 1 });
    });

    await t.test('a 200 that is not JSON is no answer: the window waits', async () => {
        const { internals, storage } = agent({ stored: { ...PAIRED, queue: [{ ...WINDOW, id: 'w0' }] }, metrics: html(200) });
        await internals.drain();
        assert.deepEqual(counters(storage), { 'error.not_json': 1 });
        assert.equal(storage.read('queue').length, 1, 'the window was taken for sent');
        assert.equal(storage.read('status').state, 'offline');
        // Not reached: a window sealed meanwhile is written as an offline one.
        assert.equal(storage.read('status').reached, false);
    });

    await t.test('a 201 or a 202 in HTML is no answer either', async () => {
        for (const status of [201, 202]) {
            const { internals, storage } = agent({ stored: { ...PAIRED, queue: [{ ...WINDOW, id: 'w0' }] }, metrics: html(status) });
            await internals.drain();
            assert.equal(storage.read('queue').length, 1, String(status));
            assert.deepEqual(counters(storage), { 'error.not_json': 1 }, String(status));
        }
    });

    await t.test('a 400 or a 409 the engine did not write keeps the window; a 413 in HTML still drops it', async () => {
        for (const status of [400, 409]) {
            const { internals, storage } = agent({ stored: { ...PAIRED, queue: [{ ...WINDOW, id: 'w0' }] }, metrics: html(status) });
            await internals.drain();
            assert.equal(storage.read('queue').length, 1, String(status));
            assert.equal(storage.read('status').state, 'offline', String(status));
            assert.deepEqual(counters(storage), { 'error.not_json': 1 }, String(status));
        }
        const { internals, storage } = agent({ stored: { ...PAIRED, queue: [{ ...WINDOW, id: 'w0' }] }, metrics: html(413) });
        await internals.drain();
        assert.deepEqual(storage.read('queue'), []);
        assert.equal(counters(storage)['window.rejected.too_large'], 1);
    });

    await t.test('a document its author closed drops all that waits for it, and takes no more', async () => {
        const closed = () => json({ code: 'document_closed', error: 'the document is closed' }, { status: 409 });
        const { internals, storage, calls } = agent({
            stored: { ...PAIRED, engineIds: { doc1: 'engine-1', doc2: 'engine-2' }, queue: [
                { ...WINDOW, id: 'w0', offline: true }, { ...WINDOW, id: 'w1', seq: 5, offline: true },
                { ...WINDOW, id: 'w2', documentId: 'doc2' }, { ...WINDOW, id: 'w3', seq: 6 },
            ] },
            metrics: (_body, url) => (url.endsWith('/engine-1/metrics') ? closed() : json(null)),
            update: closed,
        });
        await internals.drain();
        const pushed = () => calls.filter((c) => c.url.endsWith('/metrics')).map((c) => c.url.split('/').at(-2));
        assert.deepEqual(pushed(), ['engine-1', 'engine-2'], 'one refusal says it of every window');
        assert.deepEqual(storage.read('queue'), []);
        assert.equal(storage.read('status').state, 'synced');
        assert.deepEqual([internals.isClosed('doc1'), internals.isClosed('doc2')], [true, false]);
        assert.deepEqual(Object.keys(counters(storage)).filter((word) => word.startsWith('window.')), []);
        await internals.enqueue({ ...WINDOW, seq: 7 });
        assert.deepEqual(storage.read('queue'), []);
        assert.equal(pushed().length, 2, 'nothing is retried');
    });

    await t.test('and the pane open on it stops measuring', async () => {
        const { internals, storage } = agent({ stored: PAIRED });
        const id = await internals.documentId();
        assert.equal(internals.measuring(), true);
        storage.setItem('certimens.engineIds', JSON.stringify({ [id]: 'engine-1' }));
        storage.setItem('certimens.closed', JSON.stringify({ [id]: 'engine-1' }));
        assert.equal(internals.measuring(), false);
        // Deleted since and replaced: the new engine document is open.
        storage.setItem('certimens.engineIds', JSON.stringify({ [id]: 'engine-2' }));
        assert.equal(internals.measuring(), true);
    });

    await t.test('a bodiless success is still a success', async () => {
        const created = () => ({ ok: true, status: 201, statusText: 'Created',
            headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'text/plain; charset=utf-8' : null) },
            json: () => Promise.reject(new SyntaxError('Created')) });
        const { internals, storage } = agent({ stored: { ...PAIRED, queue: [{ ...WINDOW, id: 'w0' }] }, metrics: created });
        await internals.drain();
        assert.deepEqual(storage.read('queue'), []);
        assert.deepEqual(counters(storage), {});
    });

    await t.test('a pairing still waiting for its confirmation is not a refusal', async () => {
        for (const answer of [json({ code: 'device_authorization_pending', error: 'pending' }, { status: 400 }),
            json({ code: 'device_slow_down', error: 'slow' }, { status: 400 }), json({ error: 'too many' }, { status: 429 })]) {
            const { internals, storage } = agent({ devicePoll: () => answer });
            const pairing = { engineUrl: 'https://engine.test', deviceCode: 'd', interval: 5000 };
            assert.equal(await internals.pollPairing(pairing), null);
            assert.deepEqual(counters(storage), {}, String(answer.status));
        }
    });

    await t.test('a document looked up and gone is an answer, not a refusal', async () => {
        const { internals, storage } = agent({ stored: PAIRED });
        assert.equal((await internals.docInfo('doc1')).engineId, null);
        assert.deepEqual(counters(storage), {});
    });

    await t.test('what the add-in refuses itself, without calling the engine, is counted nowhere', async () => {
        const { internals, storage, calls } = agent({ stored: { config: { engineUrl: 'http://8.8.8.8', token: 't' } } });
        await assert.rejects(() => internals.startPairing('http://8.8.8.8'));
        assert.equal(calls.length, 0);
        assert.deepEqual(counters(storage), {});
    });

    await t.test('a window a full queue pushes out is counted', async () => {
        const queue = Array.from({ length: 5000 }, (_, i) => ({ ...WINDOW, id: `w${i}` }));
        const { internals, storage } = agent({ stored: { queue, signedIn: true } });
        await internals.enqueue(WINDOW);
        assert.equal(storage.read('queue').length, internals.MAX_QUEUE);
        assert.deepEqual(counters(storage), { 'queue.dropped': 1 });
    });

    // The pane is the add-in's page, but Office.js runs in it too, from Microsoft's CDN.
    await t.test('the pane\'s own uncaught errors, and not Office.js\'s', () => {
        const { internals, storage, windowListeners } = agent();
        internals.watchErrors();
        const onError = windowListeners.get('error');
        const onRejection = windowListeners.get('unhandledrejection');
        onError({ filename: 'https://certimens.fr/plugins/word/taskpane.js', message: 'boom' });
        onError({ filename: 'https://appsforoffice.microsoft.com/lib/1/hosted/office.js', message: 'boom' });
        // A cross-origin script, as the browser reports it: no detail at all.
        onError({ filename: '', message: 'Script error.' });
        // Another site that merely names ours in its address is not ours.
        onError({ filename: 'https://certimens.fr.example.net/x.js', message: 'boom' });
        onRejection({ reason: { stack: 'Error: x\n    at drain (https://certimens.fr/plugins/word/agent.js:10:5)' } });
        onRejection({ reason: { stack: 'Error: x\n    at e (https://appsforoffice.microsoft.com/lib/1/hosted/word-win32-16.01.js:1:1)' } });
        onRejection({ reason: 'a string, from nowhere in particular' });
        assert.deepEqual(counters(storage), { 'error.runtime': 2 });
    });
});

// Values from the add-in's realm, compared as data.
const plain = (value) => JSON.parse(JSON.stringify(value));
const BASE = 'https://certimens.fr/plugins/word/';

// Where the add-in's code broke (`faultOf`): its own frames, as positions in its published
// source, and nothing else a stack carries.
test('a fault is where our code broke, and nothing else', async (t) => {
    const { internals } = agent();

    await t.test('V8: our frames, innermost first, without the message or the address', () => {
        const stack = [
            'TypeError: Cannot read properties of undefined (reading \'Mon mémoire\')',
            `    ${BASE}agent.js:1:1 is quoted in a message line, which is never read`,
            `    at flushTelemetry (${BASE}agent.js:1520:15)`,
            '    at https://appsforoffice.microsoft.com/lib/1/hosted/word-win32-16.01.js:10:2',
            '    at async Promise.all (index 0)',
            `    at new Queue (${BASE}agent.js:40:9)`,
            `    at ${BASE}taskpane.js:387:5`,
        ].join('\n');
        assert.deepEqual(plain(internals.faultOf('TypeError', stack, BASE)), {
            type: 'TypeError',
            frames: ['flushTelemetry@agent.js:1520:15', 'Queue@agent.js:40:9', 'taskpane.js:387:5'],
        });
    });

    await t.test('Safari and Firefox: the same, from their dialect', () => {
        const stack = `flush@${BASE}agent.js:323:15\nasync*drain@${BASE}agent.js:12:3\nlisten/<@${BASE}taskpane.js:16:13\n@https://example.org/a.js:1:1\n`;
        assert.deepEqual(plain(internals.faultOf('RangeError', stack, BASE).frames),
            ['flush@agent.js:323:15', 'drain@agent.js:12:3', 'taskpane.js:16:13']);
    });

    await t.test('a type that is not a name, a file in a folder, an inline script, no stack', () => {
        assert.equal(internals.faultOf('Cannot read \'Mon mémoire\'', '', BASE).type, 'Other');
        assert.deepEqual(plain(internals.faultOf('Error',
            `Error\n    at f (${BASE}lib/x.js:1:1)\n    at h (${BASE}taskpane.html:9:1)\n    at g (${BASE}x.js:2:2)`, BASE).frames), ['g@x.js:2:2']);
        assert.deepEqual(plain(internals.faultOf('Error', undefined, BASE).frames), []);
    });

    await t.test('at most a dozen frames', () => {
        const stack = 'Error\n' + Array.from({ length: 20 }, (_, i) => `    at f${i} (${BASE}agent.js:${i + 1}:1)`).join('\n');
        assert.equal(internals.faultOf('Error', stack, BASE).frames.length, 12);
    });
});

test('counting a fault', async (t) => {
    const boom = () => {
        const error = new TypeError('le texte de l’étudiant');
        error.stack = `TypeError: le texte de l’étudiant\n    at flush (${BASE}agent.js:323:15)`;
        return error;
    };

    await t.test('counted as error.runtime, kept once with its count, without the message', () => {
        const { internals, storage } = agent();
        internals.countRuntimeError(boom());
        internals.countRuntimeError(boom());
        assert.deepEqual(counters(storage), { 'error.runtime': 2 });
        assert.deepEqual(plain(storage.read('telemetryFaults')), [{ type: 'TypeError', frames: ['flush@agent.js:323:15'], count: 2 }]);
        assert.doesNotMatch(JSON.stringify(storage.read('telemetryFaults')), /étudiant/);
    });

    await t.test('ten distinct faults at most; the eleventh is still counted', () => {
        const { internals, storage } = agent();
        for (let i = 1; i <= 11; i++) {
            const error = new Error('x');
            error.stack = `Error: x\n    at f (${BASE}agent.js:${i}:1)`;
            internals.countRuntimeError(error);
        }
        assert.equal(storage.read('telemetryFaults').length, 10);
        assert.deepEqual(counters(storage), { 'error.runtime': 11 });
    });

    await t.test('from the window: the error event\'s error, the rejection\'s reason', () => {
        const { internals, storage, windowListeners } = agent();
        internals.watchErrors();
        windowListeners.get('error')({ filename: `${BASE}agent.js`, message: 'boom', error: boom() });
        windowListeners.get('error')({ filename: `${BASE}agent.js`, message: 'boom', error: null });
        windowListeners.get('unhandledrejection')({ reason: boom() });
        assert.deepEqual(plain(storage.read('telemetryFaults')), [
            { type: 'TypeError', frames: ['flush@agent.js:323:15'], count: 2 },
            { type: 'Other', frames: [], count: 1 },
        ]);
    });
});

test('sending the counters', async (t) => {
    await t.test('the faults leave with the counters, and are forgotten with them', async () => {
        const fault = { type: 'TypeError', frames: ['flush@agent.js:323:15'], count: 2 };
        const { internals, calls, storage } = agent({ stored: { ...PAIRED, telemetry: { 'error.runtime': 2 }, telemetryFaults: [fault] } });
        await internals.flushTelemetry();
        const [call] = telemetryCalls(calls);
        assert.deepEqual(call.body.measurements[0].values, { 'error.runtime': 2 });
        assert.deepEqual(call.body.exceptions, [{
            type: 'TypeError', value: '',
            stacktrace: { frames: [{ function: 'flush', filename: 'agent.js', lineno: 323, colno: 15 }] },
            context: { count: '2' },
        }]);
        assert.deepEqual(plain(storage.read('telemetryFaults')), []);
    });

    await t.test('a stored frame becomes a Faro frame: no function without a name, and none of another shape', async () => {
        const fault = { type: 'Other', frames: ['taskpane.js:387:5', 'Queue.drain@agent.js:40:9', 'not a frame'], count: 1 };
        const { internals, calls } = agent({ stored: { ...PAIRED, telemetry: { 'error.runtime': 1 }, telemetryFaults: [fault] } });
        await internals.flushTelemetry();
        const [call] = telemetryCalls(calls);
        assert.deepEqual(call.body.exceptions[0].stacktrace.frames, [
            { filename: 'taskpane.js', lineno: 387, colno: 5 },
            { function: 'Queue.drain', filename: 'agent.js', lineno: 40, colno: 9 },
        ]);
    });

    await t.test('the faults are kept for next time when the engine does not answer', async () => {
        const fault = { type: 'TypeError', frames: ['flush@agent.js:323:15'], count: 2 };
        const { internals, storage } = agent({ down: true, stored: { ...PAIRED, telemetry: { 'error.runtime': 2 }, telemetryFaults: [fault] } });
        await internals.flushTelemetry();
        assert.deepEqual(plain(storage.read('telemetryFaults')), [fault]);
    });

    await t.test('the body is Faro\'s, the counters in the vocabulary\'s order, sent with the token and no agent header', async () => {
        const { internals, calls } = agent({ stored: { ...PAIRED, telemetry: { started: 3, 'error.runtime': 1, installed: 1 } } });
        await internals.flushTelemetry();
        const [call] = telemetryCalls(calls);
        assert.equal(call.url, 'https://engine.test/faro/agents');
        assert.equal(call.method, 'POST');
        // A build of a checkout is unstamped: `meta.app` then has no version. No fault, no
        // `exceptions`.
        assert.equal(call.raw, '{"meta":{"sdk":{"name":"certimens-agent","version":"1"},'
            + '"app":{"name":"word","namespace":"certimens-agents"}},'
            + '"measurements":[{"type":"agent.counters","values":{"installed":1,"started":3,"error.runtime":1},'
            + '"context":{"host":"Word","host_version":"16.0.18129.20158","os":"windows"}}]}');
        // The token and Content-Type alone: the pane is cross-origin, and the preflight allows
        // nothing else — no agent header. The token rides in the header, never in the body.
        assert.deepEqual(plain(call.headers), { 'Authorization': 'Bearer api-token', 'Content-Type': 'application/json' });
        assert.equal(call.headers['X-Certimens-Agent'], undefined);
        assert.doesNotMatch(call.raw, /api-token/);
    });

    await t.test('the host context is what Office says, in the contract\'s words', async () => {
        const cases = [
            [{ host: 'Word', platform: 'OfficeOnline', version: '16.0.19000.10000' }, { host: 'Word Online', host_version: '16.0.19000.10000' }],
            [{ host: 'Word', platform: 'Mac', version: '16.92' }, { host: 'Word', host_version: '16.92', os: 'macos' }],
            [{ host: 'Word', platform: 'iOS', version: '2.92' }, { host: 'Word', host_version: '2.92', os: 'ios' }],
            [{ host: 'Word', platform: 'Android', version: '16.0' }, { host: 'Word', host_version: '16.0', os: 'android' }],
            [{ host: 'Word', platform: 'Universal', version: '16.0' }, { host: 'Word', host_version: '16.0', os: 'windows' }],
            // Reduced to a software name's characters, 64 at most; an unknown platform names no system.
            [{ host: 'Word', platform: 'Toaster', version: '16.0/<b>' + 'x'.repeat(80) }, { host: 'Word', host_version: ('16.0b' + 'x'.repeat(80)).slice(0, 64) }],
            // A Word too old for diagnostics says nothing but that it is Word.
            [null, { host: 'Word' }],
        ];
        for (const [diagnostics, context] of cases) {
            const { internals, calls } = agent({ document: wordDocument({ diagnostics }), stored: { ...PAIRED, telemetry: { started: 1 } } });
            await internals.flushTelemetry();
            const [call] = telemetryCalls(calls);
            assert.deepEqual(call.body.measurements[0].context, context, JSON.stringify(diagnostics));
        }
    });

    await t.test('the send carries a time limit, like every other call', async () => {
        const { internals, calls } = agent({ stored: { ...PAIRED, telemetry: { started: 1 } } });
        await internals.flushTelemetry();
        assert.equal(telemetryCalls(calls)[0].signal.timeoutMs, 30 * 1000);
    });

    // A state read when the counters are due, not an event: at most one word of each family per
    // send, bands exclusive, from the windows still waiting.
    await t.test('the queue is sampled when the counters are due, and gives them something to say', async (t) => {
        const waiting = (count, age) => Array.from({ length: count }, (_, i) => ({ ...WINDOW, id: `w${i}`, seq: i, at: 1_000_000 - age }));
        const cases = [
            [waiting(9, 0), {}],
            [waiting(10, 0), { 'queue.backlog_10': 1 }],
            [waiting(99, 0), { 'queue.backlog_10': 1 }],
            [waiting(100, 0), { 'queue.backlog_100': 1 }],
            [waiting(1, 60 * 60 * 1000 - 1), {}],
            [waiting(1, 60 * 60 * 1000), { 'queue.stale_1h': 1 }],
            [waiting(1, 24 * 60 * 60 * 1000), { 'queue.stale_1d': 1 }],
            [waiting(120, 2 * 24 * 60 * 60 * 1000), { 'queue.backlog_100': 1, 'queue.stale_1d': 1 }],
        ];
        for (const [queue, expected] of cases) {
            await t.test(`${queue.length} waiting, the oldest for ${1_000_000 - queue[0].at} ms`, async () => {
                const { internals, calls } = agent({ stored: { ...PAIRED, queue } });
                await internals.flushTelemetry();
                const [call] = telemetryCalls(calls);
                assert.deepEqual(call ? call.body.measurements[0].values : {}, expected);
            });
        }
    });

    await t.test('the oldest is the oldest sealed, wherever it sits, and what has left is not waiting', async () => {
        const hour = 60 * 60 * 1000;
        const queue = [{ ...WINDOW, id: 'gone', at: 1_000_000 - 30 * hour }, { ...WINDOW, id: 'w1', at: 1_000_000 },
            { ...WINDOW, id: 'held', at: 1_000_000 - 2 * hour }];
        const { internals, calls } = agent({ stored: { ...PAIRED, queue, queueSent: 'gone' } });
        await internals.flushTelemetry();
        assert.deepEqual(telemetryCalls(calls)[0].body.measurements[0].values, { 'queue.stale_1h': 1 });
    });

    await t.test('sampled once per send that is due, not every minute', async () => {
        const queue = Array.from({ length: 12 }, (_, i) => ({ ...WINDOW, id: `w${i}`, seq: i }));
        const { internals, storage, time } = agent({ stored: { ...PAIRED, queue }, telemetry: answer(503) });
        await internals.flushTelemetry();
        time.advance(60);
        await internals.flushTelemetry();
        assert.deepEqual(counters(storage), { 'queue.backlog_10': 1 });
        // A report that did not leave: the next sample replaces its state, it does not add to it.
        time.advance(15 * 60);
        await internals.flushTelemetry();
        assert.deepEqual(counters(storage), { 'queue.backlog_10': 1 });
    });

    await t.test('a sample replaces the states a report that did not leave kept', async () => {
        const queue = Array.from({ length: 12 }, (_, i) => ({ ...WINDOW, id: `w${i}`, seq: i }));
        const { internals, storage } = agent({ stored: { ...PAIRED, queue,
            telemetry: { started: 1, 'queue.backlog_100': 3, 'queue.stale_1d': 2 } }, telemetry: answer(503) });
        await internals.flushTelemetry();
        assert.deepEqual(counters(storage), { started: 1, 'queue.backlog_10': 1 });
    });

    await t.test('the clock: the Date of the last engine answer, read once', async () => {
        const cases = [[30, {}], [60, { 'clock.ahead_1m': 1 }], [299, { 'clock.ahead_1m': 1 }], [300, { 'clock.ahead_5m': 1 }],
            [-299, {}], [-300, { 'clock.behind_5m': 1 }]];
        for (const [seconds, expected] of cases) {
            const run = {};
            Object.assign(run, agent({ stored: { ...PAIRED, queue: [QUEUED()] }, telemetry: answer(503),
                metrics: () => json(null, { status: 201, headers: { Date: new Date(run.time.now - seconds * 1000).toUTCString() } }) }));
            await run.internals.drain();
            await run.internals.flushTelemetry();
            assert.deepEqual(counters(run.storage), expected, String(seconds));
            // Never written where the documents share their storage.
            assert.doesNotMatch(JSON.stringify([...run.storage.map.keys()]), /clock/i);
        }
    });

    await t.test('an answer is read once: the next send does not say it again', async () => {
        const run = {};
        Object.assign(run, agent({ stored: { ...PAIRED, queue: [QUEUED()] },
            metrics: () => json(null, { status: 201, headers: { Date: new Date(run.time.now - 600 * 1000).toUTCString() } }) }));
        await run.internals.drain();
        await run.internals.flushTelemetry();
        assert.equal(telemetryCalls(run.calls)[0].body.measurements[0].values['clock.ahead_5m'], 1);
        run.time.advance(16 * 60);
        run.internals.countEvent('started');
        await run.internals.flushTelemetry();
        assert.deepEqual(telemetryCalls(run.calls)[1].body.measurements[0].values, { started: 1 });
    });

    await t.test('unpaired, the queue says nothing: it is empty by construction', async () => {
        const { internals, storage } = agent({ stored: { config: { engineUrl: 'https://engine.test' } } });
        await internals.flushTelemetry();
        assert.deepEqual(counters(storage), {});
    });

    await t.test('unpaired, they go to the anonymous door of the configured address, with no token', async () => {
        // An install that never pairs, or fails before it does, is heard of all the same — with
        // nothing that names it: no Authorization, no agent header, the same body.
        const { internals, calls, storage } = agent({ stored: { config: { engineUrl: 'https://engine.test' }, telemetry: { installed: 1 } } });
        await internals.flushTelemetry();
        assert.equal(calls.length, 1);
        const [call] = calls;
        assert.equal(call.url, 'https://engine.test/faro/agents/anonymous');
        assert.deepEqual({ ...call.headers }, { 'Content-Type': 'application/json' });
        assert.deepEqual(Object.keys(call.body.meta), ['sdk', 'app']);
        assert.deepEqual(call.body.measurements[0].values, { installed: 1 });
        assert.deepEqual(counters(storage), {});
    });

    await t.test('paired, the token door', async () => {
        const { internals, calls } = agent({ stored: { ...PAIRED, telemetry: { installed: 1 } } });
        await internals.flushTelemetry();
        assert.deepEqual(calls.map((c) => c.url), ['https://engine.test/faro/agents']);
        assert.equal(calls[0].headers['Authorization'], 'Bearer api-token');
    });

    await t.test('unpaired, an address the agent refuses gets nothing, and the counts wait', async () => {
        const { internals, calls, storage } = agent({ stored: { config: { engineUrl: 'http://engine.example.fr' }, telemetry: { installed: 1 } } });
        await internals.flushTelemetry();
        assert.equal(calls.length, 0);
        assert.deepEqual(counters(storage), { installed: 1 });
    });

    await t.test('nothing leaves when there is nothing to say', async () => {
        const { internals, calls } = agent({ stored: PAIRED });
        await internals.flushTelemetry();
        assert.equal(calls.length, 0);
    });

    await t.test('at most once every fifteen minutes, across every open document', async () => {
        const { internals, calls, time, storage } = agent({ stored: { ...PAIRED, telemetry: { started: 1 } }, telemetry: answer(503) });
        await internals.flushTelemetry();
        time.advance(60);
        await internals.flushTelemetry();
        assert.equal(telemetryCalls(calls).length, 1, 'the minute tick does not send every minute');
        // Another document's instance, over the same storage: the claim stands for it too.
        const other = agent({ stored: Object.fromEntries([...storage.map].map(([k, v]) => [k.slice('certimens.'.length), JSON.parse(v)])),
            telemetry: answer(503) });
        other.time.advance(60);
        await other.internals.flushTelemetry();
        assert.equal(telemetryCalls(other.calls).length, 0);
        time.advance(15 * 60);
        await internals.flushTelemetry();
        assert.equal(telemetryCalls(calls).length, 2);
    });

    await t.test('a 2xx takes off what was sent, and keeps what was counted during the send', async () => {
        let release;
        const { internals, storage } = agent({
            stored: { ...PAIRED, telemetry: { started: 2, 'error.engine': 1 } },
            telemetry: () => new Promise((resolve) => { release = resolve; }),
        });
        const flushing = internals.flushTelemetry();
        internals.countEvent('error.engine');
        internals.countEvent('network.failure');
        release(json(null, { status: 202 }));
        await flushing;
        assert.deepEqual(counters(storage), { 'error.engine': 1, 'network.failure': 1 });
    });

    await t.test('no answer, a 5xx, a 429, a 404 or a 401: kept for next time, and not counted', async () => {
        for (const options of [{ down: true }, { telemetry: answer(500) }, { telemetry: answer(429) }, { telemetry: answer(404) },
            { telemetry: answer(401) }]) {
            const { internals, storage } = agent({ stored: { ...PAIRED, telemetry: { started: 1 } }, ...options });
            await internals.flushTelemetry();
            assert.deepEqual(counters(storage), { started: 1 }, JSON.stringify(Object.keys(options)));
        }
    });

    await t.test('a 401 keeps the counts, is not error.auth, and signs nobody out', async () => {
        const { internals, storage, calls } = agent({ stored: { ...PAIRED, telemetry: { started: 1 } }, telemetry: answer(401) });
        await internals.flushTelemetry();
        assert.deepEqual(counters(storage), { started: 1 });
        assert.equal(storage.read('config').token, 'api-token');
        assert.equal(storage.read('signedIn'), true);
        assert.equal(telemetryCalls(calls).length, 1);
        assert.equal(calls.length, 1, 'a 401 here sets nothing else off');
    });

    await t.test('the token sent is the one held at send time', async () => {
        const { internals, calls } = agent({ stored: { ...PAIRED, config: { ...PAIRED.config, token: 'newer-token' }, telemetry: { started: 1 } } });
        await internals.flushTelemetry();
        assert.equal(telemetryCalls(calls)[0].headers['Authorization'], 'Bearer newer-token');
    });

    await t.test('a 2xx, a 400 or a 413: dropped, and not counted either', async () => {
        for (const status of [200, 202, 204, 400, 413]) {
            const { internals, storage } = agent({ stored: { ...PAIRED, telemetry: { started: 1 } }, telemetry: answer(status) });
            await internals.flushTelemetry();
            assert.deepEqual(counters(storage), {}, String(status));
        }
    });
});

// The two doors the engine closes on a copy, worded by the add-in rather than passed on in the
// engine's English: still refusals, counted as such.
test('a deadline gone by and an exam whose time ran out are said in a sentence', async (t) => {
    for (const [code, key] of [['deadline_passed', 'error.deadlinePassed'], ['exam_time_over', 'error.examTimeOver']]) {
        await t.test(code, async () => {
            const { internals, storage } = agent({ stored: PAIRED, dictionary: true,
                update: () => json({ code, error: 'refused in English' }, { status: 403 }) });
            await assert.rejects(() => internals.submitDocument('engine-1', 'a1'), (err) => {
                assert.equal(err.status, 403);
                assert.equal(err.message, internals.MESSAGES.fr[key]);
                return true;
            });
            assert.deepEqual(counters(storage), { 'error.rejected': 1 });
        });
    }
});

// The three states of a sitting that hold an exam copy without closing it: a 403 each on a write,
// said in a sentence, and — unlike the two doors above — not a refusal to count.
test('an exam that holds a copy is said in a sentence, and is not counted', async (t) => {
    for (const [code, key] of [['exam_locked', 'error.examLocked'], ['exam_paused', 'error.examPaused'], ['exam_not_started', 'error.examNotStarted']]) {
        await t.test(code, async () => {
            const { internals, storage } = agent({ stored: PAIRED, dictionary: true,
                update: () => json({ code, error: 'refused in English' }, { status: 403 }) });
            await assert.rejects(() => internals.submitDocument('engine-1', 'a1'), (err) => {
                assert.equal(err.status, 403);
                assert.equal(err.code, code);
                assert.equal(err.message, internals.MESSAGES.fr[key]);
                return true;
            });
            assert.deepEqual(counters(storage), {});
        });
    }
});

test('signing out keeps the counters: they belong to no account', async () => {
    const { internals, storage } = agent({ stored: { ...PAIRED, config: { ...PAIRED.config, tokenId: 'tok-1' }, telemetry: { installed: 1 } } });
    await internals.logout();
    assert.deepEqual(counters(storage), { installed: 1 });
});

// What only shows with two things happening at once: a take-back in flight while the queue
// drains, a window sealed while the student signs out, an engine that refuses without being down.
test('the queue and the take-back do not wait on each other', async (t) => {
    const within = (promise, label) => Promise.race([
        promise,
        new Promise((_, reject) => { setTimeout(() => reject(new Error(label + ' never came back')), 500); }),
    ]);

    await t.test('a window sealed while the file is being taken back leaves, to the record it rejoins', async () => {
        const { calls, internals } = agent({
            stored: { config: PAIRED.config, signedIn: true },
            document: wordDocument({ properties: CARRIED }),
            documents: { f9: 'Mémoire' },
        });
        internals.startResume(UUID);
        await within(internals.enqueue({ ...WINDOW, documentId: UUID }), 'the drain');
        assert.ok(calls.some((c) => c.url.endsWith('/api/documents/f9/metrics')));
        assert.equal(calls.filter((c) => c.url.endsWith('/api/documents')).length, 0);
        await within(internals.createFileFor(UUID, 'Mémoire', 'Mémoire'), 'the creation');
    });

    await t.test('a file opened before pairing is taken back once somebody is signed in', async () => {
        const { calls, storage, internals } = agent({
            document: wordDocument({ properties: CARRIED }),
            documents: { f9: 'Mémoire' },
        });
        await internals.startResume(UUID).catch(() => null);    // nobody signed in: nothing asked
        assert.equal(calls.length, 0);
        await internals.adoptToken('https://engine.test', 'api-token');
        await internals.enqueue({ ...WINDOW, documentId: UUID });
        assert.equal(storage.read('engineIds')[UUID], 'f9');
        assert.equal(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/documents')).length, 0,
            'a second document was opened');
    });

    await t.test('an engine out of reach decides nothing: no document is created in its place', async () => {
        const world = agent({
            stored: { config: PAIRED.config, signedIn: true },
            document: wordDocument({ properties: CARRIED }),
            documents: { f9: 'Mémoire' },
            down: true,
        });
        await world.internals.startResume(UUID).catch(() => null);
        await world.internals.enqueue({ ...WINDOW, documentId: UUID });
        assert.equal(world.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/documents')).length, 0);
        assert.equal(world.storage.read('queue').length, 1, 'the window waits');
    });

    // The drain reads a 400 or a 409 as the engine refusing the window, and drops it. One that
    // comes from the take-back says nothing of the window: unmarked, every window of that file
    // was thrown away without a word. Marked like a creation that failed, it waits.
    const refusing = (status) => () => json({ error: 'refused' }, { status });
    const failures = [
        ['whose token this is answers 409', 409, { me: refusing(409) }],
        ['the document the file names answers 409', 409, { documentStatus: 409 }],
        ['the document the file names answers 500', 500, { documentStatus: 500 }],
    ];
    for (const [what, status, engine] of failures) {
        await t.test(`a take-back that fails keeps the window: ${what}`, async () => {
            const { calls, storage, internals } = agent({
                stored: { config: PAIRED.config, signedIn: true },
                document: wordDocument({ properties: CARRIED }),
                ...engine,
            });
            await internals.startResume(UUID).catch(() => null);
            await within(internals.enqueue({ ...WINDOW, documentId: UUID }), 'the drain');
            assert.equal(storage.read('queue').length, 1, 'the window waits');
            assert.equal(storage.read('queueSent'), '');
            assert.equal(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/documents')).length, 0);
            assert.equal(pushes(calls).length, 0);
            // What the drain is handed says which failure it is, whatever the status.
            await assert.rejects(() => internals.pushItem(internals.getConfig(), internals.getState(), { ...WINDOW, documentId: UUID }),
                (err) => err.status === status && err.creation === true);
        });
    }
});

// The pane asks for its document every time it shows it. The read it uses also serves public
// documents, so an engine that cannot name the caller answers what it answers a stranger: 404.
test('a linked document that answers 404 is forgotten only if the token still stands', async (t) => {
    await t.test('the token died: the link is kept, and the 401 is what the pane hears', async () => {
        const { storage, internals } = agent({ stored: PAIRED, me: () => json({ error: 'unauthorized' }, { status: 401 }) });
        await assert.rejects(() => internals.docInfo('doc1'), (err) => err.status === 401);
        assert.deepEqual(storage.read('engineIds'), { doc1: 'engine-1' });
    });

    await t.test('the token stands: the document is gone, and so is the link', async () => {
        const { calls, storage, internals } = agent({ stored: PAIRED });
        assert.deepEqual({ ...await internals.docInfo('doc1') }, { engineId: null, file: null });
        assert.deepEqual(storage.read('engineIds'), {});
        assert.deepEqual(calls.map((c) => c.url.split('/api/')[1]), ['documents/engine-1', 'auth/me']);
    });
});

test('signing out leaves nothing for the next account', async (t) => {
    await t.test('a window sealed after the sign-out is not queued', async () => {
        const { storage, internals } = agent({ stored: PAIRED });
        await internals.logout();
        await internals.enqueue(WINDOW);    // the idle timer of a keystroke typed while signing out
        assert.equal(storage.read('queue'), undefined);
        assert.equal(storage.read('signedIn'), false);
    });

    await t.test('what waits is sent first, whatever another pane\'s lease says', async () => {
        const { calls, storage, internals } = agent({
            stored: { ...PAIRED, queue: [{ ...WINDOW, id: 'w1' }], drainLease: { owner: 'another-pane', until: Date.now() + 30000 } },
        });
        await internals.logout();
        assert.deepEqual(pushes(calls).map((c) => c.body.windows.map((w) => w.seq)), [[4]]);
        assert.equal(storage.read('drainLease'), undefined);
    });

    await t.test('the lease is given back when the drain is over', async () => {
        const { storage, internals } = agent({ stored: { ...PAIRED, queue: [{ ...WINDOW, id: 'w1' }] } });
        await internals.drain();
        assert.equal(storage.read('drainLease'), undefined);
    });
});

test('what sign-out says of the token', async (t) => {
    const page = (status) => ({ ...json(null, { status, headers: { 'content-type': 'text/html' } }), json: () => Promise.reject(new SyntaxError('<')) });
    const unauthorized = () => json({ error: 'unauthorized' }, { status: 401 });
    const session = { ...PAIRED, config: { ...PAIRED.config, tokenId: 'tok-1' } };
    const gone = () => json({ code: 'token_not_found', error: 'gone' }, { status: 404 });
    const cases = [
        ['the engine ended it', true, { logout: () => json(null, { status: 204 }) }],
        ['a proxy answers the sign-out', false, { logout: () => page(200) }],
        ['a limiter answers the sign-out', false, { logout: () => json({}, { status: 429 }) }],
        ['the engine failed at the sign-out', false, { logout: () => json({ error: 'boom' }, { status: 503 }) }],
        // An engine that does not take a sign-out from an agent: by the id, then asked.
        ['revoked, and the engine refuses it', true, { me: unauthorized }],
        ['already dead', true, { revoke: unauthorized }],
        ['already gone', true, { revoke: gone, me: unauthorized }],
        // The id came from a list another agent headed: what died is that agent's token.
        ['another token was revoked', false, {}],
        ['an id the engine does not know, a token it still takes', false, { revoke: gone }],
        ['a proxy answers 404', false, { revoke: () => page(404), me: unauthorized }],
        ['a proxy answers 401', false, { revoke: () => page(401), me: unauthorized }],
        ['a proxy answers 200', false, { revoke: () => page(200), me: unauthorized }],
        ['a proxy answers for the engine afterwards', false, { me: () => page(401) }],
        ['the engine failed', false, { revoke: () => json({ error: 'boom' }, { status: 503 }), me: unauthorized }],
    ];
    for (const [what, revoked, engine] of cases) {
        await t.test(what, async () => {
            const { storage, internals } = agent({ stored: session, ...engine });
            assert.equal(await internals.logout(), revoked);
            assert.equal(storage.read('config').token, undefined, 'erased here whatever the engine said');
        });
    }

    await t.test('ended by the token itself, once, and by no id', async () => {
        const { calls, internals } = agent({ stored: PAIRED, logout: () => json(null, { status: 204 }) });
        assert.equal(await internals.logout(), true);
        const [ended] = calls.filter((c) => c.url.endsWith('/api/auth/logout'));
        assert.equal(ended.method, 'POST');
        assert.equal(ended.headers.Authorization, `Bearer ${PAIRED.config.token}`);
        assert.equal(calls.filter((c) => c.method === 'DELETE').length, 0);
    });

    await t.test('no request, no claim', async () => {
        const { calls, internals } = agent({ stored: PAIRED });     // no id kept beside the token
        assert.equal(await internals.logout(), false);
        assert.equal(calls.filter((c) => c.method === 'DELETE').length, 0);
    });
});

test('a pairing that ended meanwhile signs nobody in', async (t) => {
    await t.test('the token is not adopted', async () => {
        const { storage, internals } = agent();
        assert.equal(await internals.adoptToken('https://engine.test', 'api-token', () => false), null);
        assert.equal(storage.read('config'), undefined);
        assert.equal(storage.read('signedIn'), undefined);
    });

    await t.test('and is revoked', async () => {
        let alive = true;
        const { calls, internals } = agent({
            revoke: () => { alive = false; return json(null, { status: 204 }); },
            me: () => (alive ? json({ email: 'a@b.fr' }) : json({ error: 'unauthorized' }, { status: 401 })),
        });
        assert.equal(await internals.revokeToken({ engineUrl: 'https://engine.test', token: 'api-token' }, true), true);
        const [revoked] = calls.filter((c) => c.method === 'DELETE');
        assert.ok(revoked.url.endsWith('/api/auth/tokens/tok-1'));
        assert.equal(revoked.headers.Authorization, 'Bearer api-token');
    });

    await t.test('unless the engine cannot be asked', async () => {
        assert.equal(await agent({ down: true }).internals.revokeToken({ engineUrl: 'https://engine.test', token: 'api-token' }, true), false);
    });
});

test('what an account left is kept only for the same account', async (t) => {
    const accounts = [
        ['a@b.fr', 'a@b.fr', true], ['a@b.fr', 'b@b.fr', false],
        // Nothing proves these are one account.
        ['', 'b@b.fr', false], ['', '', false], ['a@b.fr', '', false],
    ];
    for (const [before, after, kept] of accounts) {
        await t.test(`${before || 'no e-mail'}, then ${after || 'no e-mail'}`, async () => {
            const { storage, internals } = agent({
                stored: { ...PAIRED, config: { ...PAIRED.config, email: before }, status: { state: 'auth_error' } },
                me: () => json({ email: after }),
            });
            await internals.adoptToken('https://engine.test', 'other-token');
            assert.deepEqual(storage.read('engineIds'), kept ? { doc1: 'engine-1' } : undefined);
        });
    }

    // The id decides whatever the e-mails say; the e-mail only when one of the ids is unknown.
    for (const [what, before, me, ids, kept] of [
        ['one id, a new e-mail', 'u1', { id: 'u1', email: 'new@b.fr' }, {}, true],
        ['one e-mail, two ids', 'u1', { id: 'u2', email: 'a@b.fr' }, {}, false],
        ['the id of the pairing answer', 'u1', { email: 'a@b.fr' }, { tokenId: 'tok-9', userId: 'u2' }, false],
        ['a session kept before the id was', undefined, { id: 'u1', email: 'a@b.fr' }, {}, true],
    ]) {
        await t.test(what, async () => {
            const { storage, internals } = agent({
                stored: { ...PAIRED, config: { ...PAIRED.config, email: 'a@b.fr', userId: before } }, me: () => json(me),
            });
            await internals.adoptToken('https://engine.test', 'other-token', undefined, ids);
            assert.deepEqual(storage.read('engineIds'), kept ? { doc1: 'engine-1' } : undefined);
            assert.equal(storage.read('config').userId, me.id || ids.userId);
            assert.equal(storage.read('config').tokenId, ids.tokenId || 'tok-1');
        });
    }
});

// The sensor of every open document measures for one account, and drops what it holds when that
// account ends (sensor.js, `followAccount`).
test('an account that ends is said to the sensors, before the next one is written', async (t) => {
    const watched = async (options, run) => {
        const world = agent(options);
        const heard = [];
        world.internals.onAccountChange(() => heard.push([world.internals.accountEpoch(), world.storage.read('config').token]));
        await run(world);
        return heard;
    };
    await t.test('another account pairs over a refused token, with no sign-out', async () => {
        const heard = await watched({
            stored: { ...PAIRED, config: { ...PAIRED.config, email: 'a@b.fr' }, status: { state: 'auth_error' } },
            me: () => json({ email: 'b@b.fr' }),
        }, ({ internals }) => internals.adoptToken('https://engine.test', 'other-token'));
        assert.deepEqual(heard, [[1, PAIRED.config.token]]);
    });
    await t.test('a sign-out', async () => {
        assert.equal((await watched({ stored: PAIRED }, ({ internals }) => internals.logout())).length, 1);
    });
    await t.test('the same account pairing again ends nothing', async () => {
        assert.deepEqual(await watched({ stored: { ...PAIRED, config: { ...PAIRED.config, email: 'a@b.fr' } } },
            ({ internals }) => internals.adoptToken('https://engine.test', 'other-token')), []);
    });
    await t.test('and to the panes of the other documents', () => {
        const world = agent({ stored: PAIRED });
        let heard = 0;
        world.internals.onAccountChange(() => heard++);
        world.internals.watchOtherPanes(() => {}, () => {});
        world.windowListeners.get('storage')({ key: PREFIX + 'accountEpoch', newValue: '1' });
        assert.equal(heard, 1);
    });
});

test('only a 401 the engine wrote ends the session', async () => {
    const page = () => ({ ...json(null, { status: 401 }), json: () => Promise.reject(new SyntaxError('<html>')) });
    for (const [metrics, state] of [[page, 'offline'], [() => json({ code: 'unauthenticated', error: 'no' }, { status: 401 }), 'auth_error']]) {
        const { storage, internals } = agent({ stored: PAIRED, metrics });
        await internals.enqueue(WINDOW);
        assert.equal(storage.read('status').state, state);
        assert.equal(storage.read('queue').length, 1, 'the window waits');
    }
});

// Every pane has its own lock over one storage: a sign-out made in another one does not wait for
// a call this one has in flight.
test('an answer that comes after the session ended writes nothing', async (t) => {
    const ended = (world) => {
        world.storage.setItem(PREFIX + 'config', JSON.stringify({ engineUrl: 'https://engine.test', token: 'next-account' }));
        for (const key of ['engineIds', 'engineSources', 'syncedTitles', 'queue', 'status']) world.storage.removeItem(PREFIX + key);
    };
    const nothingLeft = ({ storage }) => {
        for (const key of ['engineIds', 'engineSources', 'syncedTitles', 'status']) assert.equal(storage.read(key), undefined, key);
    };

    await t.test('a document created', async () => {
        const world = agent({ stored: { ...PAIRED, engineIds: {} }, creation: () => { ended(world); return null; } });
        await world.internals.enqueue({ ...WINDOW, documentSource: SOURCE });
        nothingLeft(world);
        assert.deepEqual(pushes(world.calls), []);
    });

    await t.test('a document taken back', async () => {
        const world = agent({
            stored: { config: PAIRED.config, signedIn: true }, document: wordDocument({ properties: CARRIED }), documents: { f9: 'Mémoire' },
            me: () => { ended(world); return json({ email: 'a@b.fr', role: 'student' }); },
        });
        await assert.rejects(() => world.internals.startResume(UUID), (err) => err.status === 401);
        nothingLeft(world);
    });

    await t.test('a window sent', async () => {
        const world = agent({
            stored: { ...PAIRED, queue: [{ ...WINDOW, id: 'w1' }, { ...WINDOW, seq: 5, id: 'w2' }] },
            metrics: () => { ended(world); return json(null); },
        });
        await world.internals.drain();
        assert.equal(pushes(world.calls).length, 1, 'went on under a session that is over');
        nothingLeft(world);
    });
});

test('a document the engine refuses holds up no other', async (t) => {
    const refused = (status, code = 'refused') => () => json({ code, error: 'refused' }, { status });
    const queue = [
        { ...WINDOW, documentId: 'doc2', id: 'w1' }, { ...WINDOW, id: 'w2' },
        { ...WINDOW, documentId: 'doc2', seq: 5, id: 'w3' }, { ...WINDOW, seq: 5, id: 'w4' },
    ];
    const cases = [
        ['its creation (403)', {}, { creation: refused(403, 'quota_exceeded') }],
        ['its creation (400)', {}, { creation: refused(400) }],
        ['a write to it (403)', { doc2: 'engine-2' },
            { metrics: (body, url) => (url.includes('/engine-2/') ? refused(403)() : json(null)) }],
    ];
    for (const [what, linked, engine] of cases) {
        await t.test(what, async () => {
            const { calls, storage, internals } = agent({
                stored: { ...PAIRED, engineIds: { ...PAIRED.engineIds, ...linked }, queue }, ...engine,
            });
            await internals.drain();
            assert.deepEqual(pushes(calls).filter((c) => c.url.includes('/engine-1/')).map((c) => c.body.windows[0].seq), [4, 5]);
            // Its own windows wait, in their order, and the pane does not claim to be up to date.
            assert.deepEqual(storage.read('queue').map((item) => item.id), ['w1', 'w3']);
            assert.equal(internals.syncView().queued, 2);
            assert.equal(internals.syncView().state, 'idle');
            assert.deepEqual(internals.syncView().refused, { count: 1, message: 'refused' });
        });
    }

    await t.test('an engine that fails still stops the queue', async () => {
        const { calls, storage, internals } = agent({
            stored: { ...PAIRED, queue }, creation: () => json({ error: 'boom' }, { status: 503 }),
        });
        await internals.drain();
        assert.deepEqual(pushes(calls), []);
        assert.equal(storage.read('status').state, 'offline');
    });

    await t.test('a page answered in the engine\'s place forgets no link', async () => {
        const { storage, internals } = agent({
            stored: { ...PAIRED, queue: [{ ...WINDOW, id: 'w1' }] },
            metrics: () => ({ ...json(null, { status: 404 }), json: () => Promise.reject(new SyntaxError('<')) }),
        });
        await internals.drain();
        assert.deepEqual(storage.read('engineIds'), { doc1: 'engine-1' });
        assert.equal(storage.read('queue').length, 1);
    });
});

test('a lease no clock of ours wrote holds nobody', async () => {
    const { calls, internals } = agent({
        stored: { ...PAIRED, queue: [{ ...WINDOW, id: 'w1' }], drainLease: { owner: 'another-pane', until: Number.MAX_SAFE_INTEGER } },
    });
    await internals.drain();
    assert.equal(pushes(calls).length, 1);
});

test('no call follows a redirection', async () => {
    const { calls, internals } = agent({ stored: { ...PAIRED, telemetry: { started: 1 } } });
    await internals.enqueue(WINDOW);
    await internals.startPairing('https://engine.test');
    await internals.flushTelemetry();
    assert.ok(calls.some((c) => c.url.endsWith('/faro/agents')));
    assert.deepEqual([...new Set(calls.map((c) => c.redirect))], ['error']);
});

test('`offline` is an engine out of reach, not an engine that refused', async (t) => {
    await t.test('a window queued behind a 5xx is not stamped', async () => {
        const { storage, internals } = agent({ stored: PAIRED, metrics: () => json({ error: 'boom' }, { status: 503 }) });
        await internals.enqueue(WINDOW);
        await internals.enqueue({ ...WINDOW, seq: 5 });
        assert.equal(storage.read('status').reached, true);
        assert.deepEqual(storage.read('queue').map((item) => item.offline), [undefined, undefined]);
    });

    await t.test('a window queued with no answer at all is', async () => {
        const { storage, internals } = agent({ stored: PAIRED, down: true });
        await internals.enqueue(WINDOW);
        await internals.enqueue({ ...WINDOW, seq: 5 });
        assert.deepEqual(storage.read('queue').map((item) => item.offline), [undefined, true]);
    });

    // Each window sealed while the engine did not answer used to wait out its own attempt under
    // the queue's lock, and a sign-out queued behind all of them. The retry loop and the
    // `online` event are what try again; a window only joins the queue.
    await t.test('a window sealed while the engine is out of reach is queued, not tried', async () => {
        const { calls, storage, internals } = agent({ stored: { ...PAIRED, status: { state: 'offline' } } });
        await internals.enqueue(WINDOW);
        assert.equal(calls.length, 0, 'a send was attempted');
        assert.deepEqual(storage.read('queue').map((item) => [item.seq, item.offline]), [[WINDOW.seq, true]]);
        assert.equal(storage.read('status').state, 'offline');
    });

    for (const status of [{ state: 'offline', reached: true }, { state: 'idle' }]) {
        await t.test(`behind ${JSON.stringify(status)}, it is tried at once`, async () => {
            const { calls, storage, internals } = agent({ stored: { ...PAIRED, status } });
            await internals.enqueue(WINDOW);
            assert.equal(pushes(calls).length, 1);
            assert.equal(pushes(calls)[0].body.windows[0].offline, undefined);
            assert.deepEqual(storage.read('queue'), []);
            assert.equal(storage.read('status').state, 'synced');
        });
    }
});

test('a file name is a name, not an address', () => {
    const named = (url) => agent({ document: wordDocument({ url }) }).internals.documentName();
    assert.equal(named('C:\\Users\\a\\Rapport 100% final.docx'), 'Rapport 100% final');
    assert.equal(named('https://sp.test/Documents/M%C3%A9moire.docx'), 'Mémoire');
    assert.equal(named('https://sp.test/Documents/M%C3%A9moire.docx?from=/sites/a/b'), 'Mémoire');
});

// The engine keeps one living document per name and per account, and two files called
// « Mémoire » are an ordinary thing to have.
test('a document whose name is taken', async (t) => {
    const UNLINKED = { ...PAIRED, engineIds: {} };
    const nameTaken = () => json({ error: 'taken', code: 'document_name_taken' }, { status: 409 });
    const created = (calls) => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/documents')).map((c) => c.body.name);

    await t.test('from a sealed window, it takes a free name and the window leaves', async () => {
        let refusals = 1;
        const { calls, storage, internals } = agent({ stored: UNLINKED, creation: () => (refusals-- > 0 ? nameTaken() : null) });
        await internals.enqueue(WINDOW);
        const names = created(calls);
        assert.equal(names.length, 2);
        assert.match(names[1], /^Mémoire\.docx \(\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\)$/);
        assert.equal(pushes(calls).length, 1);
        assert.equal(storage.read('queue').length, 0);
    });

    await t.test('typed by the student, it is said and nothing is created behind them', async () => {
        const { calls, internals } = agent({ stored: UNLINKED, creation: nameTaken });
        await assert.rejects(() => internals.createFileFor('doc1', 'Mémoire', 'Mémoire'),
            (err) => err.code === 'document_name_taken' && err.message === 'error.nameTaken');
        assert.equal(created(calls).length, 1);
    });

    await t.test('a creation refused keeps the window: it is not the window that was refused', async () => {
        const { storage, internals } = agent({ stored: UNLINKED, creation: nameTaken });
        await internals.enqueue(WINDOW);
        assert.equal(storage.read('queue').length, 1);
    });
});

// --- "Signaler un problème" ---
//
// The pane opens the help form of the Certimens space, prefilled with a block describing the
// agent (docs/moteur.md, "Signaler un problème"). report.js builds it — the same file the
// extension's service worker loads — and this agent hands it its own values.
test('the problem report', async (t) => {
    const blockOf = (url) => {
        const fragment = new URL(url).hash;
        const details = new URLSearchParams(fragment.slice(fragment.indexOf('?') + 1)).get('details');
        return details.split('\n').map((line) => [line.slice(0, line.indexOf(': ')), line.slice(line.indexOf(': ') + 2)]);
    };

    await t.test('the link: the engine, the fragment, problem mode', () => {
        const { internals } = agent({ stored: PAIRED });
        const url = internals.reportLink();
        assert.match(url, /^https:\/\/engine\.test\/#report\?kind=problem&details=[^&#]+$/);
        assert.ok(url.startsWith(`https://engine.test/${internals.REPORT_FRAGMENT}?`));
    });

    await t.test('eleven lines, in the contract\'s order, with what this pane knows', () => {
        const { internals } = agent({
            stored: {
                ...PAIRED, paused: true,
                queue: [{ ...WINDOW, id: 'a' }, { ...WINDOW, id: 'b', seq: 5 }],
                status: { state: 'offline', reached: true },
                telemetry: { 'queue.dropped': 3, started: 4, bogus: 9 },
            },
        });
        const lines = blockOf(internals.reportLink());
        assert.deepEqual(lines.map(([key]) => key), ['agent', 'host', 'os', 'language', 'engine', 'signed_in',
            'paused', 'status', 'queued', 'counters', 'at']);
        assert.deepEqual(lines.map(([key]) => key), [...internals.REPORT_KEYS]);
        const values = Object.fromEntries(lines);
        // A checkout still holds the build placeholder: the declaration is then the kind alone,
        // exactly what the header says.
        assert.match(values.agent, /^word(\/.+)?$/);
        assert.equal(values.host, 'Word PC 16.0.18129.20158');
        assert.equal(values.os, 'Windows');
        assert.equal(values.language, 'en');
        assert.equal(values.engine, 'https://engine.test');
        assert.equal(values.signed_in, 'yes');
        assert.equal(values.paused, 'yes');
        assert.equal(values.status, 'offline (reached)');
        assert.equal(values.queued, '2');
        assert.equal(values.counters, 'started=4 queue.dropped=3');
        assert.match(values.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    });

    await t.test('Word on the web names no system, and an old Word names nothing', () => {
        const online = agent({ document: wordDocument({ diagnostics: { host: 'Word', platform: 'OfficeOnline', version: '16.0.19000.10000' } }) });
        const values = Object.fromEntries(blockOf(online.internals.reportLink()));
        assert.equal(values.host, 'Word OfficeOnline 16.0.19000.10000');
        assert.equal(values.os, 'unknown');
        // Not signed in, nothing measured, nothing counted: still eleven lines.
        assert.equal(values.signed_in, 'no');
        assert.equal(values.status, 'idle');
        assert.equal(values.counters, 'none');

        const old = agent({ document: wordDocument({ diagnostics: null }) });
        const bare = Object.fromEntries(blockOf(old.internals.reportLink()));
        assert.equal(bare.host, 'unknown');
        assert.equal(bare.os, 'unknown');
    });

    await t.test('no token, no device code, no e-mail, nothing of the document', () => {
        const { internals } = agent({
            stored: {
                ...PAIRED,
                config: { engineUrl: 'https://engine.test/sous-chemin', token: 'secret-api-token', tokenId: 'tok-9',
                    email: 'etudiante@univ-exemple.fr', displayName: 'Camille Martin', language: 'fr' },
                pairing: { deviceCode: 'device-secret', token: 'pending-secret' },
                titles: { doc1: 'Mémoire de master' }, queue: [{ ...WINDOW, id: 'a' }],
            },
        });
        const block = decodeURIComponent(internals.reportLink());
        for (const secret of ['secret-api-token', 'tok-9', 'etudiante', 'Camille', 'device-secret', 'pending-secret',
            'doc1', 'engine-1', 'Mémoire', 'sp.test', 'sous-chemin']) {
            assert.ok(!block.includes(secret), `${secret} is in the report`);
        }
    });

    await t.test('an address the rule refuses sends the link to the default engine', () => {
        for (const engineUrl of REFUSED) {
            const { internals } = agent({ stored: { config: { engineUrl, token: 'api-token' } } });
            assert.ok(internals.reportLink().startsWith('https://monespace.certimens.fr/#report?kind=problem&details='), engineUrl);
        }
    });

    await t.test('the block is capped on a line boundary, and a newline never forges a line', () => {
        const { internals } = agent();
        const long = Object.fromEntries(internals.REPORT_KEYS.map((key) => [key, 'z'.repeat(5000)]));
        const block = internals.reportBlock(long);
        assert.ok(block.length <= 1500);
        block.split('\n').forEach((line, i) => assert.ok(line.startsWith(`${internals.REPORT_KEYS[i]}: `) && line.endsWith('z')));
        assert.equal(internals.reportBlock({ host: 'Word\nengine: https://evil.test' }).split('\n').length, internals.REPORT_KEYS.length);
    });
});

// --- WHAT THE ENGINE KNEW AND THE PANE DID NOT SAY ---
//
// Four things read from answers the pane already receives (docs/moteur.md): the token's end
// date, the account's exemption from measurement, a delay the engine asked for, and — in the
// shared window, browser/tests/ui.test.mjs — what it holds of the document. The cases are those
// of browser/tests/background.test.mjs. What differs here is the storage: every open document
// shares it, so every write below is one another pane may be making too.

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const NOW = 1_000_000;
const iso = (ms) => new Date(ms).toISOString();
const QUEUED = (seq = 4) => ({ ...WINDOW, seq, id: 'w' + seq });

test('the token says when it expires, and the pane says it first', async (t) => {
    await t.test('adoption keeps the end date of its own token, beside its id', async () => {
        const { storage, internals } = agent({
            tokens: () => json([{ id: 'tok-9', expires_at: '2027-06-08T10:00:00+02:00' }, { id: 'tok-1', expires_at: '2026-12-25T00:00:00Z' }]),
        });
        await internals.adoptToken('https://engine.test', 'api-token');
        assert.equal(storage.read('config').tokenId, 'tok-9');
        assert.equal(storage.read('config').tokenExpiresAt, '2027-06-08T08:00:00.000Z');
    });

    await t.test('a token that does not expire, or a date that is not one, is kept as "none"', async () => {
        for (const expires of [undefined, null, '', 'never', 1796724000, '2027', { at: 1 }]) {
            const { storage, internals } = agent({ tokens: () => json([{ id: 'tok-1', expires_at: expires }]) });
            await internals.adoptToken('https://engine.test', 'api-token');
            assert.equal(storage.read('config').tokenExpiresAt, '', JSON.stringify(expires));
        }
    });

    const expiring = (expiresAt) => agent({ stored: { ...PAIRED, config: { ...PAIRED.config, tokenId: 'tok-1',
        tokenExpiresAt: typeof expiresAt === 'number' ? iso(NOW + expiresAt) : expiresAt } } });

    await t.test('the warning starts fourteen days before, and not one day earlier', () => {
        const days = (expiresAt) => expiring(expiresAt).internals.accountNotices().tokenDays;
        assert.equal(agent().internals.TOKEN_EXPIRY_WARN_DAYS, 14);
        assert.equal(days(14 * DAY), 14);
        assert.equal(days(15 * DAY), null);
        assert.equal(days(DAY), 1);
        assert.equal(days(0), 0);
        assert.equal(days(-2 * DAY), null, 'past its date, the refusal is what speaks');
        assert.equal(days(''), null, 'a token that does not expire');
        assert.equal(days('soon'), null);
    });

    await t.test('days are days of the calendar, not spans of twenty-four hours', () => {
        const { internals } = agent();
        const lateEvening = new Date(2026, 11, 10, 23, 0).getTime();
        assert.equal(internals.tokenDaysLeft(iso(new Date(2026, 11, 11, 1, 0).getTime()), lateEvening), 1);
        assert.equal(internals.tokenDaysLeft(iso(new Date(2026, 11, 12, 22, 0).getTime()), lateEvening), 2);
        assert.equal(internals.tokenDaysLeft(iso(new Date(2026, 11, 10, 23, 30).getTime()), lateEvening), 0);
    });

    await t.test('nobody signed in is warned of nothing', () => {
        const { internals } = agent({ stored: { config: { engineUrl: 'https://engine.test', tokenExpiresAt: iso(NOW + DAY) } } });
        assert.equal(internals.accountNotices().tokenDays, null);
    });

    await t.test('pairing again clears it', async () => {
        const { internals } = agent({
            stored: { ...PAIRED, config: { ...PAIRED.config, email: 'a@b.fr', tokenId: 'tok-0', tokenExpiresAt: iso(NOW + DAY) } },
            tokens: () => json([{ id: 'tok-1', expires_at: iso(NOW + 180 * DAY) }]),
        });
        assert.equal(internals.accountNotices().tokenDays, 1);
        await internals.adoptToken('https://engine.test', 'api-token');
        assert.equal(internals.accountNotices().tokenDays, null);
    });

    const OLD = { ...PAIRED, config: { ...PAIRED.config, email: 'a@b.fr', tokenId: 'tok-1' } };
    const listed = (calls) => calls.filter((c) => c.url.endsWith('/api/auth/tokens')).length;

    await t.test('a storage paired before reads the list once, and the pane is told when it lands', async () => {
        const { storage, calls, internals } = agent({
            stored: OLD, tokens: () => json([{ id: 'tok-0' }, { id: 'tok-1', expires_at: iso(NOW + 5 * DAY) }]),
        });
        let told = 0;
        internals.onStatusChange(() => { told++; });
        await internals.learnTokenExpiry();
        assert.equal(storage.read('config').tokenExpiresAt, iso(NOW + 5 * DAY));
        assert.equal(storage.read('config').token, 'api-token', 'the rest of the configuration is as it was');
        assert.equal(internals.accountNotices().tokenDays, 5);
        assert.equal(told, 1);
        await internals.learnTokenExpiry();
        assert.equal(listed(calls), 1, 'once, not at every redraw');
    });

    await t.test('an engine that could not be asked leaves the question open, for another opening', async () => {
        for (const options of [{ down: true }, { tokens: () => json({ error: 'later' }, { status: 503 }) },
            { tokens: () => json({ error: 'no' }, { status: 401 }) }]) {
            const { storage, calls, internals } = agent({ stored: OLD, ...options });
            await internals.learnTokenExpiry();
            await internals.learnTokenExpiry();
            assert.equal(storage.read('config').tokenExpiresAt, undefined);
            assert.equal(listed(calls), 1, 'and it is not asked again at every redraw of this pane');
        }
    });

    await t.test('an engine too old for the question has answered it', async () => {
        const { storage, internals } = agent({ stored: OLD, tokens: () => json({ error: 'not found' }, { status: 404 }) });
        await internals.learnTokenExpiry();
        assert.equal(storage.read('config').tokenExpiresAt, '');
    });

    await t.test('a sign-out made in another pane while the list was read is not undone', async () => {
        const run = agent({
            stored: OLD,
            tokens: () => {
                run.storage.setItem(PREFIX + 'config', JSON.stringify({ engineUrl: 'https://engine.test' }));
                return json([{ id: 'tok-1', expires_at: iso(NOW + DAY) }]);
            },
        });
        await run.internals.learnTokenExpiry();
        assert.deepEqual(run.storage.read('config'), { engineUrl: 'https://engine.test' });
    });

    await t.test('without a token id there is nothing to look up', async () => {
        const { calls, internals } = agent({ stored: PAIRED });
        await internals.learnTokenExpiry();
        assert.equal(listed(calls), 0);
    });
});

test('an account exempt from measurement sends nothing', async (t) => {
    const meSays = (exempt) => () => json({ email: 'a@b.fr', role: 'student', measurement_exempt: exempt() });

    await t.test('adoption keeps what `me` says, and a window is refused where a signed-out one is', async () => {
        const { storage, calls, internals } = agent({ me: meSays(() => true) });
        await internals.adoptToken('https://engine.test', 'api-token');
        assert.equal(storage.read('config').exempt, true);
        await internals.enqueue(WINDOW);
        assert.equal(storage.read('queue'), undefined, 'nothing is queued');
        assert.equal(pushes(calls).length, 0, 'and nothing is sent');
        assert.equal(internals.accountNotices().exempt, true);
        assert.equal(internals.syncView().exempt, true);
    });

    await t.test('absent, or anything but `true`, is not an exemption', async () => {
        for (const value of [undefined, false, null, 'true', 1]) {
            const { storage, calls, internals } = agent({ me: meSays(() => value) });
            await internals.adoptToken('https://engine.test', 'api-token');
            assert.equal(storage.read('config').exempt, false, JSON.stringify(value));
            await internals.enqueue(WINDOW);
            assert.equal(pushes(calls).length, 1);
        }
    });

    await t.test('it never reads "synced"', async () => {
        const { storage, internals } = agent({ stored: { ...PAIRED, config: { ...PAIRED.config, exempt: true } } });
        await internals.drain();
        assert.notEqual(storage.read('status').state, 'synced');
    });

    await t.test('every `me` the pane already reads refreshes it, both ways, and tells the pane', async () => {
        let exempt = true;
        const { storage, calls, internals } = agent({ stored: PAIRED, me: meSays(() => exempt) });
        let told = 0;
        internals.onStatusChange(() => { told++; });
        // The assignment list, which the pane asks for at every render.
        await internals.listAssignments();
        assert.equal(storage.read('config').exempt, true);
        assert.equal(storage.read('config').token, 'api-token');
        assert.equal(told, 1);
        await internals.enqueue(WINDOW);
        assert.equal(storage.read('queue'), undefined);
        // Said again: nothing is written, nobody is told.
        await internals.listAssignments();
        assert.equal(told, 1);
        // The exemption is lifted: the next read says so, and measuring starts again.
        exempt = false;
        await internals.docInfo('nothing-linked');
        await internals.listAssignments();
        assert.equal(storage.read('config').exempt, false);
        await internals.enqueue(WINDOW);
        assert.equal(pushes(calls).length, 1);
    });

    await t.test('no call is made to ask: a drain reads `me` not once', async () => {
        const { calls, internals } = agent({ stored: PAIRED });
        await internals.drain();
        internals.syncView();
        internals.accountNotices();
        assert.equal(calls.filter((c) => c.url.endsWith('/api/auth/me')).length, 0);
    });

    await t.test('an answer that lands after a sign-out in another pane does not bring the token back', async () => {
        const run = agent({
            stored: PAIRED,
            me: () => {
                run.storage.setItem(PREFIX + 'config', JSON.stringify({ engineUrl: 'https://engine.test' }));
                return json({ email: 'a@b.fr', role: 'teacher', measurement_exempt: true });
            },
        });
        await run.internals.listAssignments().catch(() => {});
        assert.deepEqual(run.storage.read('config'), { engineUrl: 'https://engine.test' });
    });

    await t.test('nor is it written onto the account that paired meanwhile', async () => {
        const OTHER = { engineUrl: 'https://engine.test', email: 'c@d.fr', token: 'other-token' };
        const run = agent({
            stored: PAIRED,
            me: () => {
                run.storage.setItem(PREFIX + 'config', JSON.stringify(OTHER));
                return json({ email: 'a@b.fr', role: 'teacher', measurement_exempt: true });
            },
        });
        await run.internals.listAssignments().catch(() => {});
        assert.deepEqual(run.storage.read('config'), OTHER);
    });

    await t.test('signing out forgets it with the account', async () => {
        const { storage, internals } = agent({ stored: { ...PAIRED, config: { ...PAIRED.config, exempt: true, tokenExpiresAt: '' } } });
        await internals.logout();
        assert.deepEqual(Object.keys(storage.read('config')).sort(), ['engineUrl', 'language']);
    });
});

test('the queue made visible', async (t) => {
    await t.test('how many windows wait, and since when the oldest of them does', () => {
        const queue = [QUEUED(4), { ...QUEUED(5), at: WINDOW.at + 5000 }, { ...QUEUED(6), at: WINDOW.at + 9000 }];
        const { internals } = agent({ stored: { ...PAIRED, queue, queueSent: 'w4' } });
        const view = internals.syncView();
        assert.equal(view.queued, 2);
        assert.equal(view.since, WINDOW.at + 5000, 'the head past the cursor, not a window already sent');
    });

    await t.test('nothing waiting gives no instant', () => {
        const view = agent({ stored: PAIRED }).internals.syncView();
        assert.equal(view.queued, 0);
        assert.equal(view.since, null);
    });

    await t.test('"send now" is the minute loop\'s drain: another pane holding the lease keeps it', async () => {
        const { calls, storage, internals } = agent({
            stored: { ...PAIRED, queue: [QUEUED()], drainLease: { owner: 'another-pane', until: NOW + 30000 } },
        });
        await internals.sendNow();
        assert.equal(pushes(calls).length, 0);
        assert.equal(storage.read('drainLease').owner, 'another-pane');
    });

    await t.test('and a token the engine refuses is still a refusal', async () => {
        const { storage, internals } = agent({ stored: { ...PAIRED, queue: [QUEUED()] }, metrics: () => json({ error: 'no' }, { status: 401 }) });
        await internals.sendNow();
        assert.equal(storage.read('status').state, 'auth_error');
        assert.equal(internals.syncView().queued, 1);
    });

    await t.test('otherwise what waits leaves at once', async () => {
        const { calls, internals } = agent({ stored: { ...PAIRED, queue: [QUEUED()], status: { state: 'offline' } } });
        await internals.sendNow();
        assert.equal(pushes(calls).length, 1);
        assert.equal(internals.syncView().queued, 0);
    });
});

test('Retry-After is honoured, and never trusted', async (t) => {
    await t.test('seconds or an HTTP date, clamped to [1 s, 15 min]; anything else is null', () => {
        const { internals } = agent();
        const at = Date.parse('2026-12-10T12:00:00Z');
        const ms = (value) => internals.retryAfterMs(value, at);
        assert.equal(internals.RETRY_AFTER_MAX_MS, 15 * MINUTE);
        assert.equal(ms('120'), 120_000);
        assert.equal(ms('Thu, 10 Dec 2026 12:05:00 GMT'), 5 * MINUTE);
        assert.equal(ms('0'), 1000);
        assert.equal(ms('86400'), 15 * MINUTE);
        assert.equal(ms('Thu, 10 Dec 2026 11:00:00 GMT'), 1000, 'a date already past');
        for (const unreadable of [null, undefined, '', '-5', '1.5', '1e3', 'soon', 120, '2026-12-10T12:05:00Z', 'application/json', {}]) {
            assert.equal(ms(unreadable), null, JSON.stringify(unreadable));
        }
    });

    const limited = (status, headers) => () => json({ error: 'not now' }, { status, headers });

    // The engine does not expose the header to this origin today: this is what the pane sees.
    await t.test('a header this origin may not read is no header: the fixed delay, as before', async () => {
        const { calls, storage, internals } = agent({ stored: { ...PAIRED, queue: [QUEUED()] }, metrics: limited(429, {}) });
        await internals.drain();
        assert.equal(storage.read('status').state, 'offline');
        assert.equal(storage.read('status').retryAt, undefined);
        assert.equal(internals.syncView().retryAt, null);
        await internals.drain();
        assert.equal(pushes(calls).length, 2, 'tried again at the next turn of the loop');
    });

    for (const status of [429, 503]) {
        await t.test(`a ${status} whose delay can be read: the queue waits until then, in every pane`, async () => {
            let answer = limited(status, { 'Retry-After': '120' });
            const first = agent({ stored: { ...PAIRED, queue: [QUEUED()] }, metrics: (body) => answer(body) });
            await first.internals.drain();
            const stored = first.storage.read('status');
            assert.deepEqual(stored, { state: 'offline', reached: true, retryAt: NOW + 120_000 });
            assert.equal(first.internals.syncView().retryAt, NOW + 120_000);

            // The loop, and a window just sealed: neither insists.
            answer = () => json(null);
            await first.internals.drain();
            await first.internals.enqueue({ ...WINDOW, seq: 5 });
            assert.equal(pushes(first.calls).length, 1);
            assert.equal(first.storage.read('queue').length, 2);
            assert.equal(first.storage.read('queue')[1].offline, undefined, 'an engine that answered is not an outage');

            // Another document's pane, over the same storage, finds the delay there.
            const other = agent({ stored: Object.fromEntries([...first.storage.map].map(([k, v]) => [k.slice(PREFIX.length), JSON.parse(v)])) });
            await other.internals.drain();
            assert.equal(pushes(other.calls).length, 0);

            // The delay is over: the next turn sends, and a send that succeeds clears it.
            first.time.advance(121);
            await first.internals.drain();
            assert.equal(first.storage.read('status').state, 'synced');
            assert.equal(first.storage.read('status').retryAt, undefined);
            assert.equal(first.internals.syncView().queued, 0);
        });
    }

    await t.test('told to wait again, the new instant replaces the old one', async () => {
        const { storage, time, internals } = agent({ stored: { ...PAIRED, queue: [QUEUED()] }, metrics: limited(429, { 'Retry-After': '60' }) });
        await internals.drain();
        time.advance(61);
        await internals.drain();
        assert.equal(storage.read('status').retryAt, NOW + 61_000 + 60_000);
    });

    await t.test('"send now" does not wait, and neither does a sign-out', async () => {
        const waiting = { ...PAIRED, queue: [QUEUED()], status: { state: 'offline', reached: true, retryAt: NOW + 10 * MINUTE } };
        const asked = agent({ stored: waiting });
        await asked.internals.drain();
        assert.equal(pushes(asked.calls).length, 0);
        await asked.internals.sendNow();
        assert.equal(pushes(asked.calls).length, 1);
        const leaving = agent({ stored: waiting });
        await leaving.internals.logout();
        assert.equal(pushes(leaving.calls).length, 1);
    });

    await t.test('another answer with the header changes nothing; a day asked for is fifteen minutes', async () => {
        const plain = agent({ stored: { ...PAIRED, queue: [QUEUED()] }, metrics: limited(500, { 'Retry-After': '120' }) });
        await plain.internals.drain();
        assert.equal(plain.storage.read('status').retryAt, undefined);
        const long = agent({ stored: { ...PAIRED, queue: [QUEUED()] }, metrics: limited(429, { 'Retry-After': '86400' }) });
        await long.internals.drain();
        assert.equal(long.storage.read('status').retryAt, NOW + 15 * MINUTE);
    });

    await t.test('an instant no clamp could have written is not waited for', async () => {
        // A clock set back — or another page of this origin, which shares the storage.
        for (const retryAt of [NOW + 16 * MINUTE, Number.MAX_SAFE_INTEGER, 'later', null]) {
            const { calls, internals } = agent({ stored: { ...PAIRED, queue: [QUEUED()], status: { state: 'offline', reached: true, retryAt } } });
            await internals.drain();
            assert.equal(pushes(calls).length, 1, String(retryAt));
        }
    });

    await t.test('a new pairing clears it', async () => {
        const { storage, internals } = agent({
            stored: { ...PAIRED, config: { ...PAIRED.config, email: 'a@b.fr' }, status: { state: 'offline', reached: true, retryAt: NOW + 10 * MINUTE } },
        });
        await internals.adoptToken('https://engine.test', 'api-token');
        assert.equal(storage.read('status').retryAt, undefined);
    });

    await t.test('a pairing poll told how long to wait waits that long, once, instead of its interval', async () => {
        const { internals } = agent({ devicePoll: () => json({ error: 'too many requests' }, { status: 429, headers: { 'Retry-After': '42' } }) });
        const pairing = await internals.startPairing('https://engine.test');
        const interval = pairing.interval;
        assert.equal(await internals.pollPairing(pairing), null);
        assert.equal(pairing.retryIn, 42_000);
        assert.equal(pairing.interval, interval, 'the interval itself is left alone');
    });
});

// The student signs in on the page this link opens, from a button of the pane: it stays on the
// engine they chose (rules.js, shared with the extension).
test('the pairing link is kept only on the engine\'s own origin', async (t) => {
    await t.test('same origin kept, anything else falls back to the device page', () => {
        const { internals } = agent();
        const uri = (value) => internals.verificationUri(value, 'https://engine.test');
        assert.equal(uri('https://engine.test/device?code=CDFH-JKMN'), 'https://engine.test/device?code=CDFH-JKMN');
        for (const value of ['https://elsewhere.example/device', 'http://engine.test/device', 'https://engine.test:8443/device',
            'javascript:alert(1)', 'device', undefined, null, 7]) {
            assert.equal(uri(value), 'https://engine.test/device', String(value));
        }
    });

    await t.test('and that is what a pairing hands the pane', async () => {
        const { internals } = agent({ device: () => json({ device_code: 'd', user_code: 'CDFH-JKMN',
            verification_uri: 'https://elsewhere.example/device', verification_uri_complete: 'https://elsewhere.example/device?code=x', expires_in: 600 }) });
        const pairing = await internals.startPairing('https://engine.test');
        assert.equal(pairing.verificationUri, 'https://engine.test/device');
        assert.equal(pairing.verificationUriComplete, 'https://engine.test/device');
    });
});

// What a portal answers in the engine's place: a 2xx that is no pairing. It used to throw a
// TypeError whose text reached the student.
test('a 2xx that is not a pairing is a call that reached nobody', async () => {
    for (const answer of [() => json(null), () => json({}), () => json({ device_code: 7, user_code: 'x' })]) {
        const { internals } = agent({ device: answer });
        await assert.rejects(() => internals.startPairing('https://engine.test'), (err) => err.status === 0 && err.message === 'error.networkError');
    }
    for (const answer of [() => json(null), () => json({}), () => json({ token: 7 })]) {
        const { internals } = agent({ devicePoll: answer });
        const pairing = await internals.startPairing('https://engine.test');
        await assert.rejects(() => internals.pollPairing(pairing), (err) => err.status === 0 && err.message === 'error.networkError');
    }
});

// localStorage refuses a write when the origin's quota is reached. Sealing a window, ending a
// session and signing out all write: none of them may break on it.
test('a storage that refuses a write breaks nothing', async (t) => {
    const full = (world) => { world.storage.setItem = () => { throw new Error('QuotaExceededError'); }; };

    await t.test('save says so instead of throwing', () => {
        const world = agent({ stored: PAIRED });
        assert.equal(world.internals.save('x', 1), true);
        full(world);
        assert.equal(world.internals.save('x', 2), false);
        assert.equal(world.internals.load('x', null), 1);
    });

    await t.test('a window sealed then is not an exception in the sensor', async () => {
        const world = agent({ stored: PAIRED });
        full(world);
        await assert.doesNotReject(async () => world.internals.enqueue({ ...WINDOW }));
    });

    await t.test('and signing out still ends', async () => {
        const world = agent({ stored: { ...PAIRED, queue: [{ ...WINDOW, id: 'w1' }] } });
        full(world);
        await assert.doesNotReject(async () => world.internals.logout());
    });
});

// The oldest webviews Office still runs in have neither `crypto.randomUUID` nor
// `AbortSignal.timeout`.
test('an old webview still mints ids and still bounds its calls', async (t) => {
    await t.test('an id of the same shape, from getRandomValues', () => {
        const { internals } = agent({ webview: { crypto: { getRandomValues: (bytes) => globalThis.crypto.getRandomValues(bytes) } } });
        const drawn = new Set();
        for (let i = 0; i < 50; i++) {
            const id = internals.uuid();
            assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
            drawn.add(id);
        }
        assert.equal(drawn.size, 50);
    });

    await t.test('a limit made of an AbortController where AbortSignal.timeout is missing', () => {
        const timers = [];
        const { internals } = agent({ webview: { AbortSignal: {}, AbortController, setTimeout: (fn, ms) => timers.push({ fn, ms }) } });
        const signal = internals.timeoutSignal(30000);
        assert.equal(signal.aborted, false);
        assert.equal(timers[timers.length - 1].ms, 30000);
        timers[timers.length - 1].fn();
        assert.equal(signal.aborted, true);
    });

    await t.test('with neither, the call goes unbounded as it always did', () => {
        const { internals } = agent({ webview: { AbortSignal: {}, AbortController: undefined } });
        assert.equal(internals.timeoutSignal(30000), undefined);
    });
});

// The lease covers a call: it must outlast the call's own time limit, or a second pane sends
// the window the first is still waiting on.
test('the drain lease outlasts the longest call it covers', async (t) => {
    await t.test('longer than the request limit', () => {
        const { internals } = agent();
        assert.ok(internals.LEASE_MS > 30 * 1000);
    });

    await t.test('held by another pane, it is not taken; lapsed, it is', () => {
        const { internals, storage } = agent({ stored: { drainLease: { owner: 'another-pane', until: NOW + 20000 } } });
        assert.equal(internals.takeLease(), false);
        assert.equal(storage.read('drainLease').owner, 'another-pane');
        storage.setItem(PREFIX + 'drainLease', JSON.stringify({ owner: 'another-pane', until: NOW - 1 }));
        assert.equal(internals.takeLease(), true);
        assert.notEqual(storage.read('drainLease').owner, 'another-pane');
    });

    await t.test('a pane whose write was overwritten in the same instant does not go on', () => {
        const { internals, storage } = agent();
        const set = storage.setItem;
        storage.setItem = (key, value) => set(key, key === PREFIX + 'drainLease' ? JSON.stringify({ owner: 'another-pane', until: NOW + 20000 }) : value);
        assert.equal(internals.takeLease(), false);
    });
});

// --- the statement of the assignment a document answers ---
//
// The cases are those of the extension's worker (browser/tests/background.test.mjs): the pane
// reads the same two routes with the same rules (rules.js, linked).
test('the statement of the assignment a document answers', async (t) => {
    const ASSIGNMENT = 'https://engine.test/api/assignments/assign-1';
    const answers = (table) => (url) => (Object.hasOwn(table, url) ? table[url] : null);

    await t.test('the description comes back as text, with the handouts by name and size', async () => {
        const { internals, calls } = agent({ stored: PAIRED, routes: answers({
            [ASSIGNMENT]: json({ id: 'assign-1', title: 'Dissertation', deadline: '2026-12-18T17:00:00Z',
                description: '<p>Rédigez <em>deux</em> parties.</p><script>alert(1)</script>' }),
            [ASSIGNMENT + '/attachments']: json([{ id: 'att-1', name: 'sujet.pdf', content_type: 'application/pdf', size: 2048 }]),
        }) });
        const statement = await internals.readStatement('assign-1');
        assert.deepEqual(JSON.parse(JSON.stringify(statement)), {
            title: 'Dissertation', deadline: '2026-12-18T17:00:00.000Z', examMinutes: null, examAgents: null, waiting: false,
            text: 'Rédigez deux parties.', attachments: [{ id: 'att-1', name: 'sujet.pdf', size: 2048 }],
        });
        for (const call of calls) {
            assert.equal(call.method, 'GET');
            assert.equal(call.headers.Authorization, 'Bearer api-token');
            assert.equal(call.redirect, 'error');
        }
    });

    await t.test('an exam the teacher has not started: said, and the handouts are not asked for', async () => {
        const { internals, calls } = agent({ stored: PAIRED, routes: answers({
            [ASSIGNMENT]: json({ id: 'assign-1', title: 'Partiel', description: '', exam_minutes: 90, exam_waiting: true }),
        }) });
        const statement = await internals.readStatement('assign-1');
        assert.equal(statement.waiting, true);
        assert.equal(statement.text, '');
        assert.deepEqual(calls.map((call) => call.url), [ASSIGNMENT]);
    });

    await t.test('a 404 is an answer — not started, or gone — and is not counted as a refusal', async () => {
        const { internals, storage } = agent({ stored: PAIRED, routes: answers({
            [ASSIGNMENT]: json({ error: 'not found', code: 'not_found' }, { status: 404 }),
        }) });
        await assert.rejects(internals.readStatement('assign-1'), (err) => err.status === 404);
        assert.equal((storage.read('telemetry') || {})['error.rejected'], undefined);
    });

    await t.test('handouts refused or missing leave a statement without them', async () => {
        for (const status of [403, 404]) {
            const { internals } = agent({ stored: PAIRED, routes: answers({
                [ASSIGNMENT]: json({ id: 'assign-1', title: 'Dissertation', description: '' }),
                [ASSIGNMENT + '/attachments']: json({ error: 'no', code: 'exam_not_started' }, { status }),
            }) });
            const statement = await internals.readStatement('assign-1');
            assert.deepEqual([...statement.attachments], []);
            assert.equal(statement.text, '');
        }
    });

    await t.test('an identifier that is not one never reaches a path', async () => {
        const { internals, calls } = agent({ stored: PAIRED });
        for (const id of ['../auth/tokens', 'a/b', '', null, 'x'.repeat(65)]) {
            await assert.rejects(internals.readStatement(id), (err) => err.status === 404);
        }
        assert.equal(calls.length, 0);
    });
});
