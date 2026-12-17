// Sending to the engine from the VS Code extension (src/engine.js).
//
// This file is the agent's biggest: the offline queue, the `offline` flag, the key order of a
// measurement body and what is done with a refusal are reimplemented here, and `docs/moteur.md`
// describes them as binding on all five agents — a test that runs one serialiser can say
// nothing about the four others.
//
// The cases are deliberately those of `libreoffice/tests/test_engine.py` and
// `word/tests/agent.test.mjs`: a divergence between the implementations shows up there first.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Engine, HttpError, engineUrlAllowed, retryAfterMs, pollDelay, TOKEN_EXPIRY_WARN_DAYS, RETRY_AFTER_MAX_MS, TELEMETRY_EVENTS, TELEMETRY_FLUSH_MS, TELEMETRY_MAX_COUNT, TELEMETRY_MAX_FAULTS, TELEMETRY_MAX_FRAMES, faultOf, networkWord, assignmentOpen, assignmentLabel, byDeadline, REPORT_FRAGMENT, REPORT_KEYS } = require('../src/engine.js');
const { ALLOWED, REFUSED } = await import('./helpers/engine-url.mjs');

const { setLanguage } = require('../src/i18n.js');

setLanguage('fr');

function json(body, { status = 200 } = {}) {
    return {
        ok: status >= 200 && status < 300,
        status,
        statusText: 'status ' + status,
        headers: { get: () => 'application/json' },
        json: () => Promise.resolve(body),
    };
}

// What a read from storage returns is not the object that was written there: it is an object
// the host rebuilds, and **nothing promises it keeps the key order**. A queue read back
// alphabetically returns `{seq, at, mono}` as `{at, mono, seq}`, which is enough to take every
// submission out of the shape the engine expects — silently, and on honest work. So the double
// does it too: code that relies on the order of what it stored fails here rather than at the
// student's.
function reordered(value) {
    if (Array.isArray(value)) return value.map(reordered);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, reordered(value[key])]));
}

// The extension's global storage and its SecretStorage, reduced to what the client uses.
function fakeStore(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        map,
        get: (key, fallback) => (map.has(key) ? reordered(map.get(key)) : fallback),
        // A Memento forgets a key that is set to nothing.
        set: (key, value) => {
            if (value === undefined) map.delete(key);
            else map.set(key, value);
            return Promise.resolve();
        },
    };
}

/**
 * A fake engine: `routes` answers a call, `metrics` answers a measurement submission and may
 * change its mind from one attempt to the next. `down` cuts the network, like a captive portal
 * or a stopped engine — the agent must never rely on anything but its own attempt.
 */
function engine({ stored = {}, shared, queue, token = 'api-token', metrics = () => json(null), rename, down = false, version = '1.4.2', telemetry = () => answer(202), now, runtime, telemetryEnabled, me } = {}) {
    const calls = [];
    // One store, unless the test is about what several windows share: `shared` is then the
    // editor's global state, and `stored` this workspace's own.
    const store = shared || fakeStore(stored);
    const local = shared ? fakeStore(stored) : undefined;
    const secrets = new Map(token ? [['token', token]] : []);
    const instance = new Engine({
        store,
        local,
        // The host's queue store (a FileQueue below); the workspace's Memento when none is given.
        queue,
        secrets: {
            get: (key) => Promise.resolve(secrets.get(key)),
            set: (key, value) => Promise.resolve(secrets.set(key, value)),
            delete: (key) => Promise.resolve(secrets.delete(key)),
        },
        userAgent: 'Certimens-VSCode/0.0.0 (test)',
        version,
        hostLanguage: 'fr',
        schedule: () => 0,
        cancel: () => {},
        now,
        runtime,
        telemetryEnabled,
        fetch: (url, init) => {
            const body = init.body ? JSON.parse(init.body) : null;
            calls.push({ url, method: init.method, body, raw: init.body, headers: init.headers });
            if (down) return Promise.reject(new Error('fetch failed'));
            if (url.endsWith('/faro/agents') || url.endsWith('/faro/agents/anonymous')) return telemetry(body);
            if (url.endsWith('/api/auth/device')) {
                return Promise.resolve(json({
                    device_code: 'device-1', user_code: 'CDFH-JKMN',
                    verification_uri: 'https://engine.test/device',
                    expires_in: 600, interval: 5,
                }));
            }
            if (url.endsWith('/api/auth/logout')) return answer(204);
            if (url.endsWith('/api/auth/me')) return Promise.resolve(me ? me() : json({ email: 'a@b.fr', display_name: 'A B', language: 'fr' }));
            if (url.endsWith('/api/auth/tokens')) return Promise.resolve(json([{ id: 'tok-1' }]));
            if (url.endsWith('/metrics')) return Promise.resolve(metrics(body));
            if (rename && init.method === 'PUT') return Promise.resolve(rename(body));
            return Promise.resolve(json({ id: 'engine-1' }));
        },
    });
    return { instance, calls, store, local: local || store, secrets };
}

// A bodiless answer, the way the engine says 204 (and its Faro receiver 202).
function answer(status) {
    return Promise.resolve({
        ok: status >= 200 && status < 300, status, statusText: 'status ' + status,
        headers: { get: () => '' }, json: () => Promise.reject(new Error('no body')),
    });
}

const SESSION = 'p3Vq0hJmR2aXw9LkT1yZ5g';

// A queue entry as the sensor hands it over (src/sensor.js, `flush`): the file it measured, the
// session, and the window in the shape it leaves in.
function sealed(seq = 0, { session = SESSION, offline, documentId = 'vscode:abcd:src/main.go', ...window } = {}) {
    return {
        documentId,
        documentName: 'src/main.go',
        session,
        window: {
            seq,
            at: Date.parse('2026-10-09T08:00:00.000Z') + seq * 10_000,
            mono: seq * 10_000,
            ms: 2000,
            why: 'idle',
            active: 1800,
            runs: [['gap', 5200], ['type', 5, 1800], ['paste', 40]],
            counts: { corrections: 1, reformulations: 0, revisions: 0, jumps: 2, exits: 0, back_keys: 0, back_chars: 0 },
            flight: { med: 120, mad: 20, bins: [0, 0, 0, 0, 1, 2, 1] },
            text: seq === 0 ? { len: 345 } : { len: 345, since: seq - 1, at: 300, cut: 0, add: 45, kept: 0 },
            sum: { keys: 5 * (seq + 1), chars: 40 * (seq + 1), pastes: seq + 1 },
            ...window,
        },
        ...(offline ? { offline: true } : {}),
    };
}

const window_ = () => sealed(0);

// What a pairing hands over (Engine.pollPairing); without the two ids, an older engine's.
const grant = (token, ids = {}) => ({ token, tokenId: '', userId: '', ...ids });

const metricsOf = (calls) => calls.filter((c) => c.url.endsWith('/metrics'));

// The engine stores what measured a window and flags a push that names nothing, so this header
// is not an extra: omitting it would raise a signal on every honest window of every student
// using this extension, and a signal that fires on everything tells a reader nothing.
test('every call names this agent and its build', async (t) => {
    await t.test('on the push, in the shape the engine parses', async () => {
        const { instance, calls } = engine();

        await instance.enqueue(window_());

        const pushed = metricsOf(calls);
        assert.ok(pushed.length, 'no measurement sent');
        for (const call of pushed) {
            assert.equal(call.headers['X-Certimens-Agent'], 'vscode/1.4.2');
        }
        // Said beside the User-Agent, not instead of it: that one is what the engine reads to
        // recognise a client family, and the two are checked against each other.
        assert.match(pushed[0].headers['User-Agent'], /^Certimens-VSCode\//);
    });

    await t.test('and on every other call, from one place', async () => {
        const { instance, calls } = engine();

        await instance.enqueue(window_());

        assert.ok(calls.every((c) => c.headers['X-Certimens-Agent']));
    });

    // An extension never packaged has no build to claim. The kind alone is accepted by the
    // engine: refusing the whole declaration over the part it does not know would throw away
    // the part that is true.
    await t.test('a build that names itself nothing sends the kind alone', async () => {
        const { instance, calls } = engine({ version: '' });

        await instance.enqueue(window_());

        assert.equal(metricsOf(calls)[0].headers['X-Certimens-Agent'], 'vscode');
    });
});

test('the offline queue', async (t) => {
    await t.test('a window waits for the engine to come back rather than being lost', async () => {
        const { instance, store, calls } = engine({ down: true });

        await instance.enqueue(window_());

        assert.equal(store.get('queue', []).length, 1);
        assert.equal(store.get('status', {}).state, 'offline');
        // A single attempt: creating the document already fails, and nothing insists.
        assert.equal(calls.length, 1);
    });

    await t.test('and goes again as soon as the engine answers', async () => {
        const { instance, store } = engine({ stored: { queue: [window_()], status: { state: 'offline' } } });

        await instance.drain();

        assert.deepEqual(store.get('queue', []), []);
        assert.equal(store.get('status', {}).state, 'synced');
    });

    await t.test('a rejected measurement does not block the queue behind it', async () => {
        // A 400 is final: sending it again forever would stop everything behind it.
        const { instance, store } = engine({
            stored: { queue: [window_()] },
            metrics: () => json({ code: 'invalid_body', error: 'invalid body' }, { status: 400 }),
        });

        await instance.drain();

        assert.deepEqual(store.get('queue', []), []);
    });

    await t.test('an interrupted catch-up does not resend what has gone', async () => {
        // Draining the queue no longer writes the queue at every window but a cursor, and what
        // must hold is the property the old write served: a window that has gone never goes
        // again, even if the catch-up is cut in two.
        let sent = 0;
        const { instance, store, calls } = engine({
            stored: { queue: [window_(), window_(), window_()] },
            metrics: () => (++sent === 3 ? Promise.reject(new Error('fetch failed')) : json(null)),
        });

        await instance.drain();
        assert.equal(store.get('queueSent', 0), 2, 'two windows went through');
        assert.equal(store.get('status', {}).state, 'offline');
        assert.equal(instance.state().queue.length, 1, 'a single one is left to send');

        await instance.drain();
        assert.equal(calls.filter((c) => c.url.endsWith('/metrics')).length, 4,
            'the catch-up resends only the third');
        assert.equal(store.get('queue', []).length, 0);
        assert.equal(store.get('queueSent', 0), 0, 'an emptied queue starts over');
    });

    await t.test('a refused token says so, and is not taken for a network failure', async () => {
        const { instance, store } = engine({
            stored: { queue: [window_()] },
            metrics: () => json({ error: 'invalid token' }, { status: 401 }),
        });

        await instance.drain();

        assert.equal(store.get('status', {}).state, 'auth_error');
        assert.equal(store.get('queue', []).length, 1, 'the window stays: the token may come back');
    });

    await t.test('a 401 the engine did not write says nothing of the token', async () => {
        const proxy = { ok: false, status: 401, statusText: 'Unauthorized', headers: { get: () => 'text/html' }, body: null };
        const { instance, store } = engine({ stored: { queue: [window_()] }, metrics: () => proxy });
        await instance.drain();
        assert.deepEqual([store.get('status', {}).state, store.get('status', {}).reached], ['offline', true]);
        assert.equal(store.get('queue', []).length, 1);
    });

    await t.test('no token left on this machine asks for a sign-in', async () => {
        const { instance, store, secrets } = engine({ stored: { queue: [window_()] } });
        secrets.delete('token');
        await instance.drain();
        assert.notEqual(store.get('status', {}).state, 'offline');
    });
});

test('`offline` describes the window, not the queue', async (t) => {
    await t.test('it is set when queueing, from our own last attempt', async () => {
        // Never navigator.onLine: a captive portal answers the link layer and never the engine,
        // and the extension host does not have that API anyway.
        const { instance, store } = engine({ stored: { status: { state: 'offline' } }, down: true });

        await instance.enqueue(window_());

        assert.equal(store.get('queue', [])[0].offline, true);
    });

    await t.test('a window written while the engine was answering goes out saying nothing', async () => {
        // Even if it then waits for hours: it is not the queue it describes.
        const { instance, store } = engine({ stored: { status: { state: 'synced' } }, down: true });

        await instance.enqueue(window_());

        assert.equal(store.get('queue', [])[0].offline, undefined);
    });
});

test('the passed deadline', async (t) => {
    await t.test('a refused rename is held as synced', async () => {
        // The copy is frozen: that rename will not go through. Retrying it every minute would
        // turn the sending state red for something nobody has a hand on.
        const { instance, store, calls } = engine({
            stored: {
                engineIds: { doc1: 'engine-1' },
                names: { doc1: 'src/rendu.go' },
                syncedNames: { doc1: 'src/main.go' },
            },
        });
        instance.fetch = () => Promise.resolve(json(
            { code: 'deadline_passed', error: "this assignment's deadline has passed" }, { status: 403 }));

        await instance.drain();

        assert.equal(store.get('status', {}).state, 'synced');
        assert.equal(store.get('syncedNames', {}).doc1, 'src/rendu.go');
        calls.length = 0;
        await instance.drain();
        assert.deepEqual(calls, [], 'nothing is retried');
    });

    // An exam that holds a copy — its author locked out, the sitting paused or not started —
    // refuses the rename the same way: once, and not again at every drain.
    for (const code of ['exam_locked', 'exam_paused', 'exam_not_started']) {
        await t.test(`${code}: a refused rename is not asked again, nor counted`, async () => {
            const { instance, store } = engine({
                stored: { engineIds: { doc1: 'engine-1' }, names: { doc1: 'src/rendu.go' }, syncedNames: { doc1: 'src/main.go' } },
            });
            let asked = 0;
            instance.fetch = () => {
                asked += 1;
                return Promise.resolve(json({ code, error: 'refused in English' }, { status: 403 }));
            };
            await instance.drain();
            assert.equal(asked, 1);
            assert.equal(store.get('status', {}).state, 'synced');
            assert.equal(store.get('telemetry'), undefined);
            await instance.drain();
            await instance.drain();
            assert.equal(asked, 1, 'nothing is retried');
        });
    }

    await t.test('and it is told to the student in their language', async () => {
        // The engine only answers in English; the agent rewrites the refusals the student reads.
        const { instance } = engine({});
        instance.fetch = () => Promise.resolve(json(
            { code: 'deadline_passed', error: "this assignment's deadline has passed" }, { status: 403 }));

        await assert.rejects(() => instance.submitDocument('engine-1', 'a1'),
            (err) => err.code === 'deadline_passed' && !/deadline has passed/.test(err.message));
    });
});

test('pairing', async (t) => {
    await t.test('asks for no password and keeps the token returned', async () => {
        const { instance, calls, secrets, store } = engine({ token: null });

        const pairing = await instance.startPairing('https://engine.test');
        assert.equal(pairing.userCode, 'CDFH-JKMN');
        await instance.adoptToken(pairing.engineUrl, grant('api-token'));

        assert.equal(secrets.get('token'), 'api-token');
        assert.equal(store.get('config', {}).tokenId, 'tok-1');
        assert.ok(!calls.some((call) => call.body && 'password' in call.body));
    });

    await t.test('polled too often, it waits longer instead of giving up', async () => {
        // A 429 comes from the rate limiter, not from the exchange: a whole institution behind
        // the same exit hits it. Reading it as a failure would drop a code its owner is about
        // to confirm.
        const { instance } = engine({ token: null });
        const pairing = await instance.startPairing('https://engine.test');
        const interval = pairing.interval;
        instance.fetch = () => Promise.resolve(json({ error: 'too many requests' }, { status: 429 }));

        assert.equal(await instance.pollPairing(pairing), null);
        assert.ok(pairing.interval > interval, 'five seconds more, as RFC 8628 requires');
    });

    // Pairing again without signing out first: the token replaced is still alive at the
    // engine, and its id is about to be overwritten — after which nobody can revoke it.
    await t.test('pairing again revokes the token it replaces, as that token and where it lives', async () => {
        const held = { config: { engineUrl: 'https://old.example.fr', email: 'a@b.fr', tokenId: 'tok-0' } };
        const revocations = (calls) => calls.filter((c) => c.url.endsWith('/api/auth/logout'));

        const { instance, calls, secrets, store } = engine({ token: 'old-token', stored: held });
        await instance.adoptToken('https://engine.test', grant('new-token'));
        assert.deepEqual(revocations(calls).map((c) => [c.url, c.headers['Authorization']]),
            [['https://old.example.fr/api/auth/logout', 'Bearer old-token']]);
        assert.equal(secrets.get('token'), 'new-token');
        assert.equal(store.get('config', {}).tokenId, 'tok-1');

        // Best effort: an engine that fails, or does not answer, takes nothing from the pairing.
        for (const failure of [() => answer(503), () => Promise.reject(new Error('fetch failed'))]) {
            const again = engine({ token: 'old-token', stored: held });
            const fetch = again.instance.fetch;
            again.instance.fetch = (url, init) => (url.endsWith('/api/auth/logout')
                ? fetch(url, init).then(failure) : fetch(url, init));
            const { me, replacedRevoked } = await again.instance.adoptToken('https://engine.test', grant('new-token'));
            assert.equal(replacedRevoked, false, 'and the student is told the old token may live on');
            assert.equal(me.email, 'a@b.fr');
            assert.equal(revocations(again.calls).length, 1);
            assert.equal(again.secrets.get('token'), 'new-token');
            assert.equal(again.store.get('config', {}).tokenId, 'tok-1');
            assert.equal(again.instance.status().state, 'idle');
        }

        const first = engine({ token: null });
        await first.instance.adoptToken('https://engine.test', grant('new-token'));
        assert.deepEqual(revocations(first.calls), [], 'a first pairing replaces nothing');

        // The token already held, adopted again, is not one to revoke: it is the one kept.
        const same = engine({ token: 'old-token', stored: held });
        await same.instance.adoptToken('https://engine.test', grant('old-token'));
        assert.deepEqual(revocations(same.calls), []);
    });
});

// --- WHERE THE TOKEN MAY TRAVEL ---

test('the addresses an engine may be reached at', async (t) => {
    // The same table as the other agents (tests/helpers/engine-url.mjs): `make check`
    // compares the four patterns character for character, and this says whether the pattern is
    // the right one.
    await t.test('https anywhere, http only where the request cannot leave the building', () => {
        for (const url of ALLOWED) assert.equal(engineUrlAllowed(url), true, url);
        for (const url of REFUSED) assert.equal(engineUrlAllowed(url), false, url);
    });

    await t.test('and the client refuses to call one of the others', async () => {
        const { instance, calls } = engine({ token: null });

        await assert.rejects(() => instance.startPairing('http://engine.example.fr'),
            (err) => err.code === 'engine_url_refused');
        assert.deepEqual(calls, [], 'nothing left the machine');
    });

    await t.test('including one already in the configuration', async () => {
        // An address accepted before this rule existed: the queue stops rather than keep
        // pushing in the clear, and the panel says why.
        const { instance, calls, store } = engine({
            stored: { config: { engineUrl: 'http://engine.example.fr' }, queue: [window_()] },
        });

        await instance.drain();

        assert.deepEqual(calls, []);
        assert.equal(store.get('status').state, 'offline');
        assert.equal(instance.state().queue.length, 1, 'the window is still waiting');
    });
});

// --- THE MEASUREMENT BODY ---
//
// There is one body, and it has no version: the envelope names the session, and each window is
// what the sensor sealed. What is held here is what the engine reads the serialiser by — the
// key order at every level, what is left out, how a queue is caught up — and that no refusal
// makes this agent send anything else.

// The keys of a JSON text in the order they are written, level by level.
function keyOrder(value, path = '', found = {}) {
    if (Array.isArray(value)) {
        for (const entry of value) keyOrder(entry, `${path}[]`, found);
    } else if (value && typeof value === 'object') {
        (found[path || '.'] ||= new Set()).add(Object.keys(value).join(','));
        for (const [key, entry] of Object.entries(value)) keyOrder(entry, `${path}.${key}`, found);
    }
    return Object.fromEntries(Object.entries(found).map(([key, orders]) => [key, [...orders]]));
}

test('the body of a measurement', async (t) => {
    await t.test('has the key order of the contract at every level, out of a queue read back in disorder', async () => {
        const { instance, calls } = engine({ stored: { queue: [sealed(3)] } });

        await instance.drain();

        const [call] = metricsOf(calls);
        assert.deepEqual(keyOrder(call.body), {
            '.': ['session,sent,windows'],
            '.windows[]': ['seq,at,mono,ms,why,active,runs,counts,flight,text,sum'],
            '.windows[].counts': ['corrections,reformulations,revisions,jumps,exits,back_keys,back_chars'],
            '.windows[].flight': ['med,mad,bins'],
            '.windows[].text': ['len,since,at,cut,add,kept'],
            '.windows[].sum': ['keys,chars,pastes'],
        });
        assert.equal(call.body.session, SESSION);
        assert.deepEqual(call.body.windows[0], sealed(3).window, 'the window leaves as it was sealed');
        assert.ok(!call.raw.includes('\n') && !call.raw.includes(': '), 'never indented');
    });

    // The one count a sensor may or may not take: sent for a window whose removed text was
    // read, absent otherwise — and never turned into a zero on the way.
    await t.test('`rewrites` leaves when the sensor took it, last, and stays absent otherwise', async () => {
        const counts = { rewrites: 26, corrections: 1, reformulations: 0, revisions: 0, jumps: 2, exits: 0, back_keys: 0, back_chars: 0 };
        const { instance, calls } = engine({ stored: { queue: [sealed(0), sealed(1, { counts }), sealed(2, { counts: { ...counts, rewrites: 0 } })] } });

        await instance.drain();

        const sent = metricsOf(calls).flatMap((call) => call.body.windows).map((window) => window.counts);
        assert.equal('rewrites' in sent[0], false);
        assert.deepEqual(Object.keys(sent[1]),
            ['corrections', 'reformulations', 'revisions', 'jumps', 'exits', 'back_keys', 'back_chars', 'rewrites']);
        assert.equal(sent[1].rewrites, 26);
        assert.equal(sent[2].rewrites, 0, 'a zero is a measurement: nothing was rewritten');
    });

    await t.test('names no version, and holds nothing the engine derives from the runs', async () => {
        const { instance, calls } = engine({ stored: { queue: [sealed(0)] } });

        await instance.drain();

        const { raw, body } = metricsOf(calls)[0];
        assert.equal('v' in body, false);
        for (const gone of ['metrics', 'counters', 'timeline', 'totals', 'period', 'keystrokes', 'paste_events']) {
            assert.ok(!raw.includes(`"${gone}`), gone);
        }
    });

    await t.test('nothing of the queue entry itself travels: no path, no key the body does not have', async () => {
        const entry = sealed(0);
        entry.window.note = 'left by something else';
        entry.window.counts.something_else = 5;
        const { instance, calls } = engine({ stored: { queue: [entry] } });

        await instance.drain();

        const { raw } = metricsOf(calls)[0];
        // The engine refuses a body holding a key it does not know: none is forwarded.
        assert.ok(!raw.includes('main.go') && !raw.includes('note') && !raw.includes('something_else'));
    });

    // A kind of run is the sensor's word, copied as it is: a `suggest` — a block the editor or an
    // assistant put down at the writer's command — leaves in place, between its neighbours, and
    // a window whose only block is one is a window like any other, out of the queue too.
    await t.test('carries a `suggest` run where it was, and a window holding one is sendable', async () => {
        const runs = [['type', 6, 900], ['suggest', 36], ['suggest', 37], ['paste', 40], ['gap', 3500], ['type', 1, 0]];
        const alone = sealed(1, { runs: [['suggest', 36]], sum: { keys: 6, chars: 40, pastes: 1 } });
        const { instance, calls, store } = engine({ stored: { queue: [sealed(0, { runs, offline: true }), { ...alone, offline: true }] } });

        await instance.drain();

        const [call] = metricsOf(calls);
        assert.deepEqual(call.body.windows.map((window) => window.runs), [runs, [['suggest', 36]]]);
        assert.deepEqual(keyOrder(call.body)['.windows[]'], ['seq,at,mono,ms,why,offline,active,runs,counts,flight,text,sum']);
        assert.deepEqual(store.get('queue', []), [], 'both sent, neither dropped');
    });

    await t.test('`offline` sits between `why` and `active`, and only when it is true', async () => {
        const { instance, calls } = engine({ stored: { queue: [sealed(0, { offline: true })] } });

        await instance.drain();

        assert.equal(Object.keys(metricsOf(calls)[0].body.windows[0]).join(','),
            'seq,at,mono,ms,why,offline,active,runs,counts,flight,text,sum');
    });

    await t.test('a block the window does not carry is left out, never sent empty', async () => {
        const entry = sealed(0);
        delete entry.window.flight;
        delete entry.window.text;
        const { instance, calls } = engine({ stored: { queue: [entry] } });

        await instance.drain();

        const { raw, body } = metricsOf(calls)[0];
        assert.equal(Object.keys(body.windows[0]).join(','), 'seq,at,mono,ms,why,active,runs,counts,sum');
        assert.ok(!raw.includes('null') && !raw.includes('{}'));
    });

    await t.test('the text is its size alone, or its size and the whole span', async () => {
        const { instance, calls } = engine({
            stored: {
                queue: [
                    sealed(0),
                    sealed(1, { text: { len: 9400, since: 0, at: 3, cut: 9000, add: 9100 } }),
                    // A span is never sent in part: what is left of one is the size.
                    sealed(2, { text: { len: 9400, since: 1, at: 3 } }),
                ],
            },
        });

        await instance.drain();

        assert.deepEqual(metricsOf(calls).map((call) => Object.keys(call.body.windows[0].text).join(',')),
            ['len', 'len,since,at,cut,add', 'len']);
    });

    await t.test('`sent` is the clock at the attempt, written again for each one', async () => {
        let attempts = 0;
        const { instance, calls } = engine({
            stored: { queue: [sealed(0)] },
            metrics: () => (++attempts === 1 ? Promise.reject(new Error('fetch failed')) : json(null)),
        });

        const before = Date.now();
        await instance.drain();
        await new Promise((resolve) => setTimeout(resolve, 5));
        await instance.drain();

        const [first, second] = metricsOf(calls).map((call) => call.body.sent);
        assert.ok(Number.isInteger(first) && first >= before, 'milliseconds since the epoch');
        assert.ok(second > first, 'a retry is not dated by the first attempt');
        assert.deepEqual(metricsOf(calls)[1].body.windows, metricsOf(calls)[0].body.windows,
            'and nothing else of the window moves');
    });

    await t.test('and always goes with the User-Agent that names this agent', async () => {
        // Node adds no header of its own that would give it away: without this one, every
        // submission would be filed as "unknown client" on the document.
        const { instance, calls } = engine({ stored: { queue: [sealed(0)] } });

        await instance.drain();

        assert.match(metricsOf(calls)[0].headers['User-Agent'], /^Certimens-VSCode\//);
    });
});

test('a queue entry that is not a window of this body is dropped, not sent', async (t) => {
    // There is one body and nothing to rebuild another shape into: the engine would refuse it,
    // and resending it every minute would hold up everything behind it.
    const strangers = {
        'an entry that carries no window': {
            documentId: 'vscode:abcd:src/main.go', documentName: 'src/main.go', session: SESSION,
            values: { something: 5 },
        },
        'a window without its runs': sealed(0, { runs: [] }),
        'a window that does not say why it closed': sealed(0, { why: undefined }),
        'a window without its sums': sealed(0, { sum: { keys: 5 } }),
        'a window of no session': sealed(0, { session: '' }),
        'nothing at all': null,
    };

    for (const [name, stranger] of Object.entries(strangers)) {
        await t.test(name, async () => {
            const { instance, calls, store } = engine({ stored: { queue: [stranger, sealed(1)] } });

            await instance.drain();

            assert.deepEqual(metricsOf(calls).map((call) => call.body.windows.map((w) => w.seq)), [[1]],
                'the window behind it leaves, alone');
            assert.deepEqual(store.get('queue', []), []);
            assert.equal(store.get('status', {}).state, 'synced');
        });
    }

    await t.test('and it creates no document on the engine', async () => {
        const { instance, calls } = engine({ stored: { queue: [strangers['an entry that carries no window']] } });

        await instance.drain();

        assert.deepEqual(calls, []);
    });
});

test('a queue caught up after an outage leaves in batches', async (t) => {
    const backlog = (count, options = {}) => Array.from({ length: count }, (_, seq) => sealed(seq, { offline: true, ...options }));

    await t.test('64 windows of one session at most, in the order they were sealed', async () => {
        const { instance, calls, store } = engine({ stored: { queue: backlog(130) } });

        await instance.drain();

        const batches = metricsOf(calls).map((call) => call.body.windows.map((w) => w.seq));
        assert.deepEqual(batches.map((batch) => batch.length), [64, 64, 2]);
        assert.deepEqual(batches.flat(), Array.from({ length: 130 }, (_, seq) => seq));
        assert.ok(metricsOf(calls).every((call) => call.body.windows.every((w) => w.offline === true)));
        assert.deepEqual(store.get('queue', []), []);
    });

    await t.test('the windows of another session leave in another request', async () => {
        const other = 'Zk81mQ2dT7uYc0HsPq4NbA';
        const { instance, calls } = engine({
            stored: { queue: [...backlog(3), ...backlog(2, { session: other, documentId: 'vscode:abcd:src/util.go' })] },
        });

        await instance.drain();

        assert.deepEqual(metricsOf(calls).map((call) => [call.body.session, call.body.windows.length]),
            [[SESSION, 3], [other, 2]]);
    });

    await t.test('a window measured while the engine answered leaves alone, even behind others', async () => {
        // It then waited — a failed attempt, a slow request — but it is not `offline`, and a
        // window that is not is never gathered with its neighbours.
        const { instance, calls } = engine({ stored: { queue: [sealed(0), sealed(1), sealed(2, { offline: true })] } });

        await instance.drain();

        assert.deepEqual(metricsOf(calls).map((call) => call.body.windows.length), [1, 1, 1]);
    });

    await t.test('the cursor moves by what has gone, so an interrupted catch-up resends nothing', async () => {
        let requests = 0;
        const { instance, calls, store } = engine({
            stored: { queue: backlog(100) },
            metrics: () => (++requests === 2 ? Promise.reject(new Error('fetch failed')) : json(null)),
        });

        await instance.drain();
        assert.equal(store.get('queueSent', 0), 64);

        await instance.drain();
        const seqs = metricsOf(calls).filter((_, index) => index !== 1).flatMap((call) => call.body.windows.map((w) => w.seq));
        assert.deepEqual(seqs, Array.from({ length: 100 }, (_, seq) => seq));
    });

    await t.test('one window the engine refuses does not cost the batch it left in', async () => {
        const { instance, calls, store } = engine({
            stored: { queue: backlog(5) },
            metrics: (body) => (body.windows.some((w) => w.seq === 2)
                ? json({ code: 'invalid_body', error: 'invalid body' }, { status: 400 })
                : json(null)),
        });

        await instance.drain();

        const accepted = metricsOf(calls).filter((call) => !call.body.windows.some((w) => w.seq === 2))
            .flatMap((call) => call.body.windows.map((w) => w.seq));
        assert.deepEqual(accepted.sort(), [0, 1, 3, 4]);
        assert.deepEqual(store.get('queue', []), []);
        assert.equal(store.get('status', {}).state, 'synced');
    });
});

test('a refusal is a window given up, never a window sent differently', async (t) => {
    const bodies = (calls) => metricsOf(calls).map((call) => Object.keys(call.body).join(','));

    await t.test('whatever the 400 says, the window is sent once and the next one is the same body', async () => {
        for (const code of ['invalid_body', 'window_invalid', 'a_code_nobody_knows_yet']) {
            const { instance, calls, store } = engine({ metrics: () => json({ code, error: code }, { status: 400 }) });

            await instance.enqueue(sealed(0));
            await instance.enqueue(sealed(1));

            assert.deepEqual(bodies(calls), ['session,sent,windows', 'session,sent,windows'], code);
            assert.deepEqual(metricsOf(calls).map((call) => call.body.windows[0].runs.length), [3, 3], code);
            assert.deepEqual(store.get('queue', []), [], code);
            // Nothing is remembered of it either: no key records an engine to speak to otherwise.
            // `telemetry` is the refusal counted, a number and nothing of the window.
            assert.deepEqual([...store.map.keys()].sort(), ['engineIds', 'queue', 'queueSent', 'status', 'syncedNames', 'telemetry'], code);
            assert.deepEqual(store.get('telemetry'), { 'error.rejected': 2, 'window.rejected.invalid': 2 }, code);
        }
    });

    await t.test('a rank the engine already holds with another start is final, not a failure to retry', async () => {
        const { instance, store, calls } = engine({
            stored: { queue: [sealed(0), sealed(1)] },
            metrics: (body) => (body.windows[0].seq === 0
                ? json({ code: 'window_conflict', error: 'seq already recorded' }, { status: 409 })
                : json(null)),
        });

        await instance.drain();

        assert.equal(metricsOf(calls).length, 2, 'each window is sent once');
        assert.deepEqual(store.get('queue', []), []);
        assert.equal(store.get('status', {}).state, 'synced');
    });

    await t.test('a document its author closed drops all that waits for it, and takes no more', async () => {
        const doc = 'vscode:abcd:src/main.go', other = 'vscode:abcd:b.go';
        const session = 'Zk81mQ4tXcVb2nL0pRs7Aw';
        const { instance, store, calls } = engine({
            stored: {
                engineIds: { [doc]: 'engine-1', [other]: 'engine-2' },
                queue: [sealed(0, { offline: true }), sealed(1, { offline: true }), sealed(0, { documentId: other, session }), sealed(2)],
            },
            metrics: (body) => (body.session === SESSION
                ? json({ code: 'document_closed', error: 'the document is closed' }, { status: 409 })
                : json(null)),
        });

        await instance.drain();

        assert.deepEqual(metricsOf(calls).map((call) => call.url.split('/').at(-2)), ['engine-1', 'engine-2'],
            'one refusal says it of every window: the batch is not taken apart');
        assert.deepEqual(store.get('queue', []), []);
        assert.equal(store.get('status', {}).state, 'synced');
        assert.deepEqual([instance.closed(doc), instance.closed(other)], [true, false]);
        // Nothing went wrong: no window is counted as rejected.
        assert.deepEqual(store.get('telemetry'), { 'error.rejected': 1 });
        calls.length = 0;
        await instance.enqueue(sealed(3));
        await instance.drain();
        assert.deepEqual(calls, [], 'nothing is measured into it again, nor retried');
        // Renamed in the project, it is still the document that was closed.
        await instance.moveFile(doc, 'vscode:abcd:src/app.go', 'src/app.go');
        assert.equal(instance.closed('vscode:abcd:src/app.go'), true);
    });

    await t.test('a deposit refused so, or a document read closed, ends it too — until it is deleted', async () => {
        const doc = 'vscode:abcd:src/main.go';
        const stored = () => ({ signedIn: true, engineIds: { [doc]: 'engine-1' }, queue: [sealed(0)], config: { engineUrl: 'https://engine.test' } });
        const deposit = engine({ stored: stored(), rename: () => json({ code: 'document_closed', error: 'closed' }, { status: 409 }) });
        await assert.rejects(() => deposit.instance.uploadDocument(doc, 'package a'), /ce document est clôturé/);
        assert.equal(deposit.instance.closed(doc), true);
        assert.deepEqual(deposit.store.get('queue', []), []);

        const { instance, account, store } = accountEngine({ stored: stored() });
        account.file = { id: 'engine-1', closed_at: '2026-12-20T10:00:00Z' };
        await instance.fileInfo(doc);
        assert.equal(instance.closed(doc), true);
        assert.deepEqual(store.get('queue', []), []);
        account.fileStatus = 404;
        await instance.fileInfo(doc);
        assert.equal(instance.closed(doc), false, 'the document that replaces it starts open');
    });

    await t.test('a document deleted on the engine is recreated, once, and the window sent again', async () => {
        let attempts = 0;
        const { instance, calls, store } = engine({
            stored: { queue: [sealed(0)], engineIds: { 'vscode:abcd:src/main.go': 'engine-gone' } },
            metrics: () => (++attempts === 1 ? json({ error: 'not found' }, { status: 404 }) : json(null)),
        });

        await instance.drain();

        assert.deepEqual(metricsOf(calls).map((call) => call.url.split('/').at(-2)), ['engine-gone', 'engine-1']);
        assert.deepEqual(store.get('queue', []), []);
    });

    await t.test('and one that keeps answering 404 does not loop: the window waits', async () => {
        const { instance, calls, store } = engine({
            stored: { queue: [sealed(0)] },
            metrics: () => json({ error: 'not found' }, { status: 404 }),
        });

        await instance.drain();

        assert.equal(metricsOf(calls).length, 2);
        assert.equal(store.get('status', {}).state, 'offline');
        assert.equal(instance.state().queue.length, 1);
    });
});

// What the agent says of itself (docs/moteur.md, « Ce que l'agent dit de lui-même »): counters of
// a closed vocabulary, kept beside the queue, sent at most every fifteen minutes.
test('the agent counts what happens to it', async (t) => {
    const telemetryOf = (calls) => calls.filter((c) => c.url.endsWith('/faro/agents') || c.url.endsWith('/faro/agents/anonymous'));
    const META = {
        sdk: { name: 'certimens-agent', version: '1' },
        app: { name: 'vscode', namespace: 'certimens-agents', version: '1.4.2' },
    };

    await t.test('the vocabulary is the contract\'s, in its order', () => {
        assert.deepEqual(TELEMETRY_EVENTS, [
            'installed', 'updated', 'started',
            'error.runtime', 'error.engine', 'error.rejected', 'error.auth', 'error.rate_limited', 'error.not_json',
            'network.failure', 'network.timeout', 'network.dns', 'network.tls', 'network.refused',
            'queue.dropped', 'queue.backlog_10', 'queue.backlog_100', 'queue.stale_1h', 'queue.stale_1d',
            'window.rejected.future', 'window.rejected.overlap', 'window.rejected.too_long',
            'window.rejected.outdated', 'window.rejected.seq_conflict', 'window.rejected.too_large',
            'window.rejected.invalid',
            'clock.ahead_1m', 'clock.ahead_5m', 'clock.behind_5m',
            'sensor.unavailable',
        ]);
        assert.equal(TELEMETRY_FLUSH_MS, 900000);
        assert.equal(TELEMETRY_MAX_COUNT, 10000);
    });

    await t.test('each failure of the agent\'s calls is counted under its word', async () => {
        for (const [status, word] of [[503, 'error.engine'], [500, 'error.engine'], [401, 'error.auth'], [403, 'error.rejected'], [429, 'error.rate_limited']]) {
            const { instance, store } = engine({ metrics: () => json({ error: 'no' }, { status }) });
            await instance.enqueue(window_());
            assert.equal(store.get('telemetry')[word], 1, String(status));
            assert.deepEqual(Object.keys(store.get('telemetry')), [word], String(status));
        }
        const { instance, store } = engine({ down: true });
        await instance.enqueue(window_());
        assert.deepEqual(store.get('telemetry'), { 'network.failure': 1 });
    });

    await t.test('a check made before any call is not a failure of the engine', async () => {
        const { instance, store } = engine({ token: null });
        await assert.rejects(instance.api('GET', '/api/auth/me'), { status: 401 });
        assert.equal(store.get('telemetry'), undefined);
    });

    await t.test('the pairing poll\'s "keep waiting" is not a refusal; its real refusals are', async () => {
        for (const [answerOf, counted] of [
            [() => json({ code: 'device_authorization_pending' }, { status: 400 }), undefined],
            [() => json({ code: 'device_slow_down' }, { status: 400 }), undefined],
            [() => json({ error: 'too many' }, { status: 429 }), undefined],
            [() => json({ code: 'device_code_expired' }, { status: 400 }), { 'error.rejected': 1 }],
        ]) {
            const store = fakeStore();
            const instance = new Engine({
                store, secrets: { get: () => Promise.resolve(undefined) }, userAgent: 'test', hostLanguage: 'fr',
                fetch: () => Promise.resolve(answerOf()),
            });
            await instance.pollPairing({ engineUrl: 'https://engine.test', deviceCode: 'd', interval: 5000 }).catch(() => {});
            assert.deepEqual(store.get('telemetry'), counted);
        }
    });

    await t.test('a word outside the vocabulary is not counted, and a count stops at its cap', () => {
        const { instance, store } = engine({ stored: { telemetry: { started: TELEMETRY_MAX_COUNT - 1 } } });
        instance.count('error.TypeError: cannot read x of undefined');
        instance.count('started');
        instance.count('started');
        assert.deepEqual(store.get('telemetry'), { started: TELEMETRY_MAX_COUNT });
    });

    await t.test('a full queue counts each window it gives up', async () => {
        const full = Array.from({ length: 5000 }, (_, i) => sealed(i));
        const { instance, store } = engine({ token: null, stored: { queue: full } });
        await instance.enqueue(sealed(5000));
        assert.equal(store.get('queue').length, 5000);
        assert.deepEqual(store.get('telemetry'), { 'queue.dropped': 1 });
    });

    await t.test('installed, updated, started: the build against the last one seen', () => {
        const { instance, store } = engine({ version: '1.4.2' });
        instance.noteStart();
        assert.deepEqual(store.get('telemetry'), { installed: 1, started: 1 });
        instance.noteStart();
        assert.deepEqual(store.get('telemetry'), { installed: 1, started: 2 });

        const next = engine({ version: '1.5.0', stored: { telemetryVersion: '1.4.2' } });
        next.instance.noteStart();
        assert.deepEqual(next.store.get('telemetry'), { updated: 1, started: 1 });
        assert.equal(next.store.get('telemetryVersion'), '1.5.0');
    });

    await t.test('an installation that predates the counters is an update, not an install', () => {
        for (const stored of [
            { seenVersion: '1.4.2' },
            { config: { engineUrl: 'https://engine.test', language: 'fr' } },
            { signedIn: true },
        ]) {
            const { instance, store } = engine({ version: '1.5.0', stored });
            instance.noteStart();
            assert.deepEqual(store.get('telemetry'), { updated: 1, started: 1 }, JSON.stringify(stored));
            assert.equal(store.get('telemetryVersion'), '1.5.0');
        }
        // The panel already saw this very build: nothing changed, only a start.
        const same = engine({ version: '1.5.0', stored: { seenVersion: '1.5.0' } });
        same.instance.noteStart();
        assert.deepEqual(same.store.get('telemetry'), { started: 1 });
        // A signed-out store with nothing in it is a fresh install.
        const fresh = engine({ version: '1.5.0', stored: { signedIn: false } });
        fresh.instance.noteStart();
        assert.deepEqual(fresh.store.get('telemetry'), { installed: 1, started: 1 });
    });

    await t.test('only the agent\'s own exceptions are runtime errors', () => {
        const { instance, store } = engine();
        instance.countRuntime(new HttpError(500, 'engine'));
        assert.equal(store.get('telemetry'), undefined, 'an HttpError was counted where it was met');
        const guarded = instance.guard(() => { throw new TypeError('x is undefined'); });
        assert.throws(guarded, TypeError, 'the exception still reaches the editor');
        assert.deepEqual(store.get('telemetry'), { 'error.runtime': 1 });
    });

    await t.test('a runtime error keeps where our code broke, once per fault, with its count', () => {
        const { instance, store } = engine();
        // Thrown from a frame of src/engine.js: `guard` is ours, the arrow function is this test's.
        const guarded = instance.guard(() => { throw new TypeError('le texte de l’étudiant'); });
        assert.throws(guarded);
        assert.throws(guarded);
        const [fault, ...others] = store.get('telemetryFaults');
        assert.deepEqual(others, []);
        assert.equal(fault.type, 'TypeError');
        assert.equal(fault.count, 2);
        assert.match(fault.frames[0], /^(?:Engine\.)?guarded@engine\.js:\d+:\d+$/);
        assert.doesNotMatch(JSON.stringify(fault), /étudiant|tests|\//);
    });

    await t.test('at most ten distinct faults; the next are still counted', () => {
        const { instance, store } = engine();
        for (let i = 1; i <= TELEMETRY_MAX_FAULTS + 1; i++) instance.countFault({ type: 'Error', frames: [`f@engine.js:${i}:1`] });
        assert.equal(store.get('telemetryFaults').length, TELEMETRY_MAX_FAULTS);
        const { instance: other, store: kept } = engine();
        other.countRuntime('not an error');
        assert.deepEqual(kept.get('telemetryFaults'), [{ type: 'Other', frames: [], count: 1 }]);
        assert.deepEqual(kept.get('telemetry'), { 'error.runtime': 1 });
    });

    await t.test('the faults leave with the counters and are forgotten with them, kept when unanswered', async () => {
        const fault = { type: 'TypeError', frames: ['flush@engine.js:12:5'], count: 2 };
        const sent = engine({ stored: { telemetry: { 'error.runtime': 2 }, telemetryFaults: [fault] } });
        await sent.instance.reportTelemetry();
        assert.deepEqual(telemetryOf(sent.calls)[0].body.exceptions, [{
            type: 'TypeError', value: '',
            stacktrace: { frames: [{ function: 'flush', filename: 'engine.js', lineno: 12, colno: 5 }] },
            context: { count: '2' },
        }]);
        assert.deepEqual(sent.store.get('telemetryFaults'), [], 'the storage keeps its own shape');

        const during = engine({
            stored: { telemetry: { 'error.runtime': 2 }, telemetryFaults: [fault] },
            telemetry: () => {
                during.instance.countFault(fault);
                return answer(202);
            },
        });
        await during.instance.reportTelemetry();
        assert.deepEqual(during.store.get('telemetryFaults'), [{ ...fault, count: 1 }], 'counted during the send stays');

        const unanswered = engine({ stored: { telemetry: { 'error.runtime': 2 }, telemetryFaults: [fault] }, down: true });
        await unanswered.instance.reportTelemetry();
        assert.deepEqual(unanswered.store.get('telemetryFaults'), [fault]);
    });

    await t.test('the report: Faro\'s shape, the agent\'s token, and only counters', async () => {
        const { instance, calls, store } = engine({
            stored: { telemetry: { 'network.failure': 4, started: 3, 'error.runtime': 0, 'made.up': 7 } },
            runtime: { host: 'Visual Studio Code', hostVersion: '1.97.0', os: 'linux' },
        });
        await instance.reportTelemetry();
        const [call] = telemetryOf(calls);
        assert.equal(call.url, 'https://monespace.certimens.fr/faro/agents');
        assert.equal(call.method, 'POST');
        // In the vocabulary's order, zeros and unknown words left out; no `exceptions` without faults.
        assert.equal(call.raw, JSON.stringify({
            meta: META,
            measurements: [{
                type: 'agent.counters',
                values: { started: 3, 'network.failure': 4 },
                context: { host: 'Visual Studio Code', host_version: '1.97.0', os: 'linux' },
            }],
        }));
        // The token the API calls carry, and no agent header: the type and version are in
        // `meta.app`. The token rides in the header only, never in the body.
        assert.deepEqual(call.headers, { 'Content-Type': 'application/json', Authorization: 'Bearer api-token' });
        assert.equal(call.headers['X-Certimens-Agent'], undefined);
        assert.doesNotMatch(call.raw, /api-token/);
        assert.deepEqual(store.get('telemetry'), {}, 'a 202 clears what was sent');
    });

    await t.test('the frames are read back from what is stored, and a malformed one is left out', async () => {
        const fault = {
            type: 'Error',
            frames: ['Engine.drain@engine.js:120:9', 'extension.js:40:3', 'tick@engine.js:7', 'not a frame', 'a@b@c.js:1:1'],
            count: 3,
        };
        const { instance, calls } = engine({ stored: { telemetry: { 'error.runtime': 3 }, telemetryFaults: [fault] } });
        await instance.reportTelemetry();
        assert.deepEqual(telemetryOf(calls)[0].body.exceptions, [{
            type: 'Error', value: '',
            stacktrace: {
                frames: [
                    { function: 'Engine.drain', filename: 'engine.js', lineno: 120, colno: 9 },
                    { filename: 'extension.js', lineno: 40, colno: 3 },
                    { function: 'tick', filename: 'engine.js', lineno: 7 },
                ],
            },
            context: { count: '3' },
        }]);
    });

    await t.test('the context says what runs the agent, reduced, and leaves out what is unknown', async () => {
        for (const [runtime, context] of [
            [undefined, {}],
            [{ host: 'VSCodium', hostVersion: '1.97.2', os: '' }, { host: 'VSCodium', host_version: '1.97.2' }],
            [{ host: 'Cursor <script>/home/étudiant', hostVersion: '0.45.0\n', os: 'macos' }, { host: 'Cursor scripthometudiant', host_version: '0.45.0', os: 'macos' }],
            [{ host: 'x'.repeat(80), hostVersion: '###', os: 'windows' }, { host: 'x'.repeat(64), os: 'windows' }],
        ]) {
            const { instance, calls } = engine({ stored: { telemetry: { started: 1 } }, runtime });
            await instance.reportTelemetry();
            assert.deepEqual(telemetryOf(calls)[0].body.measurements[0].context, context, JSON.stringify(runtime));
        }
    });

    await t.test('at most every fifteen minutes, and only with something to say', async () => {
        let clock = 1_000_000_000;
        const { instance, calls } = engine({ now: () => clock });
        await instance.reportTelemetry();
        assert.equal(telemetryOf(calls).length, 0, 'nothing counted, nothing sent');

        instance.count('started');
        await instance.reportTelemetry();
        assert.equal(telemetryOf(calls).length, 1);

        instance.count('started');
        clock += TELEMETRY_FLUSH_MS - 1;
        await instance.reportTelemetry();
        assert.equal(telemetryOf(calls).length, 1, 'too soon');
        clock += 1;
        await instance.reportTelemetry();
        assert.equal(telemetryOf(calls).length, 2);
    });

    await t.test('a 2xx keeps what was counted while the report was on its way', async () => {
        const during = [];
        const { instance, store } = engine({
            stored: { telemetry: { started: 2, 'error.engine': 1 } },
            telemetry: () => {
                for (const count of during) count();
                return answer(202);
            },
        });
        during.push(() => instance.count('started'), () => instance.count('error.runtime'));
        await instance.reportTelemetry();
        assert.deepEqual(store.get('telemetry'), { started: 1, 'error.runtime': 1 });
    });

    await t.test('cleared on a 2xx; dropped on 400 and 413; kept otherwise; never counted itself', async () => {
        const counts = { started: 2, 'network.failure': 1 };
        for (const [answerOf, left] of [
            [() => answer(202), {}],
            [() => answer(204), {}],
            [() => answer(400), {}],
            [() => answer(413), {}],
            [() => Promise.reject(new Error('fetch failed')), counts],
            [() => answer(429), counts],
            [() => answer(503), counts],
            [() => answer(500), counts],
            [() => answer(404), counts],
            [() => answer(401), counts],
        ]) {
            const { instance, store, calls } = engine({ stored: { telemetry: { ...counts } }, telemetry: answerOf });
            await instance.reportTelemetry();
            assert.equal(telemetryOf(calls).length, 1);
            assert.deepEqual(store.get('telemetry'), left);
        }
    });

    await t.test('a 401 keeps the counters, is not an error.auth, and does not sign the agent out', async () => {
        const { instance, store, secrets } = engine({ stored: { telemetry: { started: 1 } }, telemetry: () => answer(401) });
        await instance.reportTelemetry();
        assert.deepEqual(store.get('telemetry'), { started: 1 });
        assert.equal(secrets.get('token'), 'api-token', 'still paired');
        assert.notEqual(store.get('status')?.state, 'auth_error');
    });

    await t.test('the token is read at send time', async () => {
        const { instance, calls, secrets } = engine({ stored: { telemetry: { started: 1 } } });
        secrets.set('token', 'next-token');
        await instance.reportTelemetry();
        assert.equal(telemetryOf(calls)[0].headers.Authorization, 'Bearer next-token');
    });

    await t.test('not paired: to the anonymous door of the configured address, with no token', async () => {
        // An install that never pairs, or fails before it does, is heard of all the same — with
        // nothing that names it: no Authorization, no agent header, the same body.
        const { instance, calls, store } = engine({ token: null, stored: { telemetry: { installed: 1, started: 1 } } });
        await instance.reportTelemetry();
        assert.equal(calls.length, 1);
        assert.equal(calls[0].url, 'https://monespace.certimens.fr/faro/agents/anonymous');
        assert.deepEqual(calls[0].headers, { 'Content-Type': 'application/json' });
        assert.deepEqual(calls[0].body.meta, META);
        assert.deepEqual(calls[0].body.measurements[0].values, { installed: 1, started: 1 });
        assert.deepEqual(store.get('telemetry'), {});
    });

    await t.test('paired: the token door', async () => {
        const { instance, calls } = engine({ stored: { telemetry: { installed: 1 } } });
        await instance.reportTelemetry();
        assert.deepEqual(calls.map((c) => c.url), ['https://monespace.certimens.fr/faro/agents']);
    });

    await t.test('an address the agent refuses: nothing is sent, everything is kept for later', async () => {
        for (const token of [null, 'api-token']) {
            const { instance, calls, store } = engine({ token, stored: { config: { engineUrl: 'http://engine.example.fr' }, telemetry: { installed: 1 } } });
            await instance.reportTelemetry();
            assert.equal(calls.length, 0, String(token));
            assert.deepEqual(store.get('telemetry'), { installed: 1 });
            assert.equal(store.get('telemetryAt'), undefined, 'the next attempt is not held back');
        }
    });

    await t.test('the counters belong to the installation: a sign-out keeps them', async () => {
        const { instance, store } = engine({ stored: { telemetry: { installed: 1 }, telemetryVersion: '1.4.2' } });
        await instance.logout();
        assert.deepEqual(store.get('telemetry'), { installed: 1 });
        assert.equal(store.get('telemetryVersion'), '1.4.2');
    });

    await t.test('the once-a-minute loop drains the queue, then reports', async () => {
        const { instance, calls } = engine({ stored: { queue: [sealed(0)], telemetry: { started: 1 } } });
        await instance.start();
        assert.deepEqual(calls.map((c) => c.url.split('/').slice(-2).join('/')), ['api/documents', 'engine-1/metrics', 'faro/agents']);
    });
});

// An answer of any type, any status and any headers: what a captive portal, a proxy or the
// limiter in front of the engine may say in its place. `text` is a body that is read as JSON
// and is not; `body` one that is.
function reply(status, { type = 'application/json', body = null, text, headers = {} } = {}) {
    const all = { 'Content-Type': type, ...headers };
    return {
        ok: status >= 200 && status < 300, status, statusText: 'status ' + status,
        headers: { get: (name) => (name in all ? all[name] : null) },
        json: () => (text === undefined ? Promise.resolve(body) : Promise.resolve().then(() => JSON.parse(text))),
        body: { cancel: () => Promise.resolve() },
    };
}

// `fetch failed`, with the code Node puts on its cause.
const unanswered = (code) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('cause'), { code }) });

test('what the engine answered, and what answered in its place', async (t) => {
    await t.test('a page where the engine\'s answer was expected is not a window received', async () => {
        // A captive portal answers 200 with its login page: taken for the engine's 201, the
        // window left the queue for good.
        const { instance, store } = engine({ metrics: () => reply(200, { type: 'text/html; charset=utf-8' }) });
        await instance.enqueue(window_());
        assert.equal(instance.pending(), 1, 'the window waits');
        assert.deepEqual(store.get('telemetry'), { 'error.not_json': 1 });
        assert.deepEqual(instance.status(), { state: 'offline', message: 'erreur réseau', reached: false });
    });

    await t.test('the metrics 201 in plain text, and a revocation\'s empty 204, are answers', async () => {
        for (const answer of [reply(201, { type: 'text/plain; charset=utf-8' }), reply(201, { type: '' }), reply(204, { type: '' })]) {
            const { instance, store } = engine({ metrics: () => answer });
            await instance.enqueue(window_());
            assert.equal(instance.pending(), 0);
            assert.equal(store.get('telemetry'), undefined);
        }
        const { instance, store } = engine({ stored: { config: { tokenId: 'tok-1' } } });
        instance.fetch = () => Promise.resolve(reply(204, { type: '' }));
        assert.equal(await instance.logout(), true);
        assert.equal(store.get('telemetry'), undefined);
    });

    await t.test('a body read as JSON that is not JSON is thrown as such, not as a fault of ours', async () => {
        for (const answer of [reply(200, { text: '<html>' }), reply(200, { type: 'text/html' }), reply(200, { type: '' })]) {
            const { instance, store } = engine({ me: () => answer });
            await assert.rejects(instance.listAssignments(), (err) => err instanceof HttpError && err.notJson && err.status === 0);
            assert.deepEqual(store.get('telemetry'), { 'error.not_json': 1 });
        }
    });

    await t.test('counted instead of what the status would have counted', async () => {
        for (const [answer, word] of [
            [reply(502, { type: 'text/html' }), 'error.not_json'],
            [reply(403, { type: 'text/html' }), 'error.not_json'],
            [reply(500, { text: 'Internal error' }), 'error.not_json'],
            [reply(503, { type: '' , text: '' }), 'error.engine'],
            // The limiter in front of the engine answers in plain text, and says what it says.
            [reply(429, { type: 'text/plain' }), 'error.rate_limited'],
            [reply(429, { type: 'text/html' }), 'error.rate_limited'],
        ]) {
            const { instance, store } = engine({ metrics: () => answer });
            await instance.enqueue(window_());
            assert.deepEqual(store.get('telemetry'), { [word]: 1 }, `${answer.status} ${answer.headers.get('Content-Type')}`);
            assert.equal(instance.pending(), 1);
        }
    });

    await t.test('the pairing poll\'s 429 stays ordinary, whatever its body', async () => {
        const { instance, store } = engine({ token: null });
        instance.fetch = () => Promise.resolve(reply(429, { type: 'text/html' }));
        assert.equal(await instance.pollPairing({ engineUrl: 'https://engine.test', deviceCode: 'd', interval: 5000 }), null);
        assert.equal(store.get('telemetry'), undefined);
    });

    // The three states of a sitting that hold an exam copy without closing it: a 403 each on a
    // write, said in a sentence, and — unlike the door below — not a refusal to count.
    for (const [code, sentence] of [
        ['exam_locked', 'votre copie est verrouillée : votre enseignant doit la débloquer'],
        ['exam_paused', 'l’épreuve est en pause'],
        ['exam_not_started', 'l’épreuve n’a pas encore commencé'],
    ]) {
        await t.test(`${code}: said in the student's words, and not counted`, async () => {
            const { instance, store } = engine({ rename: () => reply(403, { body: { code, error: 'refused in English' } }) });
            await assert.rejects(instance.submitDocument('engine-1', 'a-1'), { status: 403, code, message: sentence });
            assert.equal(store.get('telemetry'), undefined);
        });
    }

    await t.test('an exam whose time is over is said in the student\'s words, and counted as a refusal', async () => {
        const { instance, store } = engine({ rename: () => reply(403, { body: { code: 'exam_time_over', error: 'exam time is over' } }) });
        await assert.rejects(instance.submitDocument('engine-1', 'a-1'), { status: 403, code: 'exam_time_over', message: "le temps de cet examen est écoulé : la copie ne peut plus changer" });
        assert.deepEqual(store.get('telemetry'), { 'error.rejected': 1 });
    });
});

test('a call left unanswered says why, when Node can tell', async (t) => {
    await t.test('one word beside network.failure, at most', async () => {
        for (const [failure, word] of [
            [unanswered('ENOTFOUND'), 'network.dns'],
            [unanswered('EAI_AGAIN'), 'network.dns'],
            [unanswered('ECONNREFUSED'), 'network.refused'],
            [unanswered('ECONNRESET'), 'network.refused'],
            [unanswered('EPIPE'), 'network.refused'],
            [unanswered('UND_ERR_CONNECT_TIMEOUT'), 'network.timeout'],
            [Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }), 'network.timeout'],
            [unanswered('UNABLE_TO_GET_ISSUER_CERT_LOCALLY'), 'network.tls'],
            [unanswered('SELF_SIGNED_CERT_IN_CHAIN'), 'network.tls'],
            [unanswered('DEPTH_ZERO_SELF_SIGNED_CERT'), 'network.tls'],
            [unanswered('CERT_HAS_EXPIRED'), 'network.tls'],
            [unanswered('ERR_TLS_CERT_ALTNAME_INVALID'), 'network.tls'],
            // Both addresses of a host tried, both refused.
            [Object.assign(new TypeError('fetch failed'), { cause: new AggregateError([Object.assign(new Error(), { code: 'ECONNREFUSED' })]) }), 'network.refused'],
            [unanswered('EHOSTUNREACH'), null],
            [new TypeError('fetch failed'), null],
        ]) {
            assert.equal(networkWord(failure), word, String(failure.cause?.code || failure.name));
            const { instance, store } = engine({ metrics: () => Promise.reject(failure) });
            await instance.enqueue(window_());
            assert.deepEqual(store.get('telemetry'), word ? { 'network.failure': 1, [word]: 1 } : { 'network.failure': 1 });
            // What the student reads is ours, not Node's.
            assert.equal(instance.status().message, 'erreur réseau');
        }
    });

    await t.test('a body cut short is a call left unanswered too', async () => {
        const cut = { ...reply(200), json: () => Promise.reject(Object.assign(new TypeError('terminated'), { cause: { code: 'UND_ERR_SOCKET' } })) };
        const { instance, store } = engine({ me: () => cut });
        await assert.rejects(instance.listAssignments(), { status: 0 });
        assert.deepEqual(store.get('telemetry'), { 'network.failure': 1 });
    });
});

test('a window given up is counted under the code it was refused with', async (t) => {
    await t.test('by a closed table, one per window', async () => {
        for (const [status, code, word] of [
            [400, 'metric_period_future', 'window.rejected.future'],
            [400, 'metric_period_overlap', 'window.rejected.overlap'],
            [400, 'metric_period_too_long', 'window.rejected.too_long'],
            [400, 'field_unknown', 'window.rejected.outdated'],
            [400, 'body_shape_unknown', 'window.rejected.outdated'],
            [400, 'metric_type_unknown', 'window.rejected.outdated'],
            [400, 'metric_period_invalid', 'window.rejected.invalid'],
            [400, 'a_code_nobody_knows_yet', 'window.rejected.invalid'],
            [400, 'constructor', 'window.rejected.invalid'],
            [409, 'seq_conflict', 'window.rejected.seq_conflict'],
            [413, '', 'window.rejected.too_large'],
        ]) {
            const { instance, store } = engine({ metrics: () => reply(status, { body: { code, error: code } }) });
            await instance.enqueue(sealed(0));
            await instance.enqueue(sealed(1));
            assert.equal(instance.pending(), 0, code);
            assert.deepEqual(store.get('telemetry'), { 'error.rejected': 2, [word]: 2 }, code);
        }
    });

    await t.test('a batch too large is taken apart, and its windows go one by one', async () => {
        const queue = [0, 1, 2].map((seq) => sealed(seq, { offline: true }));
        const { instance, calls, store } = engine({
            stored: { queue },
            metrics: (body) => (body.windows.length > 1 ? reply(413, { type: 'text/plain' }) : json(null)),
        });
        await instance.drain();
        // The first window alone, then the next batch, refused and taken apart in its turn.
        assert.deepEqual(metricsOf(calls).map((c) => c.body.windows.length), [3, 1, 2, 1, 1]);
        assert.equal(instance.pending(), 0);
        // The 413 came in plain text from the engine's own front: counted as what it is.
        assert.deepEqual(store.get('telemetry'), { 'error.not_json': 2 });
    });

    await t.test('a refusal the engine did not write gives no window up', async () => {
        const { instance, store } = engine({ metrics: () => reply(400, { type: 'text/html' }) });
        await instance.enqueue(window_());
        assert.equal(instance.pending(), 1);
        assert.deepEqual(store.get('telemetry'), { 'error.not_json': 1 });
    });

    await t.test('a document that could not be created gives no window up', async () => {
        const { instance, store } = engine();
        instance.createDocument = () => Promise.reject(Object.assign(new HttpError(400, 'no', 'name_invalid'), { creation: true }));
        await instance.enqueue(window_());
        assert.equal(instance.pending(), 1);
        assert.equal(store.get('telemetry'), undefined);
    });
});

test('a report says the state of the queue and of the clock, sampled when it is due', async (t) => {
    const NOW_ = Date.parse('2026-12-10T10:00:00.000Z');
    const HOUR = 60 * 60 * 1000;
    // An engine whose metrics answer as told, and whose reports are kept.
    function reporting({ queue = [], answer = () => json(null), report = 202, ...more } = {}) {
        const reports = [];
        const clock = { now: NOW_ };
        const made = engine({
            stored: { queue },
            now: () => clock.now,
            metrics: () => answer(),
            telemetry: (body) => {
                reports.push(body.measurements[0].values);
                return answer_(report);
            },
            ...more,
        });
        return { ...made, reports, clock };
    }
    const answer_ = (status) => Promise.resolve({ ok: status < 300, status, headers: { get: () => '' }, json: () => Promise.resolve(null) });
    const waiting = (count, age) => Array.from({ length: count }, (_, i) => sealed(i, { at: NOW_ - age }));
    const refused = () => reply(503, { body: { error: 'down' } });
    const telemetryUrls = (calls) => calls.map((c) => c.url).filter((url) => url.includes('/faro/'));

    await t.test('how many windows wait, in steps that exclude each other', async () => {
        for (const [count, word] of [[9, null], [10, 'queue.backlog_10'], [99, 'queue.backlog_10'], [100, 'queue.backlog_100'], [600, 'queue.backlog_100']]) {
            const { instance, reports } = reporting({ queue: waiting(count, 0), answer: refused });
            await instance.tick();
            const values = reports[0];
            assert.equal(values['queue.backlog_10'], word === 'queue.backlog_10' ? 1 : undefined, String(count));
            assert.equal(values['queue.backlog_100'], word === 'queue.backlog_100' ? 1 : undefined, String(count));
        }
    });

    await t.test('since when the oldest waits', async () => {
        for (const [age, word] of [[HOUR - 1, null], [HOUR, 'queue.stale_1h'], [23 * HOUR, 'queue.stale_1h'], [24 * HOUR, 'queue.stale_1d'], [90 * 24 * HOUR, 'queue.stale_1d']]) {
            const { instance, reports } = reporting({ queue: waiting(1, age), answer: refused });
            await instance.tick();
            assert.equal(reports[0]['queue.stale_1h'], word === 'queue.stale_1h' ? 1 : undefined, String(age));
            assert.equal(reports[0]['queue.stale_1d'], word === 'queue.stale_1d' ? 1 : undefined, String(age));
        }
    });

    await t.test('how far the clock was from the engine\'s on its last answer', async () => {
        const MIN = 60 * 1000;
        for (const [offset, word] of [
            [59 * 1000, null], [MIN, 'clock.ahead_1m'], [4 * MIN, 'clock.ahead_1m'], [5 * MIN, 'clock.ahead_5m'],
            [3 * HOUR, 'clock.ahead_5m'], [-4 * MIN, null], [-5 * MIN, 'clock.behind_5m'],
        ]) {
            const date = new Date(NOW_ - offset).toUTCString();
            const { instance, reports } = reporting({
                queue: [sealed(0, { at: NOW_ })],
                answer: () => reply(201, { type: 'text/plain', headers: { Date: date } }),
            });
            await instance.tick();
            const values = reports[0] || {};
            for (const clockWord of ['clock.ahead_1m', 'clock.ahead_5m', 'clock.behind_5m']) {
                assert.equal(values[clockWord], clockWord === word ? 1 : undefined, `${offset} ${clockWord}`);
            }
        }
    });

    await t.test('an answer is sampled once; nothing answered, nothing said of the clock', async () => {
        const date = new Date(NOW_ - 10 * 60 * 1000).toUTCString();
        const { instance, reports, clock, store } = reporting({
            queue: [sealed(0, { at: NOW_ })],
            answer: () => reply(201, { type: 'text/plain', headers: { Date: date } }),
        });
        await instance.tick();
        assert.equal(reports[0]['clock.ahead_5m'], 1);
        instance.count('started');
        clock.now += TELEMETRY_FLUSH_MS;
        await instance.reportTelemetry();
        assert.deepEqual(reports[1], { started: 1 }, 'the same answer is not sampled again');
        assert.deepEqual(store.get('telemetry'), {});
    });

    await t.test('a report that did not leave is not sent the same state twice', async () => {
        const { instance, reports, clock, store } = reporting({ queue: waiting(12, 2 * HOUR), answer: refused, report: 503 });
        await instance.tick();
        clock.now += TELEMETRY_FLUSH_MS;
        await instance.tick();
        assert.equal(reports.length, 2);
        assert.equal(reports[1]['queue.backlog_10'], 1);
        assert.equal(reports[1]['queue.stale_1h'], 1);
        assert.equal(reports[1]['error.engine'], 2, 'events, unlike states, add up');
        assert.equal(store.get('telemetry')['queue.backlog_10'], 1);
    });

    await t.test('a state that changed replaces the one kept', async () => {
        const { instance, reports, clock, store } = reporting({ queue: waiting(12, 2 * HOUR), answer: refused, report: 503 });
        await instance.tick();
        clock.now += TELEMETRY_FLUSH_MS + 23 * HOUR;
        await instance.reportTelemetry();
        assert.equal(reports[1]['queue.stale_1h'], undefined);
        assert.equal(reports[1]['queue.stale_1d'], 1);
        assert.equal(store.get('telemetry')['queue.stale_1h'], undefined);
    });

    await t.test('not paired: the clock a pairing answer gave leaves anonymously', async () => {
        const date = new Date(NOW_ - 10 * 60 * 1000).toUTCString();
        const { instance, calls, reports } = reporting({ token: null });
        const answered = instance.fetch;
        instance.fetch = (url, init) => (url.endsWith('/api/auth/device')
            ? (answered(url, init), Promise.resolve(reply(200, { body: { device_code: 'device-1', user_code: 'CDFH-JKMN',
                verification_uri: 'https://engine.test/device', expires_in: 600, interval: 5 }, headers: { Date: date } })))
            : answered(url, init));
        await instance.startPairing('https://monespace.certimens.fr');
        await instance.reportTelemetry();
        assert.ok(telemetryUrls(calls).every((url) => url.endsWith('/faro/agents/anonymous')));
        assert.deepEqual(reports, [{ 'clock.ahead_5m': 1 }]);
    });

    await t.test('an empty queue and a clock on time say nothing, and send nothing', async () => {
        const { instance, calls } = reporting({ answer: () => reply(201, { type: 'text/plain', headers: { Date: new Date(NOW_).toUTCString() } }) });
        await instance.enqueue(sealed(0, { at: NOW_ }));
        calls.length = 0;
        await instance.reportTelemetry();
        assert.deepEqual(calls, []);
    });
});

test('the editor\'s telemetry setting is followed', async (t) => {
    await t.test('off: nothing is counted, no fault kept, nothing sent', async () => {
        const { instance, store, calls } = engine({ telemetryEnabled: () => false, down: true });
        instance.noteStart();
        await instance.enqueue(window_());
        instance.countRuntime(new TypeError('x'));
        await instance.reportTelemetry();
        assert.equal(store.get('telemetry'), undefined);
        assert.equal(store.get('telemetryFaults'), undefined);
        assert.equal(calls.filter((c) => c.url.endsWith('/faro/agents')).length, 0);
        // The build is still recorded: turned on later, this start is not an update.
        assert.equal(store.get('telemetryVersion'), '1.4.2');
    });

    await t.test('turned off, what was counted and not sent is dropped; turned on, counting resumes', async () => {
        let enabled = true;
        const { instance, store, calls } = engine({ telemetryEnabled: () => enabled, stored: { telemetry: { started: 3 }, telemetryFaults: [{ type: 'TypeError', frames: [], count: 1 }] } });
        enabled = false;
        await instance.forgetTelemetry();
        assert.equal(store.get('telemetry'), undefined);
        assert.equal(store.get('telemetryFaults'), undefined);
        enabled = true;
        instance.count('started');
        await instance.reportTelemetry();
        assert.deepEqual(calls.filter((c) => c.url.endsWith('/faro/agents'))[0].body.measurements[0].values, { started: 1 });
    });
});

test('the assignment picker: the deadline, then a closed door, then an exam', async (t) => {
    const PAST = '2020-01-15T10:00:00Z';
    const FUTURE = '2999-03-20T10:00:00Z';
    await t.test('the label, by precedence', () => {
        const date = (iso) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
        for (const [assignment, label] of [
            [{ title: 'TP', deadline: FUTURE }, `TP (avant le ${date(FUTURE)})`],
            [{ title: 'TP', deadline: null }, 'TP'],
            [{ title: 'TP', deadline: PAST }, `TP — échéance passée le ${date(PAST)}, rendu impossible`],
            [{ title: 'TP', deadline: PAST, mine_can_hand_in: false, exam_minutes: 90 }, `TP — échéance passée le ${date(PAST)}, rendu impossible`],
            [{ title: 'TP', deadline: FUTURE, mine_can_hand_in: false, exam_minutes: 90 }, 'TP — fermé, rendu impossible'],
            [{ title: 'TP', deadline: null, mine_can_hand_in: false }, 'TP — fermé, rendu impossible'],
            [{ title: 'TP', deadline: null, exam_minutes: 45 }, 'TP — examen de 45 min, à passer dans l’éditeur Certimens'],
            [{ title: 'TP', deadline: null, exam_minutes: 45, mine_can_hand_in: false }, 'TP — fermé, rendu impossible'],
            [{ title: 'TP', deadline: FUTURE, exam_minutes: 90 }, `TP — examen de 90 min, à passer dans l’éditeur Certimens (avant le ${date(FUTURE)})`],
            // An exam the teacher allowed this editor for says so; any other list is the editor's.
            [{ title: 'TP', deadline: null, exam_minutes: 45, exam: { agents: ['webapp', 'vscode'] } }, 'TP — examen de 45 min, peut s’écrire ici'],
            [{ title: 'TP', deadline: FUTURE, exam_minutes: 90, exam: { agents: ['vscode'] } }, `TP — examen de 90 min, peut s’écrire ici (avant le ${date(FUTURE)})`],
            [{ title: 'TP', deadline: null, exam_minutes: 45, exam: { agents: ['webapp', 'word'] } }, 'TP — examen de 45 min, à passer dans l’éditeur Certimens'],
            [{ title: 'TP', deadline: null, exam_minutes: 45, exam: null }, 'TP — examen de 45 min, à passer dans l’éditeur Certimens'],
            [{ title: 'TP', deadline: null, exam_minutes: 45, exam: { agents: 'vscode' } }, 'TP — examen de 45 min, à passer dans l’éditeur Certimens'],
            [{ title: 'TP', deadline: FUTURE, exam_minutes: 90, mine_can_hand_in: false, exam: { agents: ['vscode'] } }, 'TP — fermé, rendu impossible'],
            [{ title: 'TP', deadline: FUTURE, exam_minutes: null }, `TP (avant le ${date(FUTURE)})`],
            [{ title: 'TP', deadline: FUTURE, mine_can_hand_in: true }, `TP (avant le ${date(FUTURE)})`],
        ]) {
            assert.equal(assignmentLabel(assignment), label, JSON.stringify(assignment));
        }
    });

    await t.test('listed by deadline, those without one last, and the answer left as it came', () => {
        const answer = [
            { id: 'none', deadline: null }, { id: 'late', deadline: FUTURE }, { id: 'early', deadline: PAST },
            { id: 'missing' }, { id: 'mid', deadline: '2500-01-01T00:00:00Z' },
        ];
        assert.deepEqual(byDeadline(answer).map((a) => a.id), ['early', 'mid', 'late', 'none', 'missing']);
        assert.equal(answer[0].id, 'none');
    });

    await t.test('open: the deadline ahead, and a door the answer does not close', () => {
        assert.equal(assignmentOpen({ deadline: FUTURE }), true);
        assert.equal(assignmentOpen({ deadline: null }), true);
        assert.equal(assignmentOpen({ deadline: FUTURE, mine_can_hand_in: true }), true);
        assert.equal(assignmentOpen({ deadline: FUTURE, exam_minutes: 60 }), true, 'an exam stays a choice');
        assert.equal(assignmentOpen({ deadline: PAST }), false);
        assert.equal(assignmentOpen({ deadline: FUTURE, mine_can_hand_in: false }), false);
        assert.equal(assignmentOpen({ deadline: FUTURE, mine_can_hand_in: null }), true, 'only false closes');
    });
});

// What only shows with more than one thing happening at once: two windows of the editor, a
// file renamed while its windows wait, a refusal that is not an outage.
test('`offline` is an engine out of reach, not an engine that refused', async (t) => {
    const ID = 'vscode:abcd:src/main.go';

    await t.test('a window queued behind a 5xx is not stamped, and leaves alone', async () => {
        let fail = true;
        const { instance, store, calls } = engine({
            stored: { engineIds: { [ID]: 'engine-1' } },
            metrics: () => (fail ? json({ error: 'boom' }, { status: 503 }) : json(null)),
        });
        await instance.enqueue(sealed(0));
        assert.equal(store.get('status').state, 'offline');
        assert.equal(store.get('status').reached, true);
        await instance.enqueue(sealed(1));
        assert.deepEqual(store.get('queue').map((item) => item.offline), [undefined, undefined]);
        fail = false;
        calls.length = 0;
        await instance.drain();
        assert.deepEqual(calls.map((c) => c.body.windows.length), [1, 1], 'no batch: neither was written offline');
    });

    await t.test('a rename the engine refuses is final, and reddens nothing', async () => {
        const { instance, store, calls } = engine({
            stored: { engineIds: { [ID]: 'engine-1' }, names: { [ID]: 'tp/b.go' }, syncedNames: { [ID]: 'tp/a.go' } },
            rename: () => json({ error: 'taken', code: 'document_name_taken' }, { status: 409 }),
        });
        await instance.drain();
        await instance.drain();
        assert.equal(calls.filter((c) => c.method === 'PUT').length, 1, 'asked once, not at every drain');
        assert.equal(store.get('status').state, 'synced');
    });

    await t.test('a token the engine refused is not tried again at every window', async () => {
        const { instance, calls } = engine({
            stored: { engineIds: { [ID]: 'engine-1' } },
            metrics: () => json({ error: 'no' }, { status: 401 }),
        });
        await instance.enqueue(sealed(0));
        await instance.enqueue(sealed(1));
        assert.equal(calls.filter((c) => c.url.endsWith('/metrics')).length, 1);
        assert.equal(instance.pending(), 2, 'both wait for the next pairing');
    });

    // Each sealed window used to wait out its own attempt behind the lock, and the windows
    // sealed meanwhile were not in the queue yet. The loop asks once a minute; a window only
    // has to be written.
    await t.test('nor is an engine that did not answer: the window is queued, and the drain sends it', async () => {
        const { instance, store, calls } = engine({
            stored: { engineIds: { [ID]: 'engine-1' }, status: { state: 'offline' } },
        });
        await instance.enqueue(sealed(0));
        assert.deepEqual(calls, [], 'no attempt of its own');
        assert.deepEqual(store.get('queue').map((item) => item.offline), [true]);
        assert.equal(store.get('status').state, 'offline');

        await instance.drain();
        assert.deepEqual(metricsOf(calls).map((c) => c.body.windows.map((w) => w.offline)), [[true]]);
        assert.equal(instance.pending(), 0);
        assert.equal(store.get('status').state, 'synced');

        // An engine that answered, even to refuse, is asked again at once — and so is one
        // nothing was asked of yet.
        for (const status of [{ state: 'offline', reached: true }, { state: 'idle' }]) {
            const answering = engine({ stored: { engineIds: { [ID]: 'engine-1' }, status } });
            await answering.instance.enqueue(sealed(0));
            assert.equal(metricsOf(answering.calls).length, 1, JSON.stringify(status));
            assert.equal(answering.instance.pending(), 0, JSON.stringify(status));
        }
    });
});

test('a file renamed in the project keeps its engine document', async (t) => {
    const OLD = 'vscode:abcd:src/main.go';
    const NEW = 'vscode:abcd:src/app.go';

    await t.test('the document, its name and the windows waiting follow the file', async () => {
        const { instance, store, calls } = engine({
            token: null,
            stored: {
                engineIds: { [OLD]: 'engine-1' }, names: { [OLD]: 'tp/src/main.go' },
                syncedNames: { [OLD]: 'tp/src/main.go' }, queue: [sealed(0, { documentId: OLD })],
            },
        });
        await instance.moveFile(OLD, NEW, 'tp/src/app.go');
        assert.deepEqual(store.get('engineIds'), { [NEW]: 'engine-1' });
        assert.deepEqual(store.get('names'), { [NEW]: 'tp/src/app.go' });
        assert.deepEqual(store.get('syncedNames'), { [NEW]: 'tp/src/main.go' }, 'the engine still has the old name');
        assert.equal(store.get('queue')[0].documentId, NEW);
        assert.equal(calls.length, 0);
    });

    await t.test('the next send renames the engine document and creates none', async () => {
        const { instance, calls } = engine({
            stored: {
                engineIds: { [OLD]: 'engine-1' }, names: { [OLD]: 'tp/src/main.go' },
                syncedNames: { [OLD]: 'tp/src/main.go' },
            },
        });
        await instance.moveFile(OLD, NEW, 'tp/src/app.go');
        await instance.enqueue(sealed(0, { documentId: NEW }));
        assert.deepEqual(calls.map((c) => c.method + ' ' + c.url.split('/api/')[1]),
            ['POST documents/engine-1/metrics', 'PUT documents/engine-1']);
        assert.deepEqual(calls[1].body, { name: 'tp/src/app.go' });
    });

    await t.test('a folder carries every file below it, and no other', async () => {
        const { instance, store } = engine({
            token: null,
            stored: {
                engineIds: { 'vscode:abcd:src/a.go': 'e-a', 'vscode:abcd:src/in/b.go': 'e-b', 'vscode:abcd:srcs/c.go': 'e-c' },
            },
        });
        await instance.moveFile('vscode:abcd:src', 'vscode:abcd:lib', 'tp/lib');
        assert.deepEqual(store.get('engineIds'),
            { 'vscode:abcd:lib/a.go': 'e-a', 'vscode:abcd:lib/in/b.go': 'e-b', 'vscode:abcd:srcs/c.go': 'e-c' });
    });

    // The first document of a workspace: the drain read `syncedNames` before there was one,
    // and the rename pass that closes it asked for the name the document had just been given.
    await t.test('a document just created is not renamed to the name it was created under', async () => {
        const { instance, store, calls } = engine({ stored: { names: { [OLD]: 'tp/src/main.go' } } });
        await instance.enqueue({ ...sealed(0, { documentId: OLD }), documentName: 'tp/src/main.go' });
        assert.deepEqual(calls.map((c) => c.method + ' ' + c.url.split('/api/')[1]),
            ['POST documents', 'POST documents/engine-1/metrics']);
        assert.deepEqual(store.get('syncedNames'), { [OLD]: 'tp/src/main.go' });
        assert.equal(store.get('status').state, 'synced');
    });

    // The read of a document serves public ones, so a token that died is answered 404 there,
    // as a stranger would be. Taken at its word, it unlinked the file, and the next pairing
    // opened a second document for it.
    await t.test('a 404 from a token that died forgets nothing; a 404 from a living one does', async () => {
        const asked = (me) => {
            const made = engine({ stored: { engineIds: { [OLD]: 'engine-1' } } });
            const fetch = made.instance.fetch;
            made.instance.fetch = (url, init) => fetch(url, init).then((res) => {
                if (url.endsWith('/api/documents/engine-1')) return json({ error: 'not found' }, { status: 404 });
                if (url.endsWith('/api/auth/me') && me !== 200) return json({ error: 'invalid token' }, { status: me });
                return res;
            });
            return made;
        };

        const dead = asked(401);
        await assert.rejects(() => dead.instance.fileInfo(OLD), (err) => err.status === 401);
        assert.deepEqual(dead.store.get('engineIds'), { [OLD]: 'engine-1' });
        assert.deepEqual(dead.calls.map((c) => c.method + ' ' + c.url.split('/api/')[1]),
            ['GET documents/engine-1', 'GET auth/me']);

        const alive = asked(200);
        assert.deepEqual(await alive.instance.fileInfo(OLD), { engineId: null, file: null });
        assert.deepEqual(alive.store.get('engineIds'), {});
    });

    await t.test('a file never sent is created under its new name', async () => {
        const { instance, calls } = engine({ token: null, stored: { queue: [sealed(0, { documentId: OLD })] } });
        await instance.moveFile(OLD, NEW, 'tp/src/app.go');
        instance.secrets.set('token', 'api-token');
        await instance.drain();
        assert.deepEqual(calls[0].body, { name: 'tp/src/app.go' });
    });
});

test('the account belongs to every window, the queue to one', async (t) => {
    await t.test('a sign-out in another window empties what this workspace was holding', async () => {
        const shared = fakeStore({ signedIn: true });
        const here = engine({ shared, stored: { queue: [sealed(0)], engineIds: { 'vscode:abcd:src/main.go': 'engine-1' } } });
        const there = engine({ shared, stored: {} });
        await there.instance.logout();
        assert.equal(here.instance.pending(), 0, 'read as empty at once');
        assert.deepEqual(here.instance.state().engineIds, {});
        // The next account pairs, in either window: nothing of the last one leaves under it.
        here.secrets.set('token', 'next-token');
        await here.instance.drain();
        assert.equal(here.calls.filter((c) => c.url.endsWith('/metrics')).length, 0);
        assert.equal(here.local.get('queue'), undefined);
    });

    await t.test('two windows never write each other\'s queue', async () => {
        const shared = fakeStore({});
        const one = engine({ shared, token: null });
        const two = engine({ shared, token: null });
        await one.instance.enqueue(sealed(0));
        await two.instance.enqueue(sealed(0, { documentId: 'vscode:ffff:b.go' }));
        assert.equal(one.instance.pending(), 1);
        assert.equal(two.instance.pending(), 1);
        assert.equal(shared.get('queue'), undefined, 'nothing of a queue in what the windows share');
    });

    await t.test('the same address on another engine is another account', async () => {
        const { instance, store } = engine({
            stored: { config: { engineUrl: 'https://old.example.fr', email: 'a@b.fr' }, queue: [sealed(0)] },
        });
        await instance.adoptToken('https://engine.test', grant('new-token'));
        assert.equal(store.get('queue'), undefined);
    });
});

test('signing out says whether the token is dead', async (t) => {
    const page = (status) => ({ ...json(null, { status }), headers: { get: () => 'text/html' } });
    const refusal = (status) => () => json({ error: 'no' }, { status });
    // `logout` answers the token presented, `deleted` its revocation by identifier on an older
    // engine, and `check` the /me that then tries it.
    const signOut = async ({ logout = older, deleted = () => assert.fail('by its identifier'), check = refusal(401), token = 'api-token', tokenId = 'tok-1' }) => {
        const made = engine({ token, stored: { config: { tokenId } } });
        const fetch = made.instance.fetch;
        made.instance.fetch = async (url, init) => {
            const usual = await fetch(url, init);
            if (url.endsWith('/api/auth/logout')) return logout();
            if (init.method === 'DELETE') return deleted();
            return url.endsWith('/api/auth/me') ? check() : usual;
        };
        return { revoked: await made.instance.logout(), ...made };
    };
    const older = () => json({ code: 'agent_scope_forbidden', error: 'no' }, { status: 403 });
    const dead = () => Promise.reject(new Error('fetch failed'));

    await t.test('the token itself is presented, and the 204 is the answer', async () => {
        const { revoked, calls, store } = await signOut({ logout: () => answer(204), tokenId: '' });
        assert.equal(revoked, true);
        assert.deepEqual(calls.map((c) => [c.method, c.url, c.raw, c.headers['Authorization']]),
            [['POST', 'https://monespace.certimens.fr/api/auth/logout', undefined, 'Bearer api-token']]);
        assert.equal(store.get('telemetry'), undefined);
    });
    await t.test('anything but that 204 may leave it alive', async () => {
        for (const logout of [refusal(401), refusal(403), refusal(429), refusal(503), dead, () => page(200), () => page(403), () => json({}), () => ({ ...json(null), headers: { get: () => 'text/plain' } })]) {
            const { revoked, calls } = await signOut({ logout });
            assert.equal(revoked, false);
            assert.equal(calls.length, 1, 'and nothing else is tried');
        }
        assert.deepEqual((await signOut({ logout: refusal(503) })).store.get('telemetry'), { 'error.engine': 1 });
    });

    // An engine that does not open that route to an agent: by the identifier, then checked.
    await t.test('an older engine: by its identifier, and no longer accepted', async () => {
        const { revoked, calls, store } = await signOut({ deleted: () => answer(204) });
        assert.equal(revoked, true);
        assert.equal(calls.filter((c) => c.method === 'DELETE')[0].url, 'https://monespace.certimens.fr/api/auth/tokens/tok-1');
        assert.equal(store.get('telemetry'), undefined, 'the refusals asked for are not errors');
        assert.equal((await signOut({ deleted: refusal(401) })).revoked, true);
        assert.equal((await signOut({ deleted: refusal(404) })).revoked, true);
    });
    await t.test('an older engine that failed, or a page in its place, proves nothing', async () => {
        for (const deleted of [refusal(503), dead, () => page(200), () => page(401), () => page(404)]) {
            assert.equal((await signOut({ deleted })).revoked, false);
        }
        assert.equal((await signOut({ deleted: () => answer(204), check: () => page(401) })).revoked, false);
    });
    await t.test('an older engine revoked another agent\'s token: this one still opens the account', async () => {
        for (const deleted of [() => answer(204), refusal(404)]) {
            assert.equal((await signOut({ deleted, check: () => json({ email: 'a@b.fr' }) })).revoked, false);
        }
    });
    // The identifier may have been another agent's: the 204 says a token died, not which.
    await t.test('an older engine confirmed, then no answer to the check: not revoked', async () => {
        for (const check of [dead, refusal(503), refusal(429), refusal(403)]) {
            assert.equal((await signOut({ deleted: () => answer(204), check })).revoked, false);
        }
    });
    await t.test('an older engine and no identifier: the newest of the list is not taken for it', async () => {
        const { revoked, calls } = await signOut({ tokenId: '' });
        assert.equal(revoked, false);
        assert.equal(calls.length, 1);
    });
    await t.test('no token left on this machine: nothing was sent, nothing is claimed', async () => {
        const { revoked, calls, store } = await signOut({ token: null });
        assert.equal(revoked, false);
        assert.deepEqual(calls, []);
        assert.equal(store.get('config').tokenId, undefined, 'and the sign-out is done all the same');
    });
});

// What is left on the machine once an account has signed out, against a list of what may be: a key
// added one day is either cleared with the account or named here, on purpose.
test('nothing of an account outlives its sign-out', async () => {
    const { FileQueue, QUEUE_FILE } = require('../src/queue-file.js');
    const { mkdtemp, rm, readFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const KEPT = ['accountEpoch', 'config', 'paused', 'seenVersion', 'signedIn', 'telemetry', 'telemetryAt', 'telemetryFaults', 'telemetryVersion'];
    const dir = await mkdtemp(join(tmpdir(), 'certimens-signout-'));
    try {
        const shared = fakeStore({ paused: true, seenVersion: '1.4.1' });
        const { instance, local, secrets } = engine({ shared, token: null, queue: new FileQueue(dir), me: () => json({ id: 'u-1', email: 'a@b.fr', display_name: 'A B', language: 'en' }) });
        instance.noteStart();
        await instance.adoptToken('https://engine.test', grant('api-token'));
        await instance.enqueue(sealed(0));
        await instance.noteName('vscode:abcd:src/main.go', 'tp/main.go');
        await instance.fileInfo('vscode:abcd:src/main.go');
        secrets.delete('token');
        await instance.enqueue(sealed(1));
        secrets.set('token', 'api-token');
        await shared.set('paused', true);
        instance.countRuntime(new TypeError('x'));
        await instance.logout();

        assert.deepEqual([...shared.map.keys()].filter((key) => !KEPT.includes(key)), []);
        assert.deepEqual(Object.keys(shared.get('config')).sort(), ['engineUrl', 'language']);
        assert.equal(shared.get('paused'), false);
        assert.equal(shared.get('signedIn'), false);
        assert.deepEqual([...local.map.keys()].sort(), ['epoch', 'status']);
        assert.deepEqual(local.get('status'), { state: 'unconfigured' });
        assert.deepEqual([...secrets.keys()], []);
        assert.equal(await readFile(join(dir, QUEUE_FILE), 'utf8'), '');
        assert.equal(instance.receivedBy('vscode:abcd:src/main.go'), null);
    } finally {
        await rm(dir, { recursive: true, force: true });
        setLanguage('fr');
    }
});

// One account after another on the same editor (SECURITY.md, the fifth promise): what the first
// measured never leaves under the second's token, whatever was under way when it changed.
test('an account that takes over receives nothing of the one before', async (t) => {
    const bearer = (call) => call.headers['Authorization'];
    const other = () => json({ id: 'u-2', email: 'b@b.fr', language: 'fr' });
    const OTHER_FILE = 'vscode:abcd:src/secret.go';

    for (const [name, change] of [
        ['pairs over the first', async (there) => { await there.adoptToken('https://engine.test', grant('tok-b')); }],
        ['pairs after a sign-out', async (there) => { await there.logout(); await there.adoptToken('https://engine.test', grant('tok-b')); }],
    ]) {
        await t.test(`in another window, during a drain: the second ${name}`, async () => {
            const shared = fakeStore({ signedIn: true, config: { engineUrl: 'https://engine.test', email: 'a@b.fr', tokenId: 'tok-a' } });
            const there = engine({ shared, me: other });
            const here = engine({
                shared,
                stored: { queue: [sealed(0), sealed(0, { documentId: OTHER_FILE }), sealed(1, { documentId: OTHER_FILE })] },
                metrics: async () => {
                    await change(there.instance);
                    here.secrets.set('token', 'tok-b'); // the secret store is one for every window
                    return json(null);
                },
            });
            await here.instance.drain();
            assert.deepEqual(new Set(here.calls.map(bearer)), new Set(['Bearer api-token']));
            assert.equal(metricsOf(here.calls).length, 1);
            await here.instance.drain();
            assert.equal(metricsOf(here.calls).length, 1, 'nor at the next turn');
            assert.equal(here.local.get('queue'), undefined);
            assert.equal(here.local.get('engineIds'), undefined);
        });
    }

    await t.test('the account changed between the reading of the token and the request', async () => {
        const { instance, calls, store } = engine({ stored: { queue: [sealed(0)] } });
        const get = instance.secrets.get;
        let reads = 0;
        instance.secrets.get = async (key) => {
            // The first reading asks whether anybody is signed in at all.
            if (++reads === 2) await store.set('accountEpoch', 1);
            return get(key);
        };
        await instance.drain();
        assert.deepEqual(calls, []);
    });

    await t.test('the account changed between two requests of a drain', async () => {
        const { instance, calls, store, local } = engine({ stored: { queue: [sealed(0), sealed(0, { documentId: OTHER_FILE })] } });
        const set = local.set;
        local.set = async (key, value) => {
            // The cursor written once the first window has gone.
            if (key === 'queueSent' && value === 1) await store.set('accountEpoch', 1);
            return set(key, value);
        };
        await instance.drain();
        assert.equal(calls.filter((c) => c.url.endsWith('/api/documents')).length, 1, 'no document for the second file');
        assert.equal(metricsOf(calls).length, 1);
    });

    await t.test('a token never goes to the engine of the account before', async () => {
        const { instance, calls, store } = engine({ stored: { config: { engineUrl: 'https://old.example.fr' } } });
        const get = instance.secrets.get;
        instance.secrets.get = async (key) => {
            await store.set('config', { engineUrl: 'https://engine.test' });
            return get(key);
        };
        await assert.rejects(instance.api('GET', '/api/assignments'), { code: 'account_changed' });
        assert.deepEqual(calls, []);
    });

    await t.test('a window sealed while the other account was signing in is not queued for it', async () => {
        const { instance } = engine({ token: null, stored: { signedIn: true, config: { engineUrl: 'https://engine.test', email: 'a@b.fr' } } });
        instance.withLock(() => instance.clearAccountState());
        await instance.enqueue(sealed(0));
        assert.equal(instance.pending(), 0);
    });

    await t.test('what is being measured is sealed and sent under the first one\'s token', async () => {
        const made = engine({ me: other, stored: { signedIn: true, paused: true, config: { engineUrl: 'https://engine.test', email: 'a@b.fr', tokenId: 'tok-a' } } });
        made.instance.endSessions = () => { void made.instance.enqueue(sealed(0)); };
        await made.instance.adoptToken('https://engine.test', grant('tok-b'));
        assert.deepEqual(metricsOf(made.calls).map(bearer), ['Bearer api-token']);
        assert.equal(made.store.get('paused'), false, 'the suspension was the first one\'s choice');
        assert.equal(made.store.get('accountEpoch'), 1);
    });

    await t.test('the same account pairing again keeps its queue, its suspension and its sessions', async () => {
        for (const held of [{ email: 'a@b.fr' }, { email: 'old@b.fr', accountId: 'u-1' }]) {
            const made = engine({
                me: () => json({ id: 'u-1', email: 'a@b.fr', language: 'fr' }),
                stored: { signedIn: true, paused: true, queue: [sealed(0)], config: { engineUrl: 'https://engine.test', tokenId: 'tok-a', ...held } },
            });
            made.instance.endSessions = () => assert.fail('nothing ends');
            await made.instance.adoptToken('https://engine.test', grant('tok-b'));
            assert.equal(made.store.get('queue').length, 1);
            assert.equal(made.store.get('paused'), true);
            assert.equal(made.store.get('accountEpoch'), undefined);
        }
    });

    await t.test('an account without an e-mail is not taken for another one', async () => {
        for (const [held, next] of [['a@b.fr', undefined], ['', 'b@b.fr'], ['', undefined]]) {
            const made = engine({
                me: () => json({ email: next, language: 'fr' }), metrics: () => json({}, { status: 503 }),
                stored: { signedIn: true, queue: [sealed(0)], engineIds: { x: 'engine-9' }, config: { engineUrl: 'https://engine.test', email: held, tokenId: 'tok-a' } },
            });
            await made.instance.adoptToken('https://engine.test', grant('tok-b'));
            assert.equal(made.store.get('queue'), undefined, `${held} then ${next}`);
            assert.equal(made.store.get('engineIds'), undefined);
        }
    });

    await t.test('a suspension chosen with nobody signed in is kept by the first pairing', async () => {
        const { instance, store } = engine({ token: null, stored: { paused: true } });
        await instance.adoptToken('https://engine.test', grant('api-token'));
        assert.equal(store.get('paused'), true);
    });
});

test('a pairing nobody waits for any more signs nobody in', async (t) => {
    await t.test('its token is given back, and what was held stays', async () => {
        const { instance, calls, secrets, store } = engine({ token: null });
        assert.equal(await instance.adoptToken('https://engine.test', grant('api-token'), () => false), null);
        assert.equal(secrets.get('token'), undefined);
        assert.equal(store.get('signedIn'), undefined);
        assert.deepEqual(calls.slice(-1).map((c) => [c.url, c.headers['Authorization']]),
            [['https://engine.test/api/auth/logout', 'Bearer api-token']]);
    });
    await t.test('on an older engine it is found as the newest, unless its identifier is known', async () => {
        for (const [known, list, id] of [['', 1, 'tok-1'], ['tok-own', 0, 'tok-own']]) {
            const { instance, calls } = engine({ token: null });
            const fetch = instance.fetch;
            instance.fetch = (url, init) => {
                const usual = fetch(url, init);
                return url.endsWith('/logout') ? Promise.resolve(json({ code: 'agent_scope_forbidden' }, { status: 403 })) : usual;
            };
            await instance.revoke('https://engine.test', 'api-token', known, { fresh: true });
            assert.equal(calls.filter((c) => c.url.endsWith('/api/auth/tokens')).length, list);
            assert.equal(calls.find((c) => c.method === 'DELETE').url, `https://engine.test/api/auth/tokens/${id}`);
        }
    });
    await t.test('and a failure to give it back is nobody\'s to handle', async () => {
        assert.equal(await engine({ down: true }).instance.revoke('https://engine.test', 'api-token', '', { fresh: true }), false);
        assert.equal(await engine().instance.revoke('http://public.example.fr', 'api-token', ''), false);
    });
});

test('the ids a pairing gives are the ones kept', async (t) => {
    const pairing = { engineUrl: 'https://engine.test', deviceCode: 'd', interval: 5000 };
    const handed = async (body) => {
        const { instance } = engine();
        instance.fetch = () => Promise.resolve(json(body));
        return instance.pollPairing(pairing);
    };
    await t.test('read from the answer, and done without on an older engine', async () => {
        assert.deepEqual(await handed({ token: 'x', token_id: 'tok-own', user_id: 'u-1' }), { token: 'x', tokenId: 'tok-own', userId: 'u-1' });
        assert.deepEqual(await handed({ token: 'x' }), { token: 'x', tokenId: '', userId: '' });
        assert.deepEqual(await handed({ token: 'x', token_id: '../me', user_id: 7 }), { token: 'x', tokenId: '', userId: '' });
        assert.equal(await handed({}), null);
    });
    await t.test('its own token, and its expiry, not the newest of the list', async () => {
        const { instance, store } = engine({ token: null });
        const fetch = instance.fetch;
        instance.fetch = (url, init) => (url.endsWith('/api/auth/tokens')
            ? Promise.resolve(json([{ id: 'tok-newer', expires_at: '2027-09-01T00:00:00Z' }, { id: 'tok-own', expires_at: '2027-06-01T00:00:00Z' }]))
            : fetch(url, init));
        await instance.adoptToken('https://engine.test', grant('x', { tokenId: 'tok-own', userId: 'u-1' }));
        const { tokenId, tokenExpiresAt, accountId } = store.get('config');
        assert.deepEqual([tokenId, tokenExpiresAt, accountId], ['tok-own', '2027-06-01T00:00:00.000Z', 'u-1']);
    });
    await t.test('the account is compared by its id, whatever the e-mail says', async () => {
        for (const [userId, waiting] of [['u-1', 1], ['u-2', 0]]) {
            const { instance } = engine({
                metrics: () => json({}, { status: 503 }),
                stored: { signedIn: true, queue: [sealed(0)], config: { engineUrl: 'https://engine.test', accountId: 'u-1', email: userId === 'u-1' ? 'old@b.fr' : 'a@b.fr' } },
            });
            await instance.adoptToken('https://engine.test', grant('x', { userId }));
            assert.equal(instance.pending(), waiting, userId);
        }
    });
});

test('one document the engine refuses does not hold the others', async (t) => {
    const REFUSED = 'vscode:abcd:src/refused.go';
    const refused = (seq) => ({ ...sealed(seq, { documentId: REFUSED }), documentName: 'refused.go' });
    // Refuses to create `refused.go`, for as long as `status` says so.
    const refusing = (options) => {
        const made = engine(options);
        const fetch = made.instance.fetch;
        made.status = 403;
        made.instance.fetch = (url, init) => {
            const usual = fetch(url, init);
            const create = init.method === 'POST' && url.endsWith('/api/documents') && JSON.parse(init.body).name === 'refused.go';
            return create && made.status ? Promise.resolve(json({ code: 'nope', error: 'no' }, { status: made.status })) : usual;
        };
        made.asked = () => made.calls.filter((c) => c.body && c.body.name === 'refused.go').length;
        return made;
    };

    await t.test('the others leave, its own windows wait in their order', async () => {
        const made = refusing({ stored: { queue: [refused(0), sealed(0), refused(1), sealed(1)] } });
        await made.instance.drain();
        assert.deepEqual(metricsOf(made.calls).map((c) => c.body.windows[0].seq), [0, 1]);
        assert.deepEqual(made.instance.waiting().map((item) => [item.documentId, item.window.seq]), [[REFUSED, 0], [REFUSED, 1]]);
        assert.equal(made.store.get('status').state, 'offline');
        assert.equal(made.store.get('status').reached, true);
    });

    await t.test('it is not asked for at every window; somebody asking, or the delay, does', async () => {
        let now = Date.parse('2026-12-01T10:00:00Z');
        const made = refusing({ now: () => now, stored: { queue: [refused(0)] } });
        await made.instance.drain();
        await made.instance.enqueue(sealed(0));
        await made.instance.enqueue(refused(1));
        await made.instance.enqueue(sealed(1));
        assert.equal(made.asked(), 1);
        assert.equal(metricsOf(made.calls).length, 2);
        await made.instance.drain({ force: true });
        assert.equal(made.asked(), 2);
        made.status = 0;
        now += 15 * 60 * 1000;
        await made.instance.drain();
        assert.equal(made.instance.pending(), 0);
        assert.equal(made.store.get('status').state, 'synced');
    });

    await t.test('nor does one that takes no more measurements', async () => {
        const made = engine({
            stored: { queue: [refused(0), sealed(0)], engineIds: { [REFUSED]: 'engine-r', 'vscode:abcd:src/main.go': 'engine-1' } },
        });
        const fetch = made.instance.fetch;
        made.instance.fetch = (url, init) => (url.includes('engine-r/metrics') ? Promise.resolve(json({ error: 'no' }, { status: 403 })) : fetch(url, init));
        await made.instance.drain();
        assert.equal(metricsOf(made.calls).length, 1);
        assert.deepEqual(made.instance.waiting().map((item) => item.documentId), [REFUSED]);
    });

    await t.test('an engine that fails, limits, or is not the one answering stops everything, as before', async () => {
        for (const status of [500, 429, 401]) {
            const made = refusing({ stored: { queue: [refused(0), sealed(0)] } });
            made.status = status;
            await made.instance.drain();
            assert.equal(metricsOf(made.calls).length, 0, String(status));
            assert.equal(made.instance.pending(), 2);
        }
    });

    await t.test('an identifier that is no identifier never becomes a route', async () => {
        const { instance, calls } = engine({ stored: { queue: [sealed(0)] } });
        instance.fetch = (url, init) => { calls.push({ url, ...init }); return Promise.resolve(json({ id: '../auth/me' })); };
        await instance.drain();
        assert.equal(calls.length, 1);
        assert.equal(instance.pending(), 1);
    });
});

test('no call follows a redirection', async () => {
    const { instance } = engine({ stored: { queue: [sealed(0)], telemetry: { started: 1 } } });
    const fetch = instance.fetch;
    const modes = new Map();
    instance.fetch = (url, init) => {
        modes.set(`${init.method} ${new URL(url).pathname}`, init.redirect);
        return fetch(url, init);
    };
    await instance.startPairing('https://engine.test');
    await instance.drain();
    await instance.uploadDocument('vscode:abcd:src/main.go', 'package main');
    await instance.reportTelemetry();
    assert.equal(modes.size, 5);
    assert.deepEqual(new Set(modes.values()), new Set(['error']));
});

// The one path that carries what the student wrote (certimens.submit).
test('a copy handed in goes to the configured engine, and leaves no trace elsewhere', async () => {
    const TEXT = 'package secretMatter';
    const { instance, calls, store } = engine({ stored: { config: { engineUrl: 'https://school.example.fr' }, engineIds: { f: 'engine-1' } } });
    const said = [];
    const real = { log: console.log, warn: console.warn, error: console.error };
    for (const name of Object.keys(real)) console[name] = (...args) => said.push(args.join(' '));
    try {
        await instance.uploadDocument('f', TEXT);
        instance.fetch = () => Promise.reject(new Error('fetch failed: ' + TEXT));
        await assert.rejects(instance.uploadDocument('f', TEXT), (err) => !err.message.includes('secretMatter'));
        await assert.rejects(instance.uploadDocument('f', 'x'.repeat(19 * 1024 * 1024)), { status: 413 });
    } finally {
        Object.assign(console, real);
    }
    assert.deepEqual(calls.map((c) => [c.method, c.url]), [['PUT', 'https://school.example.fr/api/documents/engine-1']]);
    assert.equal(Buffer.from(calls[0].body.document, 'base64').toString(), TEXT);
    const kept = said.join() + JSON.stringify([...store.map]);
    assert.ok(!kept.includes('secretMatter') && !kept.includes(Buffer.from(TEXT).toString('base64')));
});

test('what the engine says of a pairing is clamped before it paces a loop', async () => {
    const { instance } = engine();
    const fetch = instance.fetch;
    instance.fetch = (url, init) => (url.endsWith('/api/auth/device')
        ? Promise.resolve(json({ device_code: 'd', user_code: 'C', verification_uri: 'https://engine.test/device', expires_in: 1e9, interval: 0.001 }))
        : fetch(url, init));
    const before = Date.now();
    const pairing = await instance.startPairing('https://engine.test');
    assert.equal(pairing.interval, 1000);
    assert.ok(pairing.expiresAt - before <= 1800 * 1000 + 1000);
});

// The engine keeps one living document per name and per account. A document created from a
// sealed window is created with nobody watching, so a name already taken is not a refusal to
// pass on: it is a name to change.
test('a document whose name is taken is created under a free one', async (t) => {
    const taken = (instance, answers) => {
        const fetch = instance.fetch;
        instance.fetch = (url, init) => {
            if (init.method !== 'POST' || !url.endsWith('/api/documents')) return fetch(url, init);
            return fetch(url, init).then((created) => answers.shift() || created);
        };
    };
    const nameTaken = () => json({ error: 'taken', code: 'document_name_taken' }, { status: 409 });

    await t.test('the window leaves, to a document named after the file and the instant', async () => {
        const { instance, calls } = engine({ now: () => new Date(2026, 10, 25, 14, 32, 7).getTime() });
        taken(instance, [nameTaken()]);
        await instance.enqueue(sealed(0));
        const created = calls.filter((c) => c.url.endsWith('/api/documents')).map((c) => c.body.name);
        assert.deepEqual(created, ['src/main.go', 'src/main.go (2026-11-25 14.32.07)']);
        assert.equal(calls.filter((c) => c.url.endsWith('/metrics')).length, 1);
        assert.equal(instance.pending(), 0);
    });

    await t.test('a creation the engine refuses keeps the window: it is not the window that was refused', async () => {
        const { instance, store } = engine();
        taken(instance, [nameTaken(), nameTaken()]);
        await instance.enqueue(sealed(0));
        assert.equal(instance.pending(), 1);
        assert.equal(store.get('status').state, 'offline');
        assert.equal(store.get('status').reached, true);
    });

    await t.test('a name longer than the engine takes is cut, not refused', async () => {
        const { instance, calls } = engine();
        await instance.enqueue({ ...sealed(0), documentName: 'x'.repeat(400) });
        assert.equal(calls[0].body.name.length, 255);
    });
});

// The queue in its file (src/queue-file.js), as the host hands it over when a folder is open:
// the same client, the same invariants, and a restart in between.
test('the queue kept in a file under the workspace storage', async (t) => {
    const { FileQueue } = require('../src/queue-file.js');
    const { mkdtemp, rm, readFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const folder = async () => {
        const dir = await mkdtemp(join(tmpdir(), 'certimens-engine-'));
        t.after(() => rm(dir, { recursive: true, force: true }));
        return dir;
    };
    const waiting = (dir) => new FileQueue(dir).load();

    await t.test('a catch-up cut in two resumes at the cursor after a restart', async () => {
        const dir = await folder();
        let sent = 0;
        const first = engine({
            queue: new FileQueue(dir), token: null,
            metrics: () => (++sent === 3 ? Promise.reject(new Error('fetch failed')) : json(null)),
        });
        for (const seq of [0, 1, 2, 3]) await first.instance.enqueue(sealed(seq));
        assert.equal(first.instance.pending(), 4);
        first.secrets.set('token', 'api-token');
        await first.instance.drain();
        assert.equal(first.instance.pending(), 2, 'two went, the third met no network');

        // The editor restarts: a new client, the same workspace state and the same folder.
        const second = engine({ queue: new FileQueue(dir), stored: Object.fromEntries(first.store.map) });
        await second.instance.drain();
        assert.deepEqual(metricsOf(second.calls).map((call) => call.body.windows[0].seq), [2, 3],
            'what had gone does not go again');
        assert.deepEqual(await waiting(dir), []);
        assert.equal(await readFile(join(dir, 'queue.jsonl'), 'utf8'), '', 'emptied once everything has left');
        assert.equal(second.store.get('queue'), undefined, 'nothing of the queue in the workspace state');
    });

    await t.test('a window is appended, not the queue rewritten', async () => {
        const dir = await folder();
        const file = new FileQueue(dir);
        const writes = [];
        for (const name of ['append', 'advance', 'rewrite', 'clear']) {
            const real = file[name].bind(file);
            file[name] = (...args) => {
                writes.push(name);
                return real(...args);
            };
        }
        const { instance } = engine({ queue: file, token: null });
        for (let seq = 0; seq < 200; seq++) await instance.enqueue(sealed(seq));
        assert.deepEqual(new Set(writes), new Set(['append']));
        assert.equal(writes.length, 200);
        assert.equal(instance.pending(), 200);
    });

    await t.test('`offline` is stamped in the file at the moment of queueing', async () => {
        const dir = await folder();
        const { instance } = engine({ queue: new FileQueue(dir), stored: { status: { state: 'offline' } }, down: true });
        await instance.enqueue(sealed(0));
        assert.deepEqual((await waiting(dir)).map((item) => item.offline), [true]);
    });

    await t.test('a full queue gives up its oldest, counts it, and is compacted', async () => {
        const dir = await folder();
        const full = new FileQueue(dir);
        await full.load();
        await full.rewrite(Array.from({ length: 5000 }, (_, seq) => sealed(seq)));
        const { instance, store } = engine({ queue: new FileQueue(dir), token: null });
        await instance.enqueue(sealed(5000));
        const left = await waiting(dir);
        assert.equal(left.length, 5000);
        assert.deepEqual([left[0].window.seq, left.at(-1).window.seq], [1, 5000]);
        assert.deepEqual(store.get('telemetry'), { 'queue.dropped': 1 });
    });

    await t.test('a sign-out in another window empties the file too', async () => {
        const dir = await folder();
        const shared = fakeStore({ signedIn: true });
        const here = engine({ shared, queue: new FileQueue(dir), token: null });
        await here.instance.enqueue(sealed(0));
        await here.instance.enqueue(sealed(1));
        const there = engine({ shared, stored: {} });
        await there.instance.logout();
        assert.equal(here.instance.pending(), 0, 'read as empty at once');
        here.secrets.set('token', 'next-token');
        await here.instance.drain();
        assert.equal(metricsOf(here.calls).length, 0, 'nothing of the last account leaves under the next');
        assert.deepEqual(await waiting(dir), []);
    });

    await t.test('and a sign-out here, before the queue was ever read', async () => {
        const dir = await folder();
        const before = new FileQueue(dir);
        await before.load();
        await before.append(sealed(0));
        const { instance } = engine({ queue: new FileQueue(dir) });
        await instance.clearAccountState();
        assert.deepEqual(await waiting(dir), []);
        assert.equal(instance.pending(), 0);
    });

    await t.test('a renamed file renames the windows waiting in the file', async () => {
        const OLD = 'vscode:abcd:src/main.go';
        const NEW = 'vscode:abcd:src/app.go';
        const dir = await folder();
        const { instance } = engine({ queue: new FileQueue(dir), token: null });
        await instance.enqueue(sealed(0, { documentId: OLD }));
        await instance.enqueue(sealed(1, { documentId: 'vscode:abcd:src/other.go' }));
        await instance.moveFile(OLD, NEW, 'tp/src/app.go');
        const left = await waiting(dir);
        assert.deepEqual(left.map((item) => item.documentId), [NEW, 'vscode:abcd:src/other.go']);
        assert.equal(left[0].documentName, 'tp/src/app.go');
    });

    await t.test('a queue an earlier build left in the workspace state moves into the file, once', async () => {
        const dir = await folder();
        const { instance, store, calls } = engine({
            queue: new FileQueue(dir), token: null,
            stored: { queue: [sealed(0), sealed(1), sealed(2)], queueSent: 1 },
        });
        await instance.drain();
        assert.equal(instance.pending(), 2);
        assert.deepEqual((await waiting(dir)).map((item) => item.window.seq), [1, 2]);
        assert.equal(store.get('queue'), undefined);
        assert.equal(store.get('queueSent'), undefined);
        instance.secrets.set('token', 'api-token');
        await instance.drain();
        assert.deepEqual(metricsOf(calls).map((call) => call.body.windows[0].seq), [1, 2]);
    });

    // A file locked for one start by another program: what it holds belongs to the account that
    // filled it, whether or not this client could read it.
    const locked = (dir, { clears }) => {
        const file = new FileQueue(dir);
        const busy = () => Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }));
        file.load = busy;
        if (!clears) file.clear = busy;
        return file;
    };
    const quietly = async (fn) => {
        const warn = console.warn;
        console.warn = () => {};
        try {
            await fn();
        } finally {
            console.warn = warn;
        }
    };
    for (const clears of [true, false]) {
        for (const elsewhere of [false, true]) {
            await t.test(`a file unread at this start is emptied by a sign-out${elsewhere ? ' in another window' : ''}, ${clears ? 'at once' : 'at the next start'}`, async () => {
                const dir = await folder();
                const before = new FileQueue(dir);
                await before.load();
                await before.append(sealed(0));
                const shared = fakeStore({ signedIn: true });
                const first = engine({ shared, queue: locked(dir, { clears }), down: true });
                await quietly(async () => {
                    await first.instance.drain();
                    await (elsewhere ? engine({ shared }) : first).instance.logout();
                    await first.instance.enqueue(sealed(5)); // the lock's next turn, and a window of the next account
                });
                assert.equal((await waiting(dir)).length, clears ? 0 : 1);
                assert.equal(first.local.get('queueUncleared', false), !clears);

                const second = engine({ shared, stored: Object.fromEntries(first.local.map), queue: new FileQueue(dir), token: 'tok-b' });
                await second.instance.drain();
                assert.deepEqual(metricsOf(second.calls).map((c) => c.body.windows[0].seq), [5], 'only what the next account measured');
                assert.equal(second.local.get('queueUncleared'), undefined);
            });
        }
    }

    await t.test('a file that can no longer be written stops neither a sign-out nor the next pairing', async () => {
        const dir = await folder();
        const file = new FileQueue(dir);
        const { instance, store, secrets } = engine({ queue: file });
        await instance.loadQueue();
        file.clear = () => Promise.reject(new Error('EACCES'));
        await quietly(async () => {
            await instance.logout();
            await instance.adoptToken('https://engine.test', grant('tok-b'));
        });
        assert.equal(secrets.get('token'), 'tok-b');
        assert.equal(store.get('queueUncleared'), true);
    });

    await t.test('a folder that cannot be written gives way to the workspace state', async () => {
        const broken = { load: () => Promise.reject(new Error('EACCES')) };
        const { instance, store } = engine({ queue: /** @type {any} */ (broken), token: null });
        const warn = console.warn;
        console.warn = () => {};
        try {
            await instance.enqueue(sealed(0));
        } finally {
            console.warn = warn;
        }
        assert.equal(store.get('queue', []).length, 1, 'kept, the slow way');
    });
});

// « Signaler un problème » (docs/moteur.md): a link to the engine's help form, prefilled with a
// block of `key: value` lines. Nothing is sent: what is tested is the link, and above all what it
// must never carry.
test('the « report a problem » link', async (t) => {
    const AT = Date.parse('2026-11-25T14:32:07.481Z');
    const ABOUT = { host: 'VS Code 1.97.0', os: 'linux x64', paused: false };
    const blockOf = (url) => {
        const [base, fragment] = url.split('#');
        const match = /^report\?kind=problem&details=([^&]*)$/.exec(fragment);
        assert.ok(match, `the fragment reads ${fragment}`);
        return { base, block: decodeURIComponent(match[1]) };
    };
    const valuesOf = (block) => Object.fromEntries(block.split('\n').map((line) => {
        const at = line.indexOf(': ');
        return [line.slice(0, at), line.slice(at + 2)];
    }));

    await t.test('the shape: the engine origin, the fragment, the keys in their order', () => {
        const { instance } = engine({ now: () => AT });
        const url = instance.reportUrl(ABOUT);
        assert.equal(REPORT_FRAGMENT, '#report');
        assert.ok(url.startsWith('https://monespace.certimens.fr/#report?kind=problem&details='), url);
        const { block } = blockOf(url);
        assert.deepEqual(block.split('\n').map((line) => line.split(': ')[0]), REPORT_KEYS);
        assert.deepEqual(valuesOf(block), {
            agent: 'vscode/1.4.2',
            host: 'VS Code 1.97.0',
            os: 'linux x64',
            language: 'fr',
            engine: 'https://monespace.certimens.fr',
            signed_in: 'no',
            paused: 'no',
            status: 'idle',
            queued: '0',
            counters: 'none',
            at: '2026-11-25T14:32:07Z',
        });
    });

    await t.test('what the editor does not say reads `unknown`, and no line is left out', () => {
        const { instance } = engine({ now: () => AT });
        const values = valuesOf(blockOf(instance.reportUrl({ host: 'a\nb', os: '' })).block);
        assert.deepEqual(Object.keys(values), REPORT_KEYS);
        assert.equal(values.os, 'unknown');
        assert.equal(values.paused, 'unknown');
        assert.equal(values.host, 'a b', 'a line break inside a value would forge a line');
    });

    await t.test('the state, the queue and the counters not yet sent', async () => {
        const { instance, store } = engine({
            now: () => AT,
            stored: {
                signedIn: true,
                status: { state: 'offline', message: 'ECONNREFUSED 10.0.0.1', reached: false },
                telemetry: { 'network.failure': 5, started: 3, 'error.runtime': 0, 'not.a.word': 9 },
            },
        });
        await instance.loadQueue();
        await instance.appendQueue(window_());
        await instance.appendQueue(sealed(1));
        let values = valuesOf(blockOf(instance.reportUrl({ ...ABOUT, paused: true })).block);
        assert.equal(values.signed_in, 'yes');
        assert.equal(values.paused, 'yes');
        assert.equal(values.status, 'offline (unreachable)', 'the state word, never the message');
        assert.equal(values.queued, '2');
        assert.equal(values.counters, 'started=3 network.failure=5', 'in the vocabulary\'s order, words of it only');
        await store.set('status', { state: 'offline', message: 'status 503', reached: true });
        values = valuesOf(blockOf(instance.reportUrl(ABOUT)).block);
        assert.equal(values.status, 'offline (reached)');
    });

    await t.test('never the token, the e-mail, a name, a file or a project', async () => {
        const { instance } = engine({
            token: 'secret-api-token',
            now: () => AT,
            stored: {
                signedIn: true,
                config: {
                    engineUrl: 'https://user:pass@moteur.univ.fr:8443/certimens/?jeton=x#y',
                    email: 'etudiante@univ.fr', displayName: 'Camille Martin', tokenId: 'tok-42', language: 'fr',
                },
                engineIds: { 'vscode:abcd:src/memoire.go': 'engine-doc-77' },
                names: { 'vscode:abcd:src/memoire.go': 'projet/src/memoire.go' },
                status: { state: 'offline', message: 'projet/src/memoire.go : refusé', reached: true },
            },
        });
        await instance.loadQueue();
        await instance.appendQueue(sealed(0, { documentId: 'vscode:abcd:src/memoire.go' }));
        const url = instance.reportUrl(ABOUT);
        const { base, block } = blockOf(url);
        assert.equal(base, 'https://moteur.univ.fr:8443/', 'the origin, never a path, a query or credentials');
        assert.equal(valuesOf(block).engine, 'https://moteur.univ.fr:8443');
        for (const secret of ['secret-api-token', 'etudiante', 'univ.fr/', 'Camille', 'tok-42', 'memoire', 'engine-doc-77', 'abcd', 'refusé', 'pass', 'jeton', 'certimens/']) {
            assert.ok(!url.includes(secret) && !block.includes(secret), `${secret} is in the link`);
        }
    });

    await t.test('a refused engine is not opened: the link goes to the default one', async () => {
        for (const refused of REFUSED) {
            const { instance } = engine({ now: () => AT, stored: { config: { engineUrl: refused } } });
            const { base } = blockOf(instance.reportUrl(ABOUT));
            assert.equal(base, 'https://monespace.certimens.fr/', refused);
        }
        const { instance } = engine({ now: () => AT, stored: { config: { engineUrl: 'http://192.168.1.5:9000/' } } });
        assert.equal(blockOf(instance.reportUrl(ABOUT)).base, 'http://192.168.1.5:9000/', 'a local engine is kept');
    });

    await t.test('the block stops at 1 500 characters, between two lines', () => {
        const { instance } = engine({ now: () => AT });
        const long = 'x'.repeat(5000);
        const { block } = blockOf(instance.reportUrl({ host: long, os: long, paused: false }));
        assert.ok(block.length <= 1500, String(block.length));
        assert.deepEqual(block.split('\n').map((line) => line.split(': ')[0]), REPORT_KEYS, 'a long value is clipped, no line is lost');
        assert.ok(block.split('\n').every((line) => /^[a-z_]+: \S/.test(line)));
    });
});

// Where our code broke, and nothing else a stack carries: not the message, not the directory the
// extension is installed in (the student's home), not another extension's frames.
test('a fault is our own frames, as bare positions', async (t) => {
    await t.test('Linux and macOS paths', () => {
        const own = '/home/alice/.vscode/extensions/certimens.certimens-1.4.2/src/';
        const stack = [
            'TypeError: Cannot read properties of undefined (reading \'Mon mémoire\')',
            `    ${own}engine.js:1:1 quoted in the message, never read`,
            `    at Engine.reportTelemetry (${own}engine.js:1224:23)`,
            '    at /home/alice/.vscode/extensions/other.ext/out/main.js:10:2',
            '    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)',
            `    at async Agent.flush (${own}extension.js:40:9)`,
            `    at new Queue (${own}queue-file.js:12:3)`,
            `    at ${own}lib/vendor.js:1:1`,
            `    at file://${own}panel.js:7:5`,
        ].join('\n');
        assert.deepEqual(faultOf('TypeError', stack, own), {
            type: 'TypeError',
            frames: ['Engine.reportTelemetry@engine.js:1224:23', 'Agent.flush@extension.js:40:9', 'Queue@queue-file.js:12:3', 'panel.js:7:5'],
        });
    });

    await t.test('Windows paths', () => {
        const own = 'C:\\Users\\alice\\.vscode\\extensions\\certimens\\src\\';
        const stack = `Error: x\n    at Engine.count (${own}engine.js:5:7)\n    at C:\\Users\\alice\\other\\engine.js:1:1`;
        assert.deepEqual(faultOf('Error', stack, own).frames, ['Engine.count@engine.js:5:7']);
    });

    await t.test('a type that is not a name, no stack, at most a dozen frames', () => {
        const own = '/ext/src/';
        assert.equal(faultOf('Cannot read \'Mon mémoire\'', '', own).type, 'Other');
        assert.deepEqual(faultOf('Error', undefined, own).frames, []);
        const stack = 'Error\n' + Array.from({ length: 20 }, (_, i) => `    at f${i} (${own}engine.js:${i + 1}:1)`).join('\n');
        assert.equal(faultOf('Error', stack, own).frames.length, TELEMETRY_MAX_FRAMES);
    });
});

// --- WHAT THE ENGINE SAYS OF THE ACCOUNT, OF ITS OWN LOAD, AND OF WHAT IT RECEIVED ---
// Five rules the five agents hold alike: the token's expiry is kept and announced, an exempt
// account queues nothing, the queue says since when it waits, a `Retry-After` is obeyed within
// bounds, and what the engine received is read from the document it already returns.

// An answer the engine refuses with, carrying the headers given.
function refusal(status, headers = {}, body = { error: 'status ' + status }) {
    return {
        ok: false, status, statusText: 'status ' + status,
        headers: { get: (name) => (name in headers ? headers[name] : name === 'Content-Type' ? 'application/json' : null) },
        json: () => Promise.resolve(body),
    };
}

const NOW = Date.parse('2026-12-10T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

test('a Retry-After is read within bounds, or not at all', async (t) => {
    await t.test('seconds, and an HTTP date, in milliseconds from now', () => {
        assert.equal(retryAfterMs('120', NOW), 120_000);
        assert.equal(retryAfterMs(' 30 ', NOW), 30_000);
        assert.equal(retryAfterMs(new Date(NOW + 90_000).toUTCString(), NOW), 90_000);
    });

    await t.test('clamped: a second at least, fifteen minutes at most', () => {
        assert.equal(RETRY_AFTER_MAX_MS, 15 * 60 * 1000);
        assert.equal(retryAfterMs('0', NOW), 1000);
        assert.equal(retryAfterMs('86400', NOW), RETRY_AFTER_MAX_MS);
        assert.equal(retryAfterMs('999999999999', NOW), RETRY_AFTER_MAX_MS);
        assert.equal(retryAfterMs(new Date(NOW - DAY).toUTCString(), NOW), 1000, 'a date gone by');
        assert.equal(retryAfterMs(new Date(NOW + 365 * DAY).toUTCString(), NOW), RETRY_AFTER_MAX_MS);
    });

    await t.test('anything else is no value', () => {
        for (const value of [null, undefined, '', '  ', '1.5', '-5', '1e3', 'soon', '12 seconds', 120, {}, 'application/json', '2026-12-10T10:00:00Z']) {
            assert.equal(retryAfterMs(value, NOW), null, JSON.stringify(value));
        }
    });
});

test('the queue waits out what the engine asked to wait', async (t) => {
    // An engine that limits, then answers: `limited` says which.
    function limitedEngine({ status = 429, headers = { 'Retry-After': '120' } } = {}) {
        const clock = { now: NOW };
        const state = { limited: true };
        const made = engine({ now: () => clock.now, metrics: () => (state.limited ? refusal(status, headers) : json(null)) });
        return { ...made, clock, state };
    }

    for (const status of [429, 503]) {
        await t.test(`a ${status} with a Retry-After records when to try again`, async () => {
            const { instance } = limitedEngine({ status });
            await instance.enqueue(window_());
            assert.deepEqual(instance.status(), { state: 'offline', message: 'status ' + status, reached: true, retryAt: NOW + 120_000 });
            assert.equal(instance.retryAt(), NOW + 120_000);
            assert.equal(instance.pending(), 1, 'the window waits');
        });
    }

    await t.test('neither the minute loop nor a new window sends before that instant', async () => {
        const { instance, calls, clock } = limitedEngine();
        await instance.enqueue(window_());
        const before = metricsOf(calls).length;
        clock.now += 60_000;
        await instance.tick();
        await instance.enqueue(sealed(1));
        assert.equal(metricsOf(calls).length, before, 'nothing was sent while waiting');
        assert.equal(instance.pending(), 2);
        assert.equal(instance.status().retryAt, NOW + 120_000, 'and the instant has not moved');
    });

    await t.test('past it, the loop sends again and a success clears it', async () => {
        const { instance, calls, clock, state } = limitedEngine();
        await instance.enqueue(window_());
        const before = metricsOf(calls).length;
        clock.now += 120_000;
        state.limited = false;
        await instance.tick();
        assert.ok(metricsOf(calls).length > before);
        assert.deepEqual(instance.status(), { state: 'synced' });
        assert.equal(instance.retryAt(), null);
    });

    await t.test('« send now » does not wait, and changes nothing else of the drain', async () => {
        const { instance, calls, state } = limitedEngine();
        await instance.enqueue(window_());
        const before = metricsOf(calls).length;
        await instance.drain();
        assert.equal(metricsOf(calls).length, before, 'the ordinary drain waits');
        // Asked by a person, still limited: it is tried, and the wait is noted again.
        await instance.drain({ force: true });
        assert.equal(metricsOf(calls).length, before + 1);
        assert.equal(instance.pending(), 1);
        state.limited = false;
        await instance.drain({ force: true });
        assert.equal(instance.pending(), 0);
        assert.equal(instance.status().state, 'synced');
    });

    await t.test('« send now » still sends nothing under a refused token', async () => {
        const { instance, calls } = engine({ token: null });
        await instance.enqueue(window_());
        await instance.drain({ force: true });
        assert.equal(metricsOf(calls).length, 0);
        assert.equal(instance.status().state, 'unconfigured');
    });

    await t.test('a new pairing clears it', async () => {
        const { instance } = limitedEngine();
        await instance.enqueue(window_());
        assert.notEqual(instance.retryAt(), null);
        await instance.adoptToken('https://monespace.certimens.fr', grant('api-token'));
        assert.equal(instance.retryAt(), null);
        assert.equal(instance.status().retryAt, undefined);
    });

    await t.test('no header, an unreadable one, or another refusal: nothing is scheduled', async () => {
        for (const [status, headers] of [[429, {}], [429, { 'Retry-After': 'later' }], [500, { 'Retry-After': '120' }], [403, { 'Retry-After': '120' }]]) {
            const { instance } = limitedEngine({ status, headers });
            await instance.enqueue(window_());
            assert.equal(instance.status().retryAt, undefined, `${status} ${JSON.stringify(headers)}`);
            assert.equal(instance.retryAt(), null);
        }
    });

    await t.test('the value is never trusted beyond the clamp, stored or not', async () => {
        const { instance, clock } = limitedEngine({ headers: { 'Retry-After': '86400' } });
        await instance.enqueue(window_());
        assert.equal(instance.status().retryAt, NOW + RETRY_AFTER_MAX_MS);
        // A clock set back an hour: the instant is now further than any wait this client takes.
        clock.now -= 60 * 60 * 1000;
        assert.equal(instance.retryAt(), null);
    });
});

test('a pairing poll waits what a 429 asked for', async (t) => {
    await t.test('that long, once, and the pace after it is unchanged', async () => {
        const { instance } = engine({ token: null });
        const pairing = await instance.startPairing('https://engine.test');
        const interval = pairing.interval;
        instance.fetch = () => Promise.resolve(refusal(429, { 'Retry-After': '42' }, { error: 'too many requests' }));

        assert.equal(await instance.pollPairing(pairing), null);
        assert.equal(pairing.interval, interval);
        assert.equal(pollDelay(pairing), 42_000);
        assert.equal(pollDelay(pairing), interval, 'the next turn is back to the interval');
    });

    await t.test('clamped like any other', async () => {
        const { instance } = engine({ token: null });
        const pairing = await instance.startPairing('https://engine.test');
        instance.fetch = () => Promise.resolve(refusal(429, { 'Retry-After': '999999' }));
        await instance.pollPairing(pairing);
        assert.equal(pollDelay(pairing), RETRY_AFTER_MAX_MS);
    });

    await t.test('without a readable header: five seconds more, as before', async () => {
        const { instance } = engine({ token: null });
        const pairing = await instance.startPairing('https://engine.test');
        const interval = pairing.interval;
        instance.fetch = () => Promise.resolve(refusal(429, { 'Retry-After': 'soon' }));
        await instance.pollPairing(pairing);
        assert.equal(pairing.interval, interval + 5000);
        assert.equal(pollDelay(pairing), interval + 5000);
    });
});

// An engine whose `/me` and `/tokens` the test writes.
function accountEngine({ me = {}, tokens = [{ id: 'tok-1' }], stored, now } = {}) {
    const made = engine({ stored, now });
    const account = { me: { email: 'a@b.fr', display_name: 'A B', language: 'fr', role: 'student', ...me }, tokens, file: { id: 'engine-1' }, fileStatus: 200 };
    const calls = [];
    made.instance.fetch = (url, init) => {
        calls.push({ url, method: init.method });
        if (url.endsWith('/api/auth/me')) return Promise.resolve(json(account.me));
        if (url.endsWith('/api/auth/tokens') && init.method === 'GET') return Promise.resolve(json(account.tokens));
        if (url.endsWith('/api/assignments')) return Promise.resolve(json([]));
        if (/\/api\/documents\/[^/]+$/.test(url) && init.method === 'GET') return Promise.resolve(json(account.file, { status: account.fileStatus }));
        return Promise.resolve(json(null));
    };
    return { ...made, calls, account };
}

test('the token\'s expiry is kept beside its id, and announced in time', async (t) => {
    const expires = new Date(NOW + 10 * DAY).toISOString();

    await t.test('adoption keeps the expiry of this very token', async () => {
        const { instance, store } = accountEngine({ tokens: [{ id: 'tok-1', expires_at: expires }, { id: 'tok-0', expires_at: '2020-01-01T00:00:00Z' }] });
        await instance.adoptToken('https://engine.test', grant('api-token'));
        assert.equal(store.get('config').tokenId, 'tok-1');
        assert.equal(store.get('config').tokenExpiresAt, expires);
    });

    await t.test('a token that does not expire, or a list of another shape, is kept as « none »', async () => {
        for (const tokens of [[{ id: 'tok-1' }], [{ id: 'tok-1', expires_at: 'never' }], [{ id: 'tok-1', expires_at: 12 }], [], { id: 'tok-1' }, null]) {
            const { instance, store } = accountEngine({ tokens });
            await instance.adoptToken('https://engine.test', grant('api-token'));
            assert.equal(store.get('config').tokenExpiresAt, '', JSON.stringify(tokens));
        }
    });

    await t.test('fourteen days ahead, counted as dates', () => {
        assert.equal(TOKEN_EXPIRY_WARN_DAYS, 14);
        const at = (iso) => engine({ now: () => NOW, stored: { signedIn: true, config: { tokenId: 'tok-1', tokenExpiresAt: iso } } }).instance.tokenExpiryDays();
        assert.equal(at(new Date(NOW + 10 * DAY).toISOString()), 10);
        assert.equal(at(new Date(NOW + 14 * DAY).toISOString()), 14);
        assert.equal(at(new Date(NOW + 15 * DAY).toISOString()), null, 'not yet');
        assert.equal(at(new Date(NOW + 100 * DAY).toISOString()), null);
        assert.equal(at(new Date(NOW + DAY).toISOString()), 1);
        // A date, not a duration: one minute to midnight and one past it are a day apart.
        const late = new Date(NOW); late.setHours(23, 59, 0, 0);
        const instance = engine({ now: () => late.getTime(), stored: { config: { tokenId: 'tok-1', tokenExpiresAt: new Date(late.getTime() + 2 * 60_000).toISOString() } } }).instance;
        assert.equal(instance.tokenExpiryDays(), 1, 'two minutes away, and tomorrow');
        assert.equal(at(new Date(NOW - 1000).toISOString()), null, 'a dead token is not announced as dying');
        for (const none of ['', undefined, 'bientôt', 42]) assert.equal(at(none), null, String(none));
    });

    await t.test('an installation paired before reads it once, and only once', async () => {
        const { instance, store, calls, account } = accountEngine({
            tokens: [{ id: 'tok-9', expires_at: expires }],
            stored: { signedIn: true, config: { engineUrl: 'https://engine.test', email: 'a@b.fr', tokenId: 'tok-9' } },
        });
        let told = 0;
        instance.onChange(() => told++);
        await instance.readTokenExpiry();
        assert.equal(store.get('config').tokenExpiresAt, expires);
        assert.equal(store.get('config').email, 'a@b.fr', 'the rest of the configuration is kept');
        assert.equal(told, 1, 'the panel redraws');
        account.tokens = [{ id: 'tok-9', expires_at: new Date(NOW + DAY).toISOString() }];
        await instance.readTokenExpiry();
        await instance.readTokenExpiry();
        assert.equal(calls.filter((c) => c.url.endsWith('/api/auth/tokens')).length, 1);
        assert.equal(store.get('config').tokenExpiresAt, expires);
    });

    await t.test('« none » is an answer: it is not asked again, by this start or the next', async () => {
        const stored = { signedIn: true, config: { engineUrl: 'https://engine.test', tokenId: 'tok-9' } };
        const first = accountEngine({ tokens: [{ id: 'tok-9' }], stored });
        await first.instance.readTokenExpiry();
        assert.equal(first.store.get('config').tokenExpiresAt, '');
        const next = accountEngine({ stored: { signedIn: true, config: first.store.get('config') } });
        await next.instance.readTokenExpiry();
        assert.equal(next.calls.length, 0);
    });

    await t.test('an engine that did not answer is asked at the next start, not at every refresh', async () => {
        const { instance, store } = accountEngine({ stored: { signedIn: true, config: { engineUrl: 'https://engine.test', tokenId: 'tok-9' } } });
        let asked = 0;
        instance.fetch = () => { asked++; return Promise.reject(new Error('fetch failed')); };
        await instance.readTokenExpiry();
        await instance.readTokenExpiry();
        assert.equal(asked, 1);
        assert.equal('tokenExpiresAt' in store.get('config'), false);
    });

    await t.test('nothing is asked with nobody signed in, or no token id', async () => {
        for (const stored of [{ signedIn: false, config: { tokenId: 'tok-9' } }, { signedIn: true, config: {} }]) {
            const { instance, calls } = accountEngine({ stored });
            await instance.readTokenExpiry();
            assert.equal(calls.length, 0);
        }
    });

    await t.test('signing out forgets it', async () => {
        const { instance, store } = accountEngine({ tokens: [{ id: 'tok-1', expires_at: expires }], me: { measurement_exempt: true } });
        await instance.adoptToken('https://engine.test', grant('api-token'));
        await instance.logout();
        assert.equal('tokenExpiresAt' in store.get('config'), false);
        assert.equal(instance.exempt(), false);
    });
});

test('an exempt account queues nothing and sends nothing', async (t) => {
    await t.test('adoption keeps what /me says, and only a true is one', async () => {
        for (const [value, exempt] of [[true, true], [false, false], [undefined, false], ['yes', false], [1, false]]) {
            const { instance } = accountEngine({ me: { measurement_exempt: value } });
            await instance.adoptToken('https://engine.test', grant('api-token'));
            assert.equal(instance.exempt(), exempt, String(value));
        }
    });

    await t.test('a sealed window is refused: not queued, not sent', async () => {
        const { instance, calls } = engine({ stored: { config: { exempt: true } } });
        await instance.enqueue(window_());
        assert.equal(instance.pending(), 0);
        assert.deepEqual(calls, []);
    });

    await t.test('the same account, no longer exempt, is measured again', async () => {
        const { instance, calls } = engine({ stored: { config: { exempt: false } } });
        await instance.enqueue(window_());
        assert.equal(metricsOf(calls).length, 1);
    });

    await t.test('it follows every read of /me this client already makes, and asks for none', async () => {
        const { instance, account, calls } = accountEngine({ stored: { signedIn: true, config: { engineUrl: 'https://engine.test', email: 'a@b.fr', tokenExpiresAt: '' } } });
        let told = 0;
        instance.onChange(() => told++);
        account.me.measurement_exempt = true;
        await instance.listAssignments();
        assert.equal(instance.exempt(), true);
        assert.equal(told, 1);
        assert.equal(instance.config().email, 'a@b.fr', 'the rest of the configuration is kept');
        // Said again and unchanged: nothing is written, nobody is told.
        await instance.listAssignments();
        assert.equal(told, 1);
        delete account.me.measurement_exempt;
        await instance.listAssignments();
        assert.equal(instance.exempt(), false, 'it clears itself when /me stops saying so');
        // The loop asks nothing of /me.
        calls.length = 0;
        await instance.tick();
        assert.equal(calls.filter((c) => c.url.endsWith('/api/auth/me')).length, 0);
    });

    await t.test('the /me that tells a dead token from a deleted file is read for it too', async () => {
        const { instance, account } = accountEngine({ stored: { signedIn: true, engineIds: { 'vscode:abcd:a.go': 'engine-1' }, config: { engineUrl: 'https://engine.test' } } });
        account.fileStatus = 404;
        account.me.measurement_exempt = true;
        await instance.fileInfo('vscode:abcd:a.go');
        assert.equal(instance.exempt(), true);
    });
});

test('the queue says since when it waits', async (t) => {
    await t.test('the start of the oldest window still waiting, from the mirror', async () => {
        const { instance } = engine({ down: true });
        assert.equal(instance.oldestWaiting(), null);
        await instance.enqueue(sealed(3));
        await instance.enqueue(sealed(1));
        await instance.enqueue(sealed(2));
        assert.equal(instance.pending(), 3);
        assert.equal(instance.oldestWaiting(), sealed(1).window.at, 'the oldest, wherever it stands');
    });

    await t.test('it follows the cursor as windows leave', async () => {
        const state = { accept: 1 };
        const { instance } = engine({ metrics: () => (state.accept-- > 0 ? json(null) : refusal(500)) });
        await instance.withLock(async () => {
            await instance.reconcile();
            await instance.appendQueue(sealed(0));
            await instance.appendQueue(sealed(1, { session: 'q4Wr1iKnS3bYx0MlU2zA6h' }));
        });
        await instance.drain();
        assert.equal(instance.pending(), 1);
        assert.equal(instance.oldestWaiting(), sealed(1).window.at);
    });

    await t.test('an entry that is no window has no date, and breaks nothing', async () => {
        const { instance } = engine({ token: null });
        await instance.enqueue({ documentId: 'x' });
        assert.equal(instance.pending(), 1);
        assert.equal(instance.oldestWaiting(), null);
    });

    await t.test('the file is not read again for it', async () => {
        const reads = { load: 0 };
        const items = [];
        const queue = {
            load: async () => { reads.load++; return [...items]; },
            append: async (item) => { items.push(item); },
            advance: async () => {}, rewrite: async (next) => { items.splice(0, items.length, ...next); }, clear: async () => { items.length = 0; },
        };
        const { instance } = engine({ queue, down: true });
        await instance.enqueue(sealed(0));
        for (let i = 0; i < 5; i++) instance.oldestWaiting();
        assert.equal(reads.load, 1);
    });
});

test('what the engine received is read from the document it already returns', async (t) => {
    const stored = { signedIn: true, engineIds: { 'vscode:abcd:a.go': 'engine-1' }, config: { engineUrl: 'https://engine.test' } };

    await t.test('the latest valid end of recent_metrics, and the archive', async () => {
        const { instance, account, calls } = accountEngine({ stored });
        account.file = {
            id: 'engine-1', archived_at: '2026-12-01T08:00:00Z',
            recent_metrics: [
                { start: '2026-12-09T10:00:00Z', end: '2026-12-09T10:00:02Z', type: 'window', value: 1 },
                { start: '2026-12-10T09:00:00Z', end: '2026-12-10T09:00:05Z', type: 'window', value: 1 },
                { end: 'not a date' }, { end: 12 }, null, 'x',
            ],
        };
        assert.equal(instance.receivedBy('vscode:abcd:a.go'), null, 'nothing is known before a read');
        await instance.fileInfo('vscode:abcd:a.go');
        assert.deepEqual(instance.receivedBy('vscode:abcd:a.go'), { lastReceived: Date.parse('2026-12-10T09:00:05Z'), archived: true });
        assert.equal(calls.length, 1, 'one read, the one that was already made');
    });

    await t.test('absent, empty or unreadable: no line', async () => {
        for (const file of [{ id: 'e' }, { id: 'e', recent_metrics: [] }, { id: 'e', recent_metrics: 'many' }, { id: 'e', recent_metrics: [{ end: '' }], archived_at: 'yes' }, { id: 'e', archived_at: null }]) {
            const { instance, account } = accountEngine({ stored });
            account.file = file;
            await instance.fileInfo('vscode:abcd:a.go');
            assert.deepEqual(instance.receivedBy('vscode:abcd:a.go'), { lastReceived: null, archived: false }, JSON.stringify(file));
        }
    });

    await t.test('signing out forgets it', async () => {
        const { instance, account } = accountEngine({ stored });
        account.file = { id: 'engine-1', archived_at: '2026-12-01T08:00:00Z' };
        await instance.fileInfo('vscode:abcd:a.go');
        await instance.logout();
        assert.equal(instance.receivedBy('vscode:abcd:a.go'), null);
    });
});

// A 404 is acted on — the document recreated, its mapping forgotten — only when the engine
// itself wrote it. A proxy or a captive portal answering 404 with its own page says nothing of
// the document: recreating on it orphaned the real one and opened a second.
test('a 404 that is not the engine\'s own recreates and forgets nothing', async (t) => {
    const page = (status) => ({ ...json(null, { status }), headers: { get: () => 'text/html' } });
    const ID = 'vscode:abcd:src/main.go';

    await t.test('on a measurement: the document is kept, the window waits', async () => {
        const { instance, calls, store } = engine({
            stored: { queue: [sealed(0)], engineIds: { [ID]: 'engine-kept' } },
            metrics: () => page(404),
        });
        await instance.drain();
        assert.equal(calls.filter((call) => call.url.endsWith('/metrics')).length, 1, 'not sent again');
        assert.equal(calls.filter((call) => call.method === 'POST' && call.url.endsWith('/api/documents')).length, 0, 'no second document');
        assert.equal(store.get('engineIds')[ID], 'engine-kept');
        assert.equal(instance.pending(), 1);
        assert.deepEqual([instance.status().state, instance.status().reached], ['offline', true]);
    });

    await t.test('on a read: thrown as it comes, the mapping stays', async () => {
        const made = engine({ stored: { engineIds: { [ID]: 'engine-kept' } } });
        const fetch = made.instance.fetch;
        made.instance.fetch = (url, init) => (url.endsWith('/api/documents/engine-kept') ? Promise.resolve(page(404)) : fetch(url, init));
        await assert.rejects(() => made.instance.fileInfo(ID), (err) => err.status === 404 && err.notJson === true);
        assert.equal(made.store.get('engineIds')[ID], 'engine-kept');
    });
});

// A workspace whose state was written under an account that ended elsewhere reads its own state
// as empty. "Nobody is signed in" written into it before it was reconciled was read back as
// `idle`: a bar saying the measurement runs, and the same write at every turn of the loop.
test('signed out in a workspace left behind by another window: said, and written once', async () => {
    const shared = fakeStore({ accountEpoch: 3 });
    const { instance, local } = engine({ shared, stored: { epoch: 2, status: { state: 'synced' } }, token: null });
    let writes = 0;
    const set = local.set;
    local.set = (key, value) => {
        if (key === 'status') writes++;
        return set(key, value);
    };
    assert.equal(instance.stale(), true);
    await instance.drain();
    assert.equal(instance.stale(), false);
    assert.equal(instance.status().state, 'unconfigured');
    writes = 0;
    await instance.drain();
    await instance.drain();
    assert.equal(writes, 0, 'not rewritten at every turn');
});

// The address a pairing says to open is where the student signs in: followed only on the
// engine's own origin, and the engine's device page otherwise.
test('a pairing opens the engine\'s own page, never another origin\'s', async (t) => {
    const paired = async (answer) => {
        const made = engine();
        const fetch = made.instance.fetch;
        made.instance.fetch = (url, init) => (url.endsWith('/api/auth/device')
            ? Promise.resolve(json({ device_code: 'd', user_code: 'C', expires_in: 600, interval: 5, ...answer }))
            : fetch(url, init));
        return made.instance.startPairing('https://engine.test');
    };
    const cases = [
        ['https://engine.test/device?user_code=C', 'https://engine.test/device?user_code=C'],
        ['https://evil.example/device?user_code=C', 'https://engine.test/device'],
        ['http://engine.test/device?user_code=C', 'https://engine.test/device'],
        ['https://engine.test:8443/device', 'https://engine.test/device'],
        ['https://engine.test.evil.example/device', 'https://engine.test/device'],
        ['javascript:alert(1)', 'https://engine.test/device'],
        ['/device', 'https://engine.test/device'],
        [undefined, 'https://engine.test/device'],
    ];
    for (const [given, opened] of cases) {
        await t.test(String(given), async () => {
            const pairing = await paired({ verification_uri_complete: given });
            assert.equal(pairing.verificationUriComplete, opened);
            assert.equal('verificationUri' in pairing, false, 'one address, the one that is opened');
        });
    }
});

// The lock is held across a call. Stopped, the client cuts the call in flight short so that
// what was sealed as the editor closes reaches the queue — and learns nothing of the engine
// from a call it ended itself.
test('stopping cuts the call in flight short, and what waits behind it is written', async () => {
    const made = engine({ stored: { queue: [sealed(0)] } });
    const signals = [];
    made.instance.fetch = (url, init) => new Promise((resolve, reject) => {
        signals.push(init.signal);
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
    });
    const draining = made.instance.drain();
    // The window sealed at the close: appended under the lock the send is holding.
    const appended = made.instance.withLock(() => made.instance.appendQueue(sealed(1)));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(signals.length, 1);
    assert.equal(made.instance.pending(), 1, 'still behind the call');

    made.instance.stop();
    await draining;
    await appended;
    await made.instance.settled();

    assert.equal(signals[0].aborted, true);
    assert.equal(made.instance.pending(), 2, 'nothing given up, the new window kept');
    assert.equal(made.store.get('queue').length, 2);
    assert.equal(made.store.get('status'), undefined, 'a call this client ended says nothing of the engine');
    assert.equal(made.store.get('telemetry'), undefined, 'and is not a network failure');

    // A call made after the stop is not cut: the next start, or the last try of a shutdown.
    made.instance.fetch = (url, init) => {
        signals.push(init.signal);
        return Promise.resolve(json(url.endsWith('/metrics') ? null : { id: 'engine-1' }));
    };
    await made.instance.drain();
    assert.equal(signals.at(-1).aborted, false);
    assert.equal(made.instance.pending(), 0);
});

test('the answer to a telemetry report is let go of, not left unread', async () => {
    let cancelled = 0;
    const { instance } = engine({
        stored: { telemetry: { started: 1 } },
        telemetry: () => Promise.resolve({ ok: true, status: 202, headers: { get: () => '' }, body: { cancel: () => { cancelled++; return Promise.resolve(); } } }),
    });
    await instance.reportTelemetry();
    assert.equal(cancelled, 1);
});
