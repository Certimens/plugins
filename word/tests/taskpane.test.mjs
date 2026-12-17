// The pairing as the task pane drives it (src/taskpane.js): what becomes of a token the engine
// hands out once the student has cancelled, or signed out. The page and the agent are doubles.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers/sandbox.mjs';

const element = () => ({
    hidden: false, disabled: false, textContent: '', href: '', value: '', listeners: {},
    addEventListener(type, listener) { this.listeners[type] = listener; },
    focus() {}, removeAttribute() {},
});

// Every answer of the engine is held until the test gives it: what matters is what happens
// between the request and its answer.
function deferred() {
    const held = {};
    held.promise = new Promise((resolve, reject) => Object.assign(held, { resolve, reject }));
    return held;
}

function pane({ revoked = true } = {}) {
    const elements = new Map();
    const $ = (id) => elements.get(id) || elements.set(id, element()).get(id);
    const poll = deferred(), adoption = deferred();
    const seen = { messages: [], discarded: [], timers: [], wanted: null, session: null };
    const config = { engineUrl: 'https://engine.test', token: '' };
    load(new URL('../src/taskpane.js', import.meta.url), {
        globals: {
            $, t: (key) => key, document: { activeElement: null, documentElement: {}, body: { dataset: {} } },
            setTimeout: (fn) => seen.timers.push(fn), clearTimeout: () => {},
            showMessage: (text) => { if (text) seen.messages.push(text); }, clearMessage: () => {},
            keepFocus: () => {}, engineUrlValue: () => config.engineUrl, fillEngineUrl: () => {}, errorText: (f) => f.message,
            startPairing: () => Promise.resolve({ engineUrl: config.engineUrl, interval: 5000, expiresAt: Infinity, userCode: 'ABCD', verificationUriComplete: '' }),
            pollPairing: () => poll.promise,
            adoptToken: (_url, _token, wanted) => { seen.wanted = wanted; return adoption.promise; },
            revokeToken: ({ token }) => { seen.discarded.push(token); return Promise.resolve(revoked); },
            getConfig: () => config, getState: () => ({ queue: [], status: {} }), confirmLogout: () => Promise.resolve(true),
            measuring: () => false, logout: () => Promise.resolve(true), documentId: () => Promise.resolve('doc1'),
            startResume: () => Promise.resolve(null), startSensor: () => Promise.resolve(), movedDocumentQuestion: () => Promise.resolve(null),
            watchOtherPanes: (onSession) => { seen.session = onSession; }, setLanguage: () => 'fr', updatedVersion: () => '',
            Office: { onReady: (fn) => { seen.ready = fn; }, HostType: { Word: 'Word' }, context: {} },
            ...Object.fromEntries(['watchErrors', 'noteLaunch', 'onDocumentIdChange', 'isWordOnline', 'onStatusChange', 'startAgent',
                'applyTranslations', 'isPaused', 'showAccountNotices', 'accountNotices', 'showSync', 'syncView', 'renderIconActions', 'isClosed',
            ].map((name) => [name, () => {}])),
        },
    });
    const settle = () => new Promise((resolve) => { setImmediate(resolve); });
    const click = async (id) => { $(id).listeners.click(); await settle(); };
    return {
        seen, poll, adoption, settle, click,
        // Up to the first poll, left unanswered.
        async pair() {
            seen.ready({ host: 'Word' });
            await settle();
            await $('login').listeners.submit({ preventDefault() {}, submitter: element() });
            seen.timers.pop()();
            await settle();
        },
    };
}

const endings = {
    'a cancel': (p) => p.click('pairCancel'),
    'a sign-out': (p) => p.click('logout'),
    'a sign-out in another pane': (p) => { p.seen.session(true); return p.settle(); },
};

for (const [what, end] of Object.entries(endings)) {
    test(`${what} while the engine is being polled revokes what it hands out`, async () => {
        const p = pane();
        await p.pair();
        await end(p);
        p.poll.resolve('api-token');
        await p.settle();
        assert.equal(p.seen.wanted, null, 'the token was adopted');
        assert.deepEqual(p.seen.discarded, ['api-token']);
    });

    test(`${what} while the token is being adopted`, async () => {
        const p = pane();
        await p.pair();
        p.poll.resolve('api-token');
        await p.settle();
        assert.equal(p.seen.wanted(), true);
        await end(p);
        assert.equal(p.seen.wanted(), false);
        p.adoption.resolve(null);
        await p.settle();
        assert.deepEqual(p.seen.discarded, ['api-token']);
    });
}

test('a token held for another try is revoked with its pairing', async () => {
    const p = pane({ revoked: false });
    await p.pair();
    p.poll.resolve('api-token');
    p.adoption.reject(Object.assign(new Error('boom'), { status: 503 }));
    await p.settle();
    assert.deepEqual(p.seen.discarded, [], 'a 503 says nothing of the token');
    await p.click('pairCancel');
    assert.deepEqual(p.seen.discarded, ['api-token']);
    // The engine could not be asked: the student is told it is still alive.
    assert.equal(p.seen.messages.at(-1), 'account.loggedOutLocal');
});

test('a pairing that goes through revokes nothing', async () => {
    const p = pane();
    await p.pair();
    p.poll.resolve('api-token');
    p.adoption.resolve({ email: 'a@b.fr' });
    await p.settle();
    assert.deepEqual(p.seen.discarded, []);
    assert.ok(p.seen.messages.includes('pair.connectedAs'));
});
