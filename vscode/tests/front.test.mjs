// Whether the file in front is measured, said in the status bar, and the command that excludes
// it or measures it again (`Agent.lookFront`, `refreshStatus`, `toggleExclude` in
// src/extension.js) — plus what the bar and the sign-out say of the account and of the queue.
//
// `Agent.identify` has always known why a file is not measured; nothing said it. A student
// writing for an hour in a file opened from outside the project folder, or in a buffer never
// saved, read "Certimens: 1 file" the whole time.
//
// The editor is a double (tests/editor-double.mjs). What the real one shows in its bar, and the
// setting really written to a folder's settings.json, are exercised in tests/host/suite.cjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { editorDouble, textDocument } from './editor-double.mjs';

const require = createRequire(import.meta.url);
const double = editorDouble();
const { vscode, state, TARGET } = double;
const { logout, submit } = double.extension;
const { setLanguage } = require('../src/i18n.js');
const manifest = require('../package.json');

setLanguage('fr');
const DEFAULTS = manifest.contributes.configuration.properties['certimens.exclude'].default;

// Every case starts from an editor with nothing in front and the shipped settings.
function fresh(options) {
    state.exclude = { default: [...DEFAULTS], global: undefined, workspace: undefined, folder: undefined };
    state.updates.length = 0;
    state.shown.length = 0;
    state.answer = undefined;
    state.picks.length = 0;
    state.pick = () => undefined;
    vscode.env.isTelemetryEnabled = true;
    vscode.workspace.isTrusted = true;
    vscode.workspace.textDocuments = [];
    vscode.workspace.notebookDocuments = [];
    vscode.window.activeTextEditor = undefined;
    vscode.window.activeNotebookEditor = undefined;
    return double.agent(options);
}

const inProject = (path, text = '') => textDocument(`/home/etu/projet/${path}`, text);

test('the status bar says whether the file in front is measured, and why not', async (t) => {
    await t.test('a file of the project: measured, as before', () => {
        const { agent, bar } = fresh();
        double.front(agent, inProject('src/main.go'));
        assert.equal(agent.front.reason, null);
        assert.equal(bar.text, '$(certimens-nib) Certimens : 0 fichier');
        assert.equal(bar.tooltip, 'Mesure active. Cliquez pour ouvrir le panneau Certimens.');
        // What a screen reader says: the text without its icon, then the tooltip — which a
        // pointer alone would otherwise get.
        assert.deepEqual(bar.accessibilityInformation, {
            label: 'Certimens : 0 fichier — Mesure active. Cliquez pour ouvrir le panneau Certimens.',
            role: 'button',
        });
    });

    const cases = [
        ['excluded', () => inProject('node_modules/left-pad/index.js'), /fichier exclu/, /certimens\.exclude/],
        ['outside', () => textDocument('/home/etu/ailleurs/notes.md'), /hors projet/, /aucun dossier ouvert/],
        ['untitled', () => textDocument('Untitled-1', '', { scheme: 'untitled', untitled: true }), /non enregistré/, /Enregistrez-le/],
        ['scheme', () => textDocument('/home/etu/projet/src/main.go', '', { scheme: 'git' }), /non mesuré/, /n'est pas un fichier de votre projet/],
    ];
    for (const [reason, document, text, tip] of cases) {
        await t.test(`${reason}: its own text and its own tooltip`, () => {
            const { agent, bar } = fresh();
            double.front(agent, document());
            assert.equal(agent.front.reason, reason);
            assert.equal(agent.front.identity, null);
            assert.match(bar.text, text);
            assert.match(bar.tooltip, tip);
            assert.match(bar.text, /^\$\(circle-slash\) Certimens : /, 'not the nib of a measurement running');
            // Why the file is not measured is in the tooltip: read out too, on one line.
            assert.match(bar.accessibilityInformation.label, text);
            assert.match(bar.accessibilityInformation.label, tip);
            assert.doesNotMatch(bar.accessibilityInformation.label, /\$\(|\n/);
        });
    }

    await t.test('the four reasons read as four different things', () => {
        const texts = new Set();
        const tips = new Set();
        for (const [, document] of cases) {
            const { agent, bar } = fresh();
            double.front(agent, document());
            texts.add(bar.text);
            tips.add(bar.tooltip);
        }
        assert.equal(texts.size, cases.length);
        assert.equal(tips.size, cases.length);
    });

    await t.test('no editor in front: nothing to say of a file', () => {
        const { agent, bar } = fresh();
        double.front(agent, inProject('node_modules/a.js'));
        double.front(agent, undefined);
        assert.equal(agent.front, null);
        assert.match(bar.text, /0 fichier$/);
    });

    await t.test('a suspension and a missing session are said first: they stop everything', async () => {
        const paused = fresh();
        await paused.agent.setPaused(true);
        double.front(paused.agent, textDocument('/home/etu/ailleurs/notes.md'));
        assert.match(paused.bar.text, /mesure suspendue/);

        const signedOut = fresh({ signedIn: false });
        await signedOut.agent.engine.setStatus({ state: 'unconfigured' });
        double.front(signedOut.agent, textDocument('/home/etu/ailleurs/notes.md'));
        assert.match(signedOut.bar.text, /hors ligne/);
    });

    await t.test('typing asks nothing of it: the answer is taken when the file comes in front', () => {
        const { agent, bar } = fresh();
        const excluded = inProject('dist/app.js');
        double.front(agent, excluded);
        const looked = [];
        agent.lookFront = () => { looked.push(1); };
        const text = bar.text;
        const asked = state.asked.configuration;
        for (let i = 0; i < 50; i++) double.edit(agent, excluded, i, 'x');
        assert.equal(looked.length, 0, 'the front was not worked out again');
        assert.equal(state.asked.configuration, asked, 'the setting was not read again');
        assert.equal(bar.text, text);
        assert.equal(agent.sensors.size, 0, 'and an excluded file has no sensor');
        delete agent.lookFront;
    });

    await t.test('the setting changed: the bar follows, and the file is measured again', () => {
        const { agent, bar } = fresh();
        const document = inProject('dist/app.js');
        double.front(agent, document);
        assert.match(bar.text, /fichier exclu/);
        state.exclude.workspace = ['**/node_modules/**'];
        agent.resetExclusions();
        assert.equal(agent.front.reason, null);
        assert.match(bar.text, /0 fichier$/);
        double.edit(agent, document, 0, 'x');
        assert.match(bar.text, /1 fichier$/);
        agent.endSessions('logout');
    });

    await t.test('a folder\'s own list is the one read for its files', () => {
        const { agent } = fresh();
        // Resource-scoped: asked with the file's address, so a project of a multi-root
        // workspace has its own list.
        const seen = [];
        const real = vscode.workspace.getConfiguration;
        vscode.workspace.getConfiguration = (section, scope) => { seen.push([section, scope]); return real(section, scope); };
        try {
            const document = inProject('src/main.go');
            double.front(agent, document);
            assert.deepEqual(seen, [['certimens', document.uri]]);
        } finally {
            vscode.workspace.getConfiguration = real;
        }
        assert.equal(manifest.contributes.configuration.properties['certimens.exclude'].scope, 'resource');
        assert.deepEqual(manifest.capabilities.untrustedWorkspaces.restrictedConfigurations, ['certimens.exclude'],
            'and it stays a setting an untrusted workspace cannot set');
    });
});

test('excluding the file in front, and measuring it again', async (t) => {
    await t.test('its project-relative path is added to the list in force, at the folder\'s scope', async () => {
        const { agent, bar } = fresh();
        double.front(agent, inProject('brouillon/notes.md'));
        assert.deepEqual(await agent.toggleExclude(), { done: 'excluded', name: 'projet/brouillon/notes.md' });
        assert.deepEqual(state.updates, [{ key: 'exclude', value: [...DEFAULTS, 'brouillon/notes.md'], target: TARGET.WorkspaceFolder }]);
        assert.equal(agent.front.reason, 'excluded');
        assert.match(bar.text, /fichier exclu/);
    });

    await t.test('nothing absolute is written: the path is the one inside the project', async () => {
        const { agent } = fresh();
        double.front(agent, inProject('a/b/c.py'));
        await agent.toggleExclude();
        assert.equal(state.updates[0].value.at(-1), 'a/b/c.py');
        assert.doesNotMatch(JSON.stringify(state.updates), /home|etu/);
    });

    await t.test('an open window is sealed and its session ended before the setting is written', async () => {
        const { agent, sealed } = fresh();
        const document = inProject('src/main.go');
        vscode.workspace.textDocuments = [document];
        double.front(agent, document);
        double.type(agent, document, 0, 'package main');
        assert.equal(agent.sensors.size, 1);
        const order = [];
        const config = vscode.workspace.getConfiguration;
        vscode.workspace.getConfiguration = (...args) => {
            const made = config(...args);
            const update = made.update;
            if (update) made.update = (...rest) => { order.push(`update with ${sealed.length} window sealed`); return update(...rest); };
            return made;
        };
        try {
            await agent.toggleExclude();
        } finally {
            vscode.workspace.getConfiguration = config;
        }
        assert.deepEqual(order, ['update with 1 window sealed']);
        assert.equal(sealed[0].window.why, 'end', 'as pausing does: the session is over');
        assert.equal(agent.sensors.size, 0);
        // And nothing typed afterwards is measured.
        double.type(agent, document, 12, ' // suite');
        assert.equal(agent.sensors.size, 0);
        assert.equal(sealed.length, 1);
    });

    await t.test('measured again: its own entry is taken out, where it is', async () => {
        const { agent, bar } = fresh();
        const document = inProject('brouillon/notes.md');
        double.front(agent, document);
        await agent.toggleExclude();
        state.updates.length = 0;
        assert.deepEqual(await agent.toggleExclude(), { done: 'included', name: 'projet/brouillon/notes.md' });
        assert.deepEqual(state.updates, [{ key: 'exclude', value: [...DEFAULTS], target: TARGET.WorkspaceFolder }]);
        assert.equal(agent.front.reason, null);
        assert.match(bar.text, /0 fichier$/);
    });

    await t.test('an entry written by hand at another scope is taken out of that scope', async () => {
        for (const [scope, target] of [['workspace', TARGET.Workspace], ['global', TARGET.Global]]) {
            const { agent } = fresh();
            state.exclude[scope] = ['**/dist/**', 'notes.md'];
            double.front(agent, inProject('notes.md'));
            assert.equal((await agent.toggleExclude()).done, 'included');
            assert.deepEqual(state.updates, [{ key: 'exclude', value: ['**/dist/**'], target }], scope);
        }
    });

    await t.test('excluded by a broader pattern: said, with the pattern, and nothing is written', async () => {
        const { agent, bar } = fresh();
        double.front(agent, inProject('node_modules/left-pad/index.js'));
        assert.deepEqual(await agent.toggleExclude(),
            { done: 'pattern', name: 'projet/node_modules/left-pad/index.js', pattern: '**/node_modules/**' });
        assert.deepEqual(state.updates, []);
        assert.match(bar.text, /fichier exclu/);
    });

    await t.test('its own entry and a broader pattern: the pattern still excludes it, and that is what is said', async () => {
        const { agent } = fresh();
        state.exclude.folder = [...DEFAULTS, 'dist/app.js'];
        double.front(agent, inProject('dist/app.js'));
        assert.equal((await agent.toggleExclude()).pattern, '**/dist/**');
        assert.deepEqual(state.updates, []);
    });

    await t.test('an untrusted workspace: its setting is not read, so none is written', async () => {
        const { agent } = fresh();
        vscode.workspace.isTrusted = false;
        double.front(agent, inProject('src/main.go'));
        assert.deepEqual(await agent.toggleExclude(), { done: 'untrusted', name: 'projet/src/main.go' });
        assert.deepEqual(state.updates, []);
        assert.equal(agent.front.reason, null, 'the file is still measured, and still said to be');
    });

    await t.test('nothing of a project in front: nothing to exclude', async () => {
        for (const document of [undefined, textDocument('/home/etu/ailleurs/notes.md'), textDocument('Untitled-1', '', { scheme: 'untitled', untitled: true })]) {
            const { agent } = fresh();
            double.front(agent, document);
            assert.deepEqual(await agent.toggleExclude(), { done: 'none' });
            assert.deepEqual(state.updates, []);
        }
    });
});

test('what the bar says of the account and of the queue', async (t) => {
    const window_ = (at) => ({ documentId: 'vscode:abcd:a.go', documentName: 'projet/a.go', session: 'p3Vq0hJmR2aXw9LkT1yZ5g', window: { at } });

    // The queue as the engine client mirrors it, without sending anything.
    async function queued(agent, ...items) {
        await agent.engine.withLock(async () => {
            await agent.engine.reconcile();
            for (const item of items) await agent.engine.appendQueue(item);
        });
        agent.refreshStatus();
    }

    await t.test('an exempt account: the bar does not read as a measurement running', () => {
        const { agent, bar } = fresh({ global: { config: { exempt: true } } });
        double.front(agent, inProject('src/main.go'));
        assert.equal(bar.text, '$(certimens-nib) Certimens : dispensé de mesure');
        assert.equal(bar.tooltip, "Votre compte est dispensé de mesure : rien n'est envoyé à Certimens.");
    });

    await t.test('windows waiting: how many, and since when in the tooltip', async () => {
        const { agent, bar } = fresh();
        const today = new Date();
        today.setHours(9, 5, 0, 0);
        await queued(agent, window_(today.getTime() + 60_000), window_(today.getTime()));
        assert.equal(bar.text, '$(sync) Certimens : 2 en attente');
        assert.equal(bar.tooltip, 'Mesures en attente : 2, depuis 09:05');
    });

    await t.test('a retry the engine scheduled is in the tooltip too', async () => {
        const { agent, bar } = fresh();
        await agent.engine.setStatus({ state: 'offline', message: 'status 429', reached: true, retryAt: Date.now() + 120_000 });
        await queued(agent, window_(Date.now()));
        // An instant that falls on another day than today is dated, which is what a run two
        // minutes before midnight gets: the hour is asserted, the date before it is allowed.
        assert.match(bar.tooltip, /^Mesures en attente : 1, depuis (?:[^:]+, )?\d\d:\d\d Certimens demande d'attendre : nouvel essai à (?:[^:]+, )?\d\d:\d\d\.$/);
    });

    await t.test('an unmeasured file in front keeps its reason, and the queue goes under it', async () => {
        const { agent, bar } = fresh();
        double.front(agent, textDocument('/home/etu/ailleurs/notes.md'));
        await queued(agent, window_(Date.now()));
        assert.match(bar.text, /hors projet/);
        assert.match(bar.tooltip, /aucun dossier ouvert[^]*\nMesures en attente : 1, depuis/);
    });

    await t.test('a token about to expire is announced once since the editor started', () => {
        const soon = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
        const { agent } = fresh({ global: { config: { tokenId: 'tok-1', tokenExpiresAt: soon } } });
        agent.refreshStatus();
        agent.refreshStatus();
        double.front(agent, inProject('src/main.go'));
        const warned = state.shown.filter(([kind]) => kind === 'warn');
        assert.equal(warned.length, 1);
        assert.match(warned[0][1], /^Votre connexion à Certimens expire dans 5 jours/);
    });

    await t.test('not announced far ahead, nor to nobody', () => {
        const far = new Date(Date.now() + 100 * 24 * 60 * 60 * 1000).toISOString();
        const soon = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
        fresh({ global: { config: { tokenId: 'tok-1', tokenExpiresAt: far } } }).agent.refreshStatus();
        fresh({ signedIn: false, global: { config: { tokenId: 'tok-1', tokenExpiresAt: soon } } }).agent.refreshStatus();
        assert.deepEqual(state.shown, []);
    });

    // What a sign-out ends of the panel: a pairing still waiting for its code.
    const done = [];
    const panel = { stopPairing: () => done.push('pairing') };

    await t.test('signing out with windows waiting asks first, with their number at the click', async () => {
        const { agent } = fresh();
        done.length = 0;
        await queued(agent, window_(Date.now()), window_(Date.now()), window_(Date.now()));
        agent.engine.drain = () => { done.push('drain'); return Promise.resolve(); };
        agent.engine.logout = () => { done.push('logout'); return Promise.resolve(true); };

        // Turned down — Escape, or the editor's own Cancel: nothing happens at all.
        state.answer = undefined;
        await logout(agent, panel);
        assert.deepEqual(done, []);
        const [kind, message, options, action] = state.shown[0];
        assert.equal(kind, 'warn');
        assert.equal(message, "Mesures pas encore envoyées : 3. Elles seront perdues. Se déconnecter quand même ?");
        assert.deepEqual(options, { modal: true });
        assert.equal(action, 'Se déconnecter');

        // Taken: the order that was there before — seal, try to send, revoke and clear.
        state.answer = 'Se déconnecter';
        await logout(agent, panel);
        assert.deepEqual(done, ['pairing', 'drain', 'logout']);
    });

    await t.test('with an empty queue it asks nothing', async () => {
        const { agent } = fresh();
        done.length = 0;
        agent.engine.drain = () => { done.push('drain'); return Promise.resolve(); };
        agent.engine.logout = () => { done.push('logout'); return Promise.resolve(true); };
        await logout(agent, panel);
        assert.deepEqual(done, ['pairing', 'drain', 'logout']);
        assert.deepEqual(state.shown.map(([kind]) => kind), ['info'], 'only the confirmation that it is done');
    });
});

test('handing in: the picker says which assignments still take a copy, and turns the others down', async (t) => {
    const PAST = '2020-01-15T10:00:00Z';
    const FUTURE = '2999-03-20T10:00:00Z';
    const ASSIGNMENTS = [
        { id: 'open', title: 'TP noté', deadline: FUTURE, class_name: 'L1' },
        { id: 'overdue', title: 'TP rendu', deadline: PAST },
        { id: 'closed', title: 'TP fermé', deadline: FUTURE, mine_can_hand_in: false },
        { id: 'exam', title: 'Partiel', deadline: FUTURE, exam_minutes: 120 },
        { id: 'free', title: 'Projet libre', deadline: null },
    ];
    // An agent whose engine answers as a student's would, and records what was handed in.
    function handingIn() {
        const made = fresh();
        double.front(made.agent, inProject('src/main.go', 'package main'));
        const submitted = [];
        Object.assign(made.agent.engine, {
            createFileFor: () => Promise.resolve({ engineId: 'engine-1', existed: true }),
            drain: () => Promise.resolve(),
            fileInfo: () => Promise.resolve({ engineId: 'engine-1', file: { assignment_deadline: null } }),
            uploadDocument: () => Promise.resolve(null),
            listAssignments: () => Promise.resolve(ASSIGNMENTS),
            submitDocument: (engineId, id) => {
                submitted.push(id);
                return Promise.resolve({ assignment_id: id });
            },
        });
        return { ...made, submitted };
    }
    const choose = (id) => (items) => items.find((item) => item.assignment.id === id);

    await t.test('every assignment is listed; those closed to a copy carry a lock', async () => {
        const { agent } = handingIn();
        await submit(agent);
        const { items } = state.picks[0];
        // By deadline — the one gone by first —, the one without a deadline last.
        assert.deepEqual(items.map((item) => item.assignment.id), ['overdue', 'open', 'closed', 'exam', 'free']);
        const label = (id) => items.find((item) => item.assignment.id === id);
        assert.match(label('overdue').label, /échéance passée/);
        assert.equal(label('closed').label, 'TP fermé — fermé, rendu impossible');
        assert.match(label('exam').label, /^Partiel — examen de 120 min, à passer dans l’éditeur Certimens/);
        assert.equal(label('free').label, 'Projet libre');
        assert.deepEqual(items.map((item) => item.iconPath && item.iconPath.id), ['lock', undefined, 'lock', undefined, undefined]);
        assert.equal(label('open').description, 'L1');
    });

    for (const [id, message] of [
        ['overdue', "l'échéance de ce devoir est passée — demandez à l'enseignant de la repousser"],
        ['closed', "vous n'êtes pas rattaché à ce devoir"],
    ]) {
        await t.test(`${id}: turned down on the way out, with the sentence that says why`, async () => {
            const { agent, submitted } = handingIn();
            state.pick = choose(id);
            await assert.rejects(submit(agent), { status: 403, message });
            assert.deepEqual(submitted, []);
        });
    }

    // The student may take minutes to choose, and the account is every window's.
    for (const [step, sent] of [['createFileFor', []], ['fileInfo', []], ['uploadDocument', ['uploadDocument']], ['listAssignments', ['uploadDocument']]]) {
        await t.test(`the account changed during ${step}: nothing more leaves under the next one`, async () => {
            const { agent, context, submitted } = handingIn();
            const left = [];
            for (const name of ['createFileFor', 'fileInfo', 'uploadDocument', 'listAssignments']) {
                const usual = agent.engine[name];
                agent.engine[name] = async (...args) => {
                    if (name === 'uploadDocument') left.push(name);
                    if (name === step) await context.globalState.update('accountEpoch', 7);
                    return usual(...args);
                };
            }
            state.pick = choose('open');
            await assert.rejects(submit(agent), { code: 'account_changed' });
            assert.deepEqual([left, submitted], [sent, []]);
        });
    }

    await t.test('an exam stays a choice', async () => {
        const { agent, submitted } = handingIn();
        state.pick = choose('exam');
        await submit(agent);
        assert.deepEqual(submitted, ['exam']);
    });
});

test('the editor\'s telemetry setting is what the engine client asks', () => {
    const { agent } = fresh();
    assert.equal(agent.engine.telemetryEnabled(), true);
    vscode.env.isTelemetryEnabled = false;
    assert.equal(agent.engine.telemetryEnabled(), false, 'read at each count, not once');
    agent.engine.count('started');
    assert.equal(agent.context.globalState.get('telemetry'), undefined);
});

// What `activate` returns is handed to any other extension that asks for this one's exports, and
// the agent reads the token.
test('activate() exposes the agent to the host suite, and to nobody else', async () => {
    const { vscode: editor, extension } = double;
    const registrar = (on) => new Proxy(on, { get: (target, key) => target[key] ?? (/^(on|register)/.test(String(key)) ? () => ({ dispose() {} }) : undefined) });
    const { workspace, window, env, commands } = editor;
    const realFetch = globalThis.fetch;
    globalThis.fetch = () => Promise.reject(new Error('no network in a test'));
    Object.assign(editor, {
        workspace: registrar(workspace), window: registrar(window), commands: registrar({}),
        env: registrar({ ...env, uiKind: editor.UIKind.Web, isTelemetryEnabled: false }),
        ExtensionMode: { Production: 1, Development: 2, Test: 3 },
    });
    try {
        for (const [mode, exposed] of [['Production', false], ['Development', false], ['Test', true]]) {
            const { context } = fresh({ signedIn: false });
            context.extensionMode = editor.ExtensionMode[mode];
            const returned = extension.activate(context);
            await extension.deactivate();
            if (exposed) assert.ok(returned.agent instanceof extension.Agent);
            else assert.equal(returned, undefined, mode);
        }
    } finally {
        globalThis.fetch = realFetch;
        Object.assign(editor, { workspace, window, env, commands });
        delete editor.ExtensionMode;
    }
});

test('a file closed under one account is not said closed under the next', async (t) => {
    const closed = async () => {
        const made = fresh();
        const document = inProject('src/main.go');
        double.front(made.agent, document);
        const { documentId } = made.agent.front.identity;
        await made.agent.engine.local.set('engineIds', { [documentId]: 'engine-1' });
        await made.agent.engine.noteClosed(documentId, 'engine-1');
        assert.equal(made.agent.front.reason, 'closed');
        return { ...made, document, documentId };
    };
    const measured = ({ agent, document }) => {
        double.type(agent, document, 0, 'x');
        assert.equal(agent.front.reason, null);
        assert.equal(agent.sensors.size, 1);
    };
    await t.test('signed out here, then somebody else', async () => {
        const made = await closed();
        await made.agent.engine.logout();
        assert.equal(made.agent.front.reason, null);
        await made.context.globalState.update('signedIn', true);
        measured(made);
    });
    await t.test('changed in another window', async () => {
        const made = await closed();
        await made.context.globalState.update('accountEpoch', 1);
        measured(made);
    });
    await t.test('the engine document deleted, and replaced', async () => {
        const made = await closed();
        await made.agent.engine.forget(made.documentId);
        measured(made);
    });
});

test('a document its author closed is measured no more, and the bar says so', async () => {
    const { agent, bar, sealed } = fresh();
    const document = inProject('src/main.go');
    double.front(agent, document);
    double.type(agent, document, 0, 'package a');
    const { documentId } = agent.front.identity;
    assert.equal(agent.sensors.size, 1);
    await agent.engine.local.set('engineIds', { [documentId]: 'engine-1' });
    await agent.engine.noteClosed(documentId, 'engine-1');
    assert.equal(agent.sensors.size, 0, 'its sensor ended');
    assert.equal(agent.front.reason, 'closed');
    assert.equal(bar.text, '$(lock) Certimens : document clôturé');
    assert.match(bar.tooltip, /C’est définitif/);
    const before = sealed.length;
    double.type(agent, document, 9, 'bc');
    agent.flushAll('manual');
    assert.equal(agent.sensors.size, 0);
    assert.equal(sealed.length, before);
    await assert.rejects(() => submit(agent), /ce document est clôturé/);
    // The other files go on.
    const other = inProject('src/b.go');
    double.front(agent, other);
    double.type(agent, other, 0, 'x');
    assert.equal(agent.sensors.size, 1);
});

// A sensor carries a session, a rank and a reading of the text: none of them goes on under
// another account (SECURITY.md, the fifth promise).
test('the files being measured belong to the account that was signed in', async (t) => {
    const writing = () => {
        const made = fresh();
        const document = inProject('src/main.go');
        double.front(made.agent, document);
        double.type(made.agent, document, 0, 'package a');
        return { ...made, document };
    };

    await t.test('changed in another window: the open session ends, its window goes to nobody', async () => {
        const { agent, sealed, context, document } = writing();
        await context.globalState.update('accountEpoch', 1);
        const before = agent.sensors.get(document.uri.toString());
        double.type(agent, document, 9, 'bc');
        assert.deepEqual(sealed, []);
        const after = agent.sensors.get(document.uri.toString());
        assert.notEqual(after, before);
        agent.flushAll('manual');
        assert.equal(sealed.length, 1);
        assert.deepEqual([sealed[0].window.seq, sealed[0].window.sum.keys], [0, 2], 'the count starts again');
    });

    await t.test('and its idle timer, ringing before the next keystroke, queues nothing', async () => {
        const { agent, sealed, context, document } = writing();
        await context.globalState.update('accountEpoch', 1);
        agent.sensors.get(document.uri.toString()).flush('idle');
        assert.deepEqual(sealed, []);
    });

    await t.test('about to change here: sealed and ended first', () => {
        const { agent, sealed } = writing();
        agent.engine.endSessions();
        assert.deepEqual([sealed.length, sealed[0].window.why, agent.sensors.size], [1, 'end', 0]);
    });

    await t.test('a suspension does not reach the next account', async () => {
        const { agent, context } = writing();
        await agent.setPaused(true);
        await agent.engine.logout();
        await context.globalState.update('signedIn', true);
        assert.equal(agent.paused(), false);
        assert.equal(agent.measuring(), true);
    });
});

// The sending status is this workspace's own, and a sign-out made in another window is known
// here before anything wrote it: the bar asks the session itself.
test('signed out, the bar never reads as a measurement running', () => {
    const { agent, bar } = fresh({ signedIn: false });
    double.front(agent, inProject('src/main.go'));
    assert.equal(agent.engine.status().state, 'idle', 'nothing has written "nobody is signed in" yet');
    assert.match(bar.text, /non connecté|hors ligne|connect/i);
    assert.doesNotMatch(bar.text, /fichier/);
    assert.doesNotMatch(bar.tooltip, /Mesure active/);
});

test('signing out with nobody signed in ends nothing and says so', async () => {
    const { agent, context } = fresh({ signedIn: false });
    const done = [];
    const panel = { stopPairing: () => done.push('pairing') };
    agent.engine.drain = () => { done.push('drain'); return Promise.resolve(); };
    agent.engine.logout = () => { done.push('logout'); return Promise.resolve(false); };
    await logout(agent, panel);
    assert.deepEqual(done, ['pairing'], 'a pairing still waiting is ended; nothing else is');
    assert.deepEqual(state.shown, [['info', "Certimens : aucun compte n'est connecté sur ce poste."]]);
    assert.equal(context.globalState.get('accountEpoch'), undefined, 'no account ended: the other windows keep their state');
});

// `certimens.exclude` is the one lever a student has to keep a path away from the engine: a
// measured file moved under it must not carry its new path there.
test('a measured file moved to an excluded path: the engine is not told the new path', async (t) => {
    const uri = (path) => inProject(path).uri;
    const moved = (agent) => {
        const calls = [];
        agent.engine.moveFile = (...args) => { calls.push(args); return Promise.resolve(); };
        agent.engine.drain = () => Promise.resolve();
        return calls;
    };

    await t.test('to a path of the project: everything known follows it', () => {
        const { agent } = fresh();
        const calls = moved(agent);
        agent.onRename({ files: [{ oldUri: uri('src/tp1.py'), newUri: uri('src/tp-final.py') }] });
        assert.equal(calls.length, 1);
        assert.equal(calls[0][2], 'projet/src/tp-final.py');
    });

    await t.test('to a path the list excludes: nothing is moved, nothing is named', () => {
        const { agent } = fresh();
        state.exclude.folder = [...DEFAULTS, 'brouillons/**'];
        const calls = moved(agent);
        agent.onRename({ files: [{ oldUri: uri('src/tp1.py'), newUri: uri('brouillons/notes-perso.py') }] });
        assert.deepEqual(calls, []);
    });

    await t.test('a folder moved under an excluded one likewise', () => {
        const { agent } = fresh();
        const calls = moved(agent);
        agent.onRename({ files: [{ oldUri: uri('src'), newUri: uri('dist/src') }] });
        assert.deepEqual(calls, []);
    });
});

// What leaves is `project/path`. A home folder's name is the name of the student's account, and
// the root of a disk has none: the path inside stands alone.
test('a home folder or a disk root opened as the project lends no name to its files', () => {
    const { documentNameOf } = double.extension;
    const folder = (path, { scheme = 'file', name = path.split('/').filter(Boolean).at(-1) || '' } = {}) =>
        ({ name, uri: { scheme, path, fsPath: path } });
    const personal = [
        folder('/home/jean.dupont'), folder('/home/jean.dupont/'), folder('/Users/Jean Dupont'), folder('/root'),
        folder('/c:/Users/Jean Dupont'), folder('/C:/Users/jdupont'), folder('/'), folder('/d:', { name: 'd:' }), folder('/d:/', { name: 'd:' }),
        folder('/home/etu', { scheme: 'vscode-remote' }),
        folder(require('node:os').homedir().replace(/\\/g, '/')),
    ];
    for (const one of personal) assert.equal(documentNameOf(one, 'Documents/tp/main.py'), 'Documents/tp/main.py', one.uri.path);
    const projects = [
        folder('/home/jean.dupont/tp-go'), folder('/srv/cours/tp'), folder('/c:/Users/Jean/Documents/tp'), folder('/home'),
        folder('/data/home/x', { scheme: 'vscode-remote' }),
    ];
    for (const one of projects) assert.equal(documentNameOf(one, 'src/main.py'), `${one.name}/src/main.py`, one.uri.path);

    // And through the host: nothing of the account in what a sensor is named.
    const { agent } = fresh();
    const folders = state.folders;
    state.folders = [{ name: 'jean.dupont', uri: { scheme: 'file', path: '/home/jean.dupont', toString: () => 'file:///home/jean.dupont' } }];
    try {
        const { identity } = agent.locate(textDocument('/home/jean.dupont/Documents/tp/main.py').uri);
        assert.equal(identity.documentName, 'Documents/tp/main.py');
        assert.doesNotMatch(JSON.stringify(identity), /jean/);
    } finally {
        state.folders = folders;
    }
});

// The editor gives `deactivate` a few seconds. What was sealed there is written first — the
// call in flight is cut short, since it holds the lock — and the engine is only tried after.
test('deactivate() writes what it sealed before it tries the engine', async () => {
    const { vscode: editor, extension } = double;
    const registrar = (on) => new Proxy(on, { get: (target, key) => target[key] ?? (/^(on|register)/.test(String(key)) ? () => ({ dispose() {} }) : undefined) });
    const { workspace, window, env, commands } = editor;
    const realFetch = globalThis.fetch;
    globalThis.fetch = () => Promise.reject(new Error('no network in a test'));
    Object.assign(editor, {
        workspace: registrar(workspace), window: registrar(window), commands: registrar({}),
        env: registrar({ ...env, uiKind: editor.UIKind.Web, isTelemetryEnabled: false }),
        ExtensionMode: { Production: 1, Development: 2, Test: 3 },
    });
    try {
        const { context } = fresh();
        context.extensionMode = editor.ExtensionMode.Test;
        const { agent } = extension.activate(context);
        const order = [];
        const { stop, settled, drain } = agent.engine;
        agent.flushAll = (reason) => order.push(`seal:${reason}`);
        agent.engine.stop = () => { order.push('stop'); return stop.call(agent.engine); };
        agent.engine.settled = () => settled.call(agent.engine).then(() => order.push('written'));
        agent.engine.drain = (...args) => { order.push('send'); return drain.apply(agent.engine, args); };
        await extension.deactivate();
        assert.deepEqual(order, ['seal:deactivate', 'stop', 'written', 'send']);
        // The pairing in flight goes with the extension: the panel is among what is disposed.
        const panel = context.subscriptions.find((entry) => entry && typeof entry.stopPairing === 'function');
        assert.ok(panel, 'the panel is disposed with the extension');
        let revoked = 0;
        panel.pairing = { engineUrl: 'https://engine.test', grant: { token: 't', tokenId: 'i' } };
        panel.pairTimer = setTimeout(() => assert.fail('the pairing kept asking'), 5);
        panel.agent.engine.revoke = () => { revoked++; return Promise.resolve(true); };
        panel.dispose();
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(panel.pairing, null);
        assert.equal(revoked, 1, 'a token handed and not adopted is given back');
    } finally {
        globalThis.fetch = realFetch;
        Object.assign(editor, { workspace, window, env, commands });
        delete editor.ExtensionMode;
    }
});
