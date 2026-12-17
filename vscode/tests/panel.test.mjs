// Status line of the VS Code panel (src/panel.js).
//
// `statusText` turns the engine's vocabulary ("synced", "offline") into a sentence for the
// student. It is tested apart because one of its cases shipped broken: while paused, it repeated
// word for word the banner displayed just above, and the panel showed two red blocks saying the
// same thing (Certimens/plugins#2).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// The extension is loaded by VS Code's host, which hands it the `vscode` module. Outside the
// editor it does not exist: we replace it for the duration of the load, without changing
// anything in the shipped code. The panel touches none of it on import — everything goes
// through its methods.
const load = Module._load;
// One object for the whole file: a case that needs a piece of the editor sets it on this one,
// which is the object the panel holds.
const vscodeStub = {};
Module._load = function (request, ...rest) {
    return request === 'vscode' ? vscodeStub : load.call(this, request, ...rest);
};
const { statusText, expiryText, logoutPendingText, CertimensPanel, notify } = require('../src/panel.js');
const { setLanguage } = require('../src/i18n.js');
Module._load = load;

setLanguage('fr');

test('the panel status line', async (t) => {
    await t.test('paused with nothing pending: it stays quiet', () => {
        // The panel's banner already says it is paused. Repeating it was the bug.
        assert.equal(statusText({ state: 'synced' }, 0, true).text, '');
    });

    await t.test('paused with measurements pending: it says only what it adds', () => {
        const { text } = statusText({ state: 'offline' }, 3, true);
        assert.match(text, /3 mesures/);
        assert.doesNotMatch(text, /suspendue/i, 'the line must not repeat the banner');
    });

    await t.test('singular and plural', () => {
        assert.match(statusText({ state: 'synced' }, 1, true).text, /^1 mesure d/);
        assert.match(statusText({ state: 'synced' }, 2, true).text, /^2 mesures d/);
    });

    await t.test('not connected', () => {
        assert.deepEqual(statusText({ state: 'unconfigured' }, 0, false), { text: 'Non connecté.', kind: 'info' });
    });

    await t.test('access denied', () => {
        assert.equal(statusText({ state: 'auth_error' }, 0, false).kind, 'error');
    });

    await t.test('engine unreachable, with its reason', () => {
        const { text } = statusText({ state: 'offline', message: 'ECONNREFUSED' }, 0, false);
        assert.match(text, /ECONNREFUSED/);
    });

    await t.test('everything has gone through', () => {
        assert.deepEqual(statusText({ state: 'synced' }, 0, false), { text: 'Mesures synchronisées.', kind: 'ok' });
    });

    await t.test('the queue wins over the engine state', () => {
        // Two pending measurements tell the student more than "synced".
        assert.match(statusText({ state: 'synced' }, 2, false).text, /2 mesures/);
    });
});

// "Certimens has been updated" — the same rule as in the other agents, against the
// editor's globalState (browser/tests/update.test.mjs, word/tests/agent.test.mjs,
// libreoffice/tests/test_engine.py).
//
// `noteVersion` is called on a bare object rather than on a constructed panel: the constructor
// subscribes to the editor's events, and the `vscode` module is an empty object here. What is
// under test reads two things off `this.context` and nothing else.
function panelWith({ seen, version }) {
    const written = [];
    const context = {
        extension: version === undefined ? undefined : { packageJSON: { version } },
        globalState: {
            get: (key, fallback) => (key === 'seenVersion' && seen !== undefined ? seen : fallback),
            update: (key, value) => written.push([key, value]),
        },
    };
    return { written, note: () => CertimensPanel.prototype.noteVersion.call({ context }) };
}

test('what the student is told about a new version', async (t) => {
    await t.test('a fresh install says nothing, and remembers what it is', () => {
        const { written, note } = panelWith({ version: '1.5.0' });
        assert.equal(note(), '');
        assert.deepEqual(written, [['seenVersion', '1.5.0']]);
    });

    await t.test('the version that changed is announced', () => {
        const { written, note } = panelWith({ seen: '1.4.0', version: '1.5.0' });
        assert.equal(note(), '1.5.0');
        assert.deepEqual(written, [['seenVersion', '1.5.0']]);
    });

    await t.test('an unchanged version writes nothing at all', () => {
        const { written, note } = panelWith({ seen: '1.5.0', version: '1.5.0' });
        assert.equal(note(), '');
        assert.deepEqual(written, [], 'the panel is resolved again every time it comes back in front');
    });

    // Development: the extension is loaded from a folder, and the host hands over no extension
    // descriptor. Nothing to announce, and nothing to remember either.
    await t.test('no version, nothing said and nothing written', () => {
        const { written, note } = panelWith({ seen: '1.4.0' });
        assert.equal(note(), '');
        assert.deepEqual(written, []);
    });
});

// The page is built under a policy that allows no inline style: one that slipped back in would
// be dropped by the webview without a word, which is how the panel shipped without its spacing.
test('the page asks for nothing its own policy refuses', () => {
    const html = CertimensPanel.prototype.html.call(
        { updated: '', media: (name) => `vscode-resource:/media/${name}` },
        { cspSource: 'vscode-resource:' },
    );
    const nonce = /script-src 'nonce-([\w-]+)'/.exec(html)[1];
    assert.match(html, new RegExp(`style-src vscode-resource: 'nonce-${nonce}'`));
    assert.ok(html.includes(`<style nonce="${nonce}">`), 'the style sheet carries the nonce');
    assert.ok(html.includes(`<script nonce="${nonce}">`));
    assert.doesNotMatch(html, /\sstyle=/, 'no style attribute: nothing allows one');
    assert.doesNotMatch(html, /\son[a-z]+=/, 'no inline handler either');
});

// What a screen reader and a keyboard are owed by the page. None of it shows on a screenshot;
// what a real screen reader then says in a real editor is TESTING.md's to check by ear.
test('the page can be read out and driven from the keyboard', async (t) => {
    const build = (language) => {
        setLanguage(language);
        const self = { updated: '', media: (name) => `vscode-resource:/media/${name}` };
        const html = CertimensPanel.prototype.html.call(self, { cspSource: 'vscode-resource:' });
        setLanguage('fr');
        return { html, self };
    };

    await t.test('its language is the interface\'s, and it has a title and a main landmark', () => {
        assert.match(build('fr').html, /<html lang="fr">/);
        const english = build('en');
        assert.match(english.html, /<html lang="en">/);
        assert.equal(english.self.language, 'en', 'the panel remembers which language it built');
        assert.match(english.html, /<title>Certimens<\/title>/);
        assert.match(english.html, /<main class="stack">/);
    });

    await t.test('the sending state is a live region, and no line is rewritten with what it says', () => {
        const { html } = build('fr');
        assert.match(html, /<div id="message" class="alert small" aria-live="polite" aria-atomic="true"><\/div>/);
        assert.match(html, /setAttribute\('aria-live', state\.status\.kind === 'error' \? 'assertive' : 'polite'\);\s+setText\('message', state\.status\.text\)/,
            'the politeness is set before the text');
        assert.doesNotMatch(html, /\$\('(message|expiry|userCode)'\)\.textContent = /, 'written through setText only');
    });

    await t.test('the code is named by the link that takes the focus, and the field by its help', () => {
        const { html } = build('fr');
        assert.match(html, /<a id="pairOpen"[^>]* aria-describedby="userCode">/);
        assert.match(html, /<label for="engineUrl">/);
        assert.match(html, /<input id="engineUrl"[^>]* aria-describedby="engineUrlHelp">/);
        assert.match(html, /\['pairOpen', 'pairStart', 'account'\]/, 'where the focus goes when its control is hidden');
        assert.match(html, /document\.hasFocus\(\)/, 'and never when the panel does not hold the keyboard');
    });

    await t.test('the light high-contrast theme is a light one', () => {
        const { html } = build('fr');
        assert.match(html, /has\('vscode-high-contrast'\) && !has\('vscode-high-contrast-light'\)/);
        assert.match(html, /body\.vscode-high-contrast \.card,[^}]*border: 1px solid var\(--vscode-contrastBorder/);
    });

    await t.test('a language learnt at pairing rebuilds the page; the same language does not', () => {
        const built = [];
        const panel = Object.create(CertimensPanel.prototype);
        const webview = { postMessage() {} };
        Object.defineProperty(webview, 'html', { set(value) { built.push(value); } });
        Object.assign(panel, {
            language: 'fr',
            pairing: null,
            updated: '',
            view: { webview },
            media: (name) => `vscode-resource:/media/${name}`,
            agent: {
                front: null,
                paused: () => false,
                sensors: new Map(),
                engine: {
                    status: () => ({ state: 'synced' }), account: () => ({}), pending: () => 0,
                    config: () => ({}), configured: () => Promise.resolve(true),
                    readTokenExpiry: () => Promise.resolve(), oldestWaiting: () => null, retryAt: () => null,
                    exempt: () => false, tokenExpiryDays: () => null, receivedBy: () => null, assignmentOf: () => '',
                },
            },
        });
        panel.refresh();
        assert.equal(built.length, 0);
        setLanguage('en');
        panel.refresh();
        setLanguage('fr');
        assert.equal(built.length, 1);
        assert.match(built[0], /<html lang="en">/);
    });
});

// « Signaler un problème »: the page asks, the host builds. The link carries the report block,
// and the block is nothing a webview needs to see.
test('the « report a problem » link of the panel', async (t) => {
    const html = CertimensPanel.prototype.html.call(
        { updated: '', media: (name) => `vscode-resource:/media/${name}` },
        { cspSource: 'vscode-resource:' },
    );

    await t.test('the page has the link, and only posts a message', () => {
        assert.match(html, /<button type="button" id="report" class="link small">Signaler un problème<\/button>/);
        assert.match(html, /postMessage\(\{ type: 'reportProblem' \}\)/);
        assert.doesNotMatch(html, /#report|details=|kind=problem/, 'the page builds no link of its own');
    });

    await t.test('the message runs the command, with nothing from the page', async () => {
        const executed = [];
        vscodeStub.commands = { executeCommand: (...args) => { executed.push(args); return Promise.resolve(); } };
        try {
            const panel = { refresh: () => {}, agent: { engine: { countRuntime: () => {} } } };
            CertimensPanel.prototype.handle.call(panel, { type: 'reportProblem', url: 'https://evil.test/' });
            await new Promise((resolve) => setImmediate(resolve));
            assert.deepEqual(executed, [['certimens.reportProblem']]);
        } finally {
            delete vscodeStub.commands;
        }
    });

    await t.test('an error notification carries the button, and the button opens the form', async () => {
        const shown = [];
        const executed = [];
        let choice;
        vscodeStub.window = { showErrorMessage: (...args) => { shown.push(args); return Promise.resolve(choice); } };
        vscodeStub.commands = { executeCommand: (...args) => { executed.push(args); return Promise.resolve(); } };
        try {
            choice = undefined;
            await notify.failure(new Error('[ici](command:workbench.action.reloadWindow)'));
            assert.equal(shown.length, 1);
            assert.equal(shown[0][1], 'Signaler un problème');
            assert.doesNotMatch(shown[0][0], /\]\(/, 'the sentence goes through plain()');
            assert.deepEqual(executed, [], 'dismissed: nothing opens');
            choice = 'Signaler un problème';
            await notify.failure(new Error('erreur réseau'));
            assert.deepEqual(executed, [['certimens.reportProblem']]);
        } finally {
            delete vscodeStub.window;
            delete vscodeStub.commands;
        }
    });
});

// The loop that turns a confirmed code into a session (`advancePairing`), one turn at a time.
// The panel is a bare object on the shipped prototype, as above: its constructor subscribes to
// the editor. The engine is two functions, and the timer is the real one — set far enough that
// it never fires, and cleared by the test.
test('a pairing holds on to the token the engine handed out once', async (t) => {
    const HOUR = 3_600_000;
    const API = { token: 'api-token', tokenId: 'tok-1', userId: 'u-1' };
    const refused = (status, answered = true) => Object.assign(new Error('status ' + status), { status, answered });

    function pairingPanel({ pairing, poll, adopt }) {
        const seen = { polls: 0, adopted: [], counted: [], turns: 0, discarded: [], epoch: 0 };
        const panel = Object.create(CertimensPanel.prototype);
        Object.assign(panel, {
            view: null,
            pairTimer: null,
            pairing: { engineUrl: 'https://engine.test', epoch: 0, deviceCode: 'device-1', interval: HOUR, expiresAt: Date.now() + HOUR, ...pairing },
            // Counted, so a turn that came round on its own would show.
            advancePoll: () => { seen.turns++; },
            agent: {
                engine: {
                    epoch: () => seen.epoch,
                    revoke: (engineUrl, token, tokenId, options) => { seen.discarded.push(token); assert.deepEqual(options, { fresh: true }); return Promise.resolve(true); },
                    pollPairing: () => { seen.polls++; return typeof poll === 'function' ? poll() : Promise.resolve(poll); },
                    adoptToken: (engineUrl, grant, wanted) => { seen.adopted.push([engineUrl, grant.token]); return adopt(wanted); },
                    countRuntime: (err) => seen.counted.push(err),
                },
            },
        });
        return { panel, seen };
    }

    const shown = [];
    const show = (kind) => (...args) => { shown.push([kind, ...args]); return Promise.resolve(undefined); };
    vscodeStub.window = { showInformationMessage: show('info'), showWarningMessage: show('warn'), showErrorMessage: show('error') };
    t.after(() => { delete vscodeStub.window; });

    // A 429 or a 5xx on the two calls that adopt a token says nothing of the token. Ended
    // there, the pairing let go of a credential alive for 180 days that nobody could revoke.
    await t.test('an adoption the engine failed, or limited, is asked again with the same token', async () => {
        // Nor does the 401 of a proxy asking for its own sign-in.
        for (const [status, answered] of [[503, true], [429, true], [401, false], [403, false]]) {
            shown.length = 0;
            const { panel, seen } = pairingPanel({ pairing: {}, poll: API, adopt: () => Promise.reject(refused(status, answered)) });
            const pairing = panel.pairing;
            try {
                await panel.advancePairing();
                assert.equal(panel.pairing, pairing, `${status}: the pairing goes on`);
                assert.equal(pairing.grant, API, `${status}: and keeps its token`);
                assert.ok(panel.pairTimer, `${status}: another turn is scheduled`);
                assert.deepEqual(seen.counted, [], `${status}: nothing is told as a failure`);
                assert.deepEqual(shown, []);

                // The next turn adopts what it holds: the engine would not hand it out again.
                clearTimeout(panel.pairTimer);
                panel.pairTimer = null;
                await panel.advancePairing();
                assert.equal(seen.polls, 1, `${status}: asked for once`);
                assert.deepEqual(seen.adopted, [['https://engine.test', 'api-token'], ['https://engine.test', 'api-token']]);
                assert.ok(panel.pairTimer);
                assert.equal(seen.turns, 0, 'the timer is the test\'s to clear');
            } finally {
                clearTimeout(panel.pairTimer);
            }
        }
    });

    await t.test('a token the engine says is not one ends the pairing', async () => {
        shown.length = 0;
        const { panel, seen } = pairingPanel({ pairing: {}, poll: API, adopt: () => Promise.reject(refused(401)) });
        try {
            await panel.advancePairing();
            assert.equal(panel.pairing, null);
            assert.equal(panel.pairTimer, null);
            assert.equal(seen.counted.length, 1);
            assert.deepEqual(shown.map(([kind]) => kind), ['error']);
        } finally {
            // A turn scheduled by mistake must fail the case, not keep the run alive for an hour.
            clearTimeout(panel.pairTimer);
        }
    });

    // The code ran out while the adoption was being asked again: only the poll needed it.
    await t.test('a code that ran out does not expire a pairing that holds its token', async () => {
        shown.length = 0;
        const { panel, seen } = pairingPanel({
            pairing: { grant: API, expiresAt: Date.now() - 1000 },
            adopt: () => Promise.resolve({ me: { email: 'a@b.fr', display_name: 'A B' }, replacedRevoked: true }),
        });
        await panel.advancePairing();
        assert.equal(seen.polls, 0);
        assert.deepEqual(seen.adopted, [['https://engine.test', 'api-token']]);
        assert.equal(panel.pairing, null, 'signed in: the pairing is over');
        assert.deepEqual(seen.discarded, [], 'the token adopted is the one kept');
        assert.deepEqual(shown.map(([kind]) => kind), ['info'], 'connected, not expired');

        // Without a token it is what it always was.
        shown.length = 0;
        const waiting = pairingPanel({ pairing: { expiresAt: Date.now() - 1000 }, poll: null, adopt: () => Promise.reject(refused(500)) });
        await waiting.panel.advancePairing();
        assert.equal(waiting.panel.pairing, null);
        assert.equal(waiting.seen.polls, 0);
        assert.deepEqual(shown.map(([kind]) => kind), ['warn']);
    });

    // A sign-out, a cancel or a new pairing while the engine is answering: nobody is signed in by
    // what comes back, and the token it carries is not left alive behind.
    await t.test('dropped during the poll: the token that arrives is given back, not adopted', async () => {
        shown.length = 0;
        const { panel, seen } = pairingPanel({ pairing: {}, poll: () => { panel.stopPairing(); return Promise.resolve({ token: 'late-token', tokenId: 'tok-9' }); } });
        await panel.advancePairing();
        assert.deepEqual([seen.adopted, seen.discarded, shown], [[], ['late-token'], []]);
        assert.equal(panel.pairTimer, null);
    });

    await t.test('dropped while it holds its token between two tries: given back', async () => {
        const { panel, seen } = pairingPanel({ pairing: { grant: API } });
        panel.stopPairing();
        assert.deepEqual(seen.discarded, ['api-token']);
    });

    await t.test('dropped during the adoption: the adoption is told, and gives the token back once', async () => {
        shown.length = 0;
        const answers = [];
        const { panel, seen } = pairingPanel({
            pairing: {}, poll: API,
            adopt: (wanted) => { answers.push(wanted()); panel.stopPairing(); answers.push(wanted()); return Promise.resolve(null); },
        });
        await panel.advancePairing();
        assert.deepEqual(answers, [true, false]);
        assert.deepEqual([seen.discarded, shown], [[], []], 'adoptToken revoked it itself');

        const failed = pairingPanel({ pairing: {}, poll: API, adopt: () => { failed.panel.stopPairing(); return Promise.reject(refused(503)); } });
        await failed.panel.advancePairing();
        assert.deepEqual(failed.seen.discarded, ['api-token'], 'it had not got that far');
    });

    await t.test('signed out in another window: the pairing ends without a word', async () => {
        shown.length = 0;
        const { panel, seen } = pairingPanel({ pairing: {}, poll: () => { seen.epoch = 1; return Promise.resolve(API); } });
        await panel.advancePairing();
        assert.equal(panel.pairing, null);
        assert.deepEqual([seen.adopted, seen.discarded, shown], [[], ['api-token'], []]);

        const later = pairingPanel({ pairing: { epoch: -1 }, poll: API });
        await later.panel.advancePairing();
        assert.deepEqual([later.panel.pairing, later.seen.polls], [null, 0]);
    });

    await t.test('a keyring that refuses the token is told, not tried again for ever', async () => {
        shown.length = 0;
        const { panel, seen } = pairingPanel({ pairing: {}, poll: API, adopt: () => Promise.reject(new Error('keyring locked')) });
        await panel.advancePairing();
        assert.equal(panel.pairing, null);
        assert.deepEqual(seen.discarded, ['api-token']);
        assert.deepEqual(shown.map(([kind]) => kind), ['error']);
    });

    await t.test('the token it replaced may still live: said', async () => {
        shown.length = 0;
        const { panel } = pairingPanel({ pairing: {}, poll: API, adopt: () => Promise.resolve({ me: { email: 'a@b.fr' }, replacedRevoked: false }) });
        await panel.advancePairing();
        assert.deepEqual(shown.map(([kind]) => kind), ['info', 'warn']);
    });
});

// What the queue and the account add to the status line: since when windows wait, until when
// the engine asked to be left alone, and an account that is exempt from measurement.
test('the status line says since when, until when, and for whom nothing is sent', async (t) => {
    const now = new Date(2026, 11, 10, 15, 0, 0).getTime();
    const today = new Date(2026, 11, 10, 9, 5, 0).getTime();
    const yesterday = new Date(2026, 11, 9, 22, 30, 0).getTime();

    await t.test('windows waiting since this morning: the time', () => {
        const { text, kind } = statusText({ state: 'offline' }, 3, false, { since: today, now });
        assert.equal(text, 'Mesures en attente : 3, depuis 09:05');
        assert.equal(kind, 'info');
    });

    await t.test('since another day: the date and the time', () => {
        const { text } = statusText({ state: 'offline' }, 3, false, { since: yesterday, now });
        assert.match(text, /^Mesures en attente : 3, depuis 9 déc\.?,? (à )?22:30$/);
    });

    await t.test('one window has its own sentence', () => {
        assert.equal(statusText({ state: 'synced' }, 1, false, { since: today, now }).text, 'Mesures en attente : 1, depuis 09:05');
    });

    await t.test('a date nobody could read leaves the count alone', () => {
        assert.equal(statusText({ state: 'synced' }, 2, false, { since: null, now }).text, '2 mesures en attente d’envoi.');
    });

    await t.test('a retry the engine scheduled is said, with what waits and without', () => {
        const retryAt = new Date(2026, 11, 10, 15, 2, 0).getTime();
        assert.equal(statusText({ state: 'offline', reached: true }, 2, false, { since: today, retryAt, now }).text,
            "Mesures en attente : 2, depuis 09:05 Certimens demande d'attendre : nouvel essai à 15:02.");
        assert.equal(statusText({ state: 'offline', reached: true, message: 'status 429' }, 0, false, { retryAt, now }).text,
            "Certimens demande d'attendre : nouvel essai à 15:02.");
    });

    await t.test('an exempt account never reads « synchronised »', () => {
        const exempt = { text: "Votre compte est dispensé de mesure : rien n'est envoyé à Certimens.", kind: 'info' };
        assert.deepEqual(statusText({ state: 'synced' }, 0, false, { exempt: true }), exempt);
        assert.deepEqual(statusText({ state: 'idle' }, 0, false, { exempt: true }), exempt);
        assert.deepEqual(statusText({ state: 'synced' }, 0, true, { exempt: true }), exempt, 'suspended or not');
    });
});

test('the token about to expire, and the sign-out that would lose windows', async (t) => {
    await t.test('days ahead, then « today or tomorrow », and nothing when there is nothing to say', () => {
        assert.match(expiryText(10), /expire dans 10 jours/);
        assert.match(expiryText(2), /expire dans 2 jours/);
        assert.match(expiryText(1), /aujourd'hui ou demain/);
        assert.match(expiryText(0), /aujourd'hui ou demain/);
        assert.equal(expiryText(null), '');
    });

    await t.test('the number that would be lost, said the same for one and for several', () => {
        assert.match(logoutPendingText(3), /^Mesures pas encore envoyées : 3\. Elles seront perdues\. Se déconnecter quand même \?$/);
        assert.match(logoutPendingText(1), /^Mesures pas encore envoyées : 1\. Elles seront perdues\./);
    });

    await t.test('the confirmation is a modal warning with one explicit action', async () => {
        const shown = [];
        let choice;
        vscodeStub.window = { showWarningMessage: (...args) => { shown.push(args); return Promise.resolve(choice); } };
        try {
            choice = 'Se déconnecter';
            assert.equal(await notify.confirm('3 [mesures](command:x)', 'Se déconnecter'), true);
            choice = undefined;
            assert.equal(await notify.confirm('3 mesures', 'Se déconnecter'), false, 'Escape, or the editor\'s Cancel');
            assert.deepEqual(shown[0].slice(1), [{ modal: true }, 'Se déconnecter']);
            assert.doesNotMatch(shown[0][0], /\]\(/, 'the sentence goes through plain()');
        } finally {
            delete vscodeStub.window;
        }
    });
});

// What the page is posted: named values and sentences, never the configuration it comes from.
test('the panel is posted what to show, and nothing it could misuse', async (t) => {
    function panelOver({ config = {}, engine = {}, front = null, pending = 0 } = {}) {
        const posted = [];
        const panel = Object.create(CertimensPanel.prototype);
        Object.assign(panel, {
            pairing: null,
            view: { webview: { postMessage: (state) => posted.push(state) } },
            agent: {
                front,
                paused: () => false,
                sensors: new Map(),
                engine: {
                    status: () => ({ state: 'synced' }),
                    account: () => ({ 'vscode:abcd:a.go': 'engine-1' }),
                    pending: () => pending,
                    config: () => ({ engineUrl: 'https://engine.test', email: 'a@b.fr', displayName: 'A B', tokenId: 'tok-1', tokenExpiresAt: '2026-12-20T00:00:00Z', exempt: true, ...config }),
                    configured: () => Promise.resolve(true),
                    readTokenExpiry: () => Promise.resolve(),
                    oldestWaiting: () => null,
                    retryAt: () => null,
                    exempt: () => false,
                    tokenExpiryDays: () => null,
                    receivedBy: () => null,
                    assignmentOf: () => '',
                    ...engine,
                },
            },
        });
        return { panel, posted };
    }
    const identity = { relative: 'a.go', documentId: 'vscode:abcd:a.go', documentName: 'projet/a.go' };
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    await t.test('the expiry is a sentence; the date, the token id and the flags stay on the host', async () => {
        const { panel, posted } = panelOver({ engine: { tokenExpiryDays: () => 9 } });
        panel.refresh();
        await settle();
        const [state] = posted;
        assert.match(state.expiry, /expire dans 9 jours/);
        const flat = JSON.stringify(state);
        assert.doesNotMatch(flat, /tok-1|2026-12-20|tokenExpiresAt|tokenId|"exempt"/);
    });

    await t.test('« send now » is offered only while something waits', async () => {
        for (const [pending, canSend] of [[0, false], [2, true]]) {
            const { panel, posted } = panelOver({ pending });
            panel.refresh();
            await settle();
            assert.equal(posted[0].canSend, canSend);
        }
    });

    await t.test('an exempt account: the line says so', async () => {
        const { panel, posted } = panelOver({ engine: { exempt: () => true } });
        panel.refresh();
        await settle();
        assert.match(posted[0].status.text, /dispensé de mesure/);
    });

    await t.test('a closed document: said, and nothing is offered for it', async () => {
        const { panel, posted } = panelOver({ front: { identity: null, file: identity, reason: 'closed', notebook: false } });
        panel.refresh();
        await settle();
        assert.equal(posted[0].document.closed, true);
        assert.equal(posted[0].document.submittable, false);
        assert.equal(posted[0].document.name, identity.documentName);
    });

    await t.test('what the engine received, when a read said it; nothing otherwise', async () => {
        const at = new Date(2026, 11, 10, 9, 0, 5).getTime();
        const known = panelOver({ front: { identity, notebook: false }, engine: { receivedBy: () => ({ lastReceived: at, archived: true }) } });
        known.panel.refresh();
        await settle();
        assert.match(known.posted[0].document.lastReceived, /^Dernière mesure reçue par Certimens : 10 déc\.? 2026,? (à )?09:00$/);
        assert.equal(known.posted[0].document.archived, true);
        assert.equal(known.posted[0].document.submittable, true);

        const unknown = panelOver({ front: { identity, notebook: false } });
        unknown.panel.refresh();
        await settle();
        assert.equal(unknown.posted[0].document.lastReceived, '');
        assert.equal(unknown.posted[0].document.archived, false);
    });

    await t.test('the statement is offered for a file the engine said answers an assignment, and for no other', async () => {
        const answers = panelOver({ front: { identity, notebook: false }, engine: { assignmentOf: (id) => (id === identity.documentId ? 'assign-1' : '') } });
        answers.panel.refresh();
        await settle();
        assert.equal(answers.posted[0].document.statement, true);
        // A closed document still answers its assignment.
        const closed = panelOver({ front: { identity: null, file: identity, reason: 'closed', notebook: false }, engine: { assignmentOf: () => 'assign-1' } });
        closed.panel.refresh();
        await settle();
        assert.equal(closed.posted[0].document.statement, true);
        const none = panelOver({ front: { identity, notebook: false } });
        none.panel.refresh();
        await settle();
        assert.equal(none.posted[0].document.statement, false);
        // Neither the assignment nor anything of it goes to the page: a yes or a no.
        assert.doesNotMatch(JSON.stringify(answers.posted[0]), /assign-1/);
    });

    await t.test('a notebook is shown as the file it is, without the hand-in button', async () => {
        const { panel, posted } = panelOver({ front: { identity, notebook: true } });
        panel.refresh();
        await settle();
        assert.equal(posted[0].document.name, 'projet/a.go');
        assert.equal(posted[0].document.submittable, false);
    });

    await t.test('the page has a place for each, and its button only posts a message', () => {
        const html = CertimensPanel.prototype.html.call(
            { updated: '', media: (name) => `vscode-resource:/media/${name}` },
            { cspSource: 'vscode-resource:' },
        );
        // A live region is there from the start and never `hidden`: empty, it only shrinks.
        assert.match(html, /<div id="expiry" class="alert error small" role="status"><\/div>/);
        assert.match(html, /<button type="button" id="sendNow" class="btn block" hidden>Envoyer maintenant<\/button>/);
        assert.match(html, /postMessage\(\{ type: 'sendNow' \}\)/);
        assert.match(html, /<button type="button" id="statement" class="btn outlined block" hidden>Voir l’énoncé<\/button>/);
        assert.match(html, /postMessage\(\{ type: 'statement' \}\)/);
        assert.match(html, /<div id="lastReceived" class="muted small" hidden><\/div>/);
        assert.match(html, /<div id="archived" class="alert info small" hidden>Ce document est archivé dans votre espace Certimens\.<\/div>/);
    });

    await t.test('the message runs the command', async () => {
        const executed = [];
        vscodeStub.commands = { executeCommand: (...args) => { executed.push(args); return Promise.resolve(); } };
        try {
            CertimensPanel.prototype.handle.call({ refresh: () => {}, agent: { engine: { countRuntime: () => {} } } }, { type: 'sendNow' });
            await settle();
            assert.deepEqual(executed, [['certimens.sendNow']]);
        } finally {
            delete vscodeStub.commands;
        }
    });
});

// The pairing loop's pace: the interval, unless a 429 said how long to wait.
test('the pairing loop waits what the engine asked, once', async () => {
    const delays = [];
    const real = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms) => { delays.push(ms); return real(() => {}, 0); };
    try {
        const pairing = { engineUrl: 'https://engine.test', epoch: 0, deviceCode: 'd', interval: 5000, expiresAt: Date.now() + 3_600_000, wait: 42_000 };
        const panel = Object.create(CertimensPanel.prototype);
        Object.assign(panel, {
            view: null, pairTimer: null, pairing,
            agent: { engine: { epoch: () => 0, pollPairing: () => Promise.resolve(null), countRuntime: () => {} } },
        });
        await panel.advancePairing();
        await panel.advancePairing();
        assert.deepEqual(delays, [42_000, 5000]);
    } finally {
        globalThis.setTimeout = real;
    }
});
