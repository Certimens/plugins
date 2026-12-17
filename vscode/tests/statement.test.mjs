// The statement of the assignment a file answers (src/statement.js, and what src/engine.js and
// src/extension.js do with it): the description a teacher wrote, read as text in a read-only
// document beside the file, and its handouts handed to the system's viewer.
//
// **The cases of `CASES` are the same in the five agents** — `browser/tests/rules.test.mjs`
// (which the Word add-in shares), `libreoffice/tests/test_statement.py` and the JetBrains
// plugin's `StatementTest.kt` hold them too: a description must read the same in each.
//
// The editor is a double (tests/editor-double.mjs). That the real one opens the document to the
// side without taking the focus, and that the system opens the handout, is tests/host and
// TESTING.md's to say.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { editorDouble, textDocument } from './editor-double.mjs';

const require = createRequire(import.meta.url);
const double = editorDouble();
const { vscode, state } = double;
const { showStatement, pickHandout, openHandout } = double.extension;
const { Engine, HttpError } = require('../src/engine.js');
const { setLanguage } = require('../src/i18n.js');
const { statementText, statementOf, statementPage, handoutFileName, formatSize, examTools, examHere, STATEMENT_MAX_HTML, STATEMENT_MAX_BYTES, HANDOUT_EXTENSIONS } = require('../src/statement.js');

setLanguage('fr');

const CASES = [
    ['<p>Rédigez une <strong>dissertation</strong>.</p><p>Deux parties&nbsp;: A &amp; B.</p>',
        'Rédigez une dissertation.\n\nDeux parties\u00a0: A & B.'],
    ['<ul><li><p>Un</p></li><li>Deux<br>suite</li></ul><ol><li>Trois</li></ol>', '- Un\n- Deux\nsuite\n\n- Trois'],
    ['<p>Voir <a href="https://exemple.fr/a?b=1&amp;c=2">le corpus</a> et <a href="https://x.fr">https://x.fr</a> et <a href="javascript:alert(1)">ici</a></p>',
        'Voir le corpus (https://exemple.fr/a?b=1&c=2) et https://x.fr et ici'],
    ['<script>alert(1)</script><p>ok</p><style>p{}</style><img src=x onerror=alert(1)>fin', 'ok\n\nfin'],
    ['&lt;b&gt;gras&lt;/b&gt; &amp;lt; &#233; &#xE9; &#0; &#xD800; &bogus;', '<b>gras</b> &lt; é é &#0; &#xD800; &bogus;'],
    ['a < b et c > d <', 'a < b et c > d <'],
    ['<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>', 'A\tB\n1\t2'],
    ['<h2>Titre</h2>\n\n<p>Texte\n  sur deux lignes</p><!-- note --><div>bloc</div>', 'Titre\n\nTexte sur deux lignes\n\nbloc'],
    ['<p>un</p><p></p><p><br></p><p>deux</p><br><br><br><br>trois', 'un\n\ndeux\n\ntrois'],
    ['avant\u202eaprès\u0007 fin', 'avantaprès fin'],
    ['<p>&nbsp;</p><p>Sujet\u00a0: <b>A</b>\u00a0</p>', 'Sujet\u00a0: A'],
    ['   <p> </p> ', ''],
    ['', ''],
];

test('a description becomes text', async (t) => {
    await t.test('blocks are line breaks, items are lines, the rest is dropped, entities are decoded once', () => {
        for (const [html, text] of CASES) assert.equal(statementText(html), text, html);
    });

    await t.test('what is not a string is no statement', () => {
        for (const value of [null, undefined, 12, {}, ['<p>x</p>']]) assert.equal(statementText(value), '');
    });

    await t.test('nothing a server sends makes it rescan, and what is read of it is bounded', () => {
        const started = Date.now();
        assert.equal(statementText('<a'.repeat(100000)), '<a'.repeat(100000));
        statementText('<'.repeat(STATEMENT_MAX_HTML) + '>');
        statementText('<script>'.repeat(30000));
        statementText('<a href="https://x">'.repeat(10000) + '</a>'.repeat(10000));
        assert.ok(Date.now() - started < 2000);
        assert.equal(statementText('x'.repeat(STATEMENT_MAX_HTML + 10)).length, STATEMENT_MAX_HTML);
    });
});

const ASSIGNMENT = { id: 'assign-1', title: 'Dissertation', deadline: '2026-12-18T17:00:00Z', description: '<p>Rédigez <em>deux</em> parties.</p><ul><li>Un</li></ul>' };
const HANDOUTS = [{ id: 'att-1', name: 'sujet.pdf', content_type: 'application/pdf', size: 2048 }, { id: 'att-2', name: 'outil.exe', size: 10 }];

test('the page the read-only document shows', async (t) => {
    const due = new Date(ASSIGNMENT.deadline).toLocaleString('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

    await t.test('the title, the deadline, the text, then the handouts by name and size', () => {
        assert.equal(statementPage(statementOf(ASSIGNMENT, HANDOUTS)),
            `Dissertation\nÀ rendre avant le ${due}\n\nRédigez deux parties.\n\n- Un\n\nPièces jointes\n- sujet.pdf (2 Kio)\n- outil.exe (10 o)\n`);
    });

    await t.test('an exam the teacher has not started says so, instead of an empty page', () => {
        const page = statementPage(statementOf({ title: 'Partiel', description: '', exam_minutes: 90, exam_waiting: true }, []));
        assert.equal(page, 'Partiel\nÉpreuve de 90 min\n\nCette épreuve s’écrit dans l’éditeur Certimens. Écrire ici sera signalé à votre enseignant.\n\nL’épreuve n’a pas encore commencé.\n');
    });

    await t.test('an exam says, under its heading, whether it may be written in this editor', () => {
        const page = (exam) => statementPage(statementOf({ title: 'Partiel', description: '<p>Sujet.</p>', exam_minutes: 90, exam }, [])).split('\n\n')[1];
        const here = 'Cette épreuve peut s’écrire ici. Quitter le document et coller un texte sont mesurés, et montrés à votre enseignant.';
        const editor = 'Cette épreuve s’écrit dans l’éditeur Certimens. Écrire ici sera signalé à votre enseignant.';
        assert.equal(page({ agents: ['webapp', 'vscode'] }), here);
        // The default the engine reads when the rules were never set, and whatever is no list.
        for (const exam of [{ agents: ['webapp'] }, null, undefined, {}, { agents: 'vscode' }, { agents: [] }, { agents: ['excel', 12, null] }, 'vscode']) {
            assert.equal(page(exam), editor, JSON.stringify(exam));
        }
        // Other tools allowed: named as the Certimens space names them, in a fixed order.
        assert.equal(page({ agents: ['jetbrains', 'word', 'webapp', '<b>x</b>'] }),
            'Cette épreuve s’écrit avec : Éditeur Certimens, Complément Word, Plugin JetBrains. Écrire ici sera signalé à votre enseignant.');
        assert.equal(page({ agents: ['browser', 'libreoffice'] }),
            'Cette épreuve s’écrit avec : Extension de navigateur, Extension LibreOffice Writer. Écrire ici sera signalé à votre enseignant.');
        // Work that is not an exam says nothing of it, whatever list it carries.
        assert.equal(statementPage(statementOf({ title: 'TP', description: '<p>Sujet.</p>', exam: { agents: ['vscode'] } }, [])), 'TP\n\nSujet.\n');
        assert.deepEqual(examTools({ exam: { agents: ['vscode', 'webapp', 'vscode'] } }), ['webapp', 'vscode']);
        assert.equal(examHere(examTools({ exam: { agents: ['vscode'] } })), true);
        assert.equal(examHere(examTools({})), false);
        setLanguage('en');
        try {
            assert.equal(page({ agents: ['vscode'] }), 'This exam can be written here. Leaving the document and pasting are measured, and shown to your teacher.');
            assert.equal(page(null), 'This exam must be written in the Certimens editor. Writing here will be flagged to your teacher.');
            assert.equal(page({ agents: ['word', 'webapp'] }), 'This exam must be written with: Certimens editor, Word add-in. Writing here will be flagged to your teacher.');
        } finally {
            setLanguage('fr');
        }
    });

    await t.test('nothing written and nothing attached says so too; handouts alone are a statement', () => {
        assert.equal(statementPage(statementOf({ title: 'TP' }, [])), 'TP\n\nCe devoir n’a pas d’énoncé rédigé.\n');
        assert.equal(statementPage(statementOf({ title: 'TP' }, [HANDOUTS[0]])), 'TP\n\nPièces jointes\n- sujet.pdf (2 Kio)\n');
        // An assignment without a title is still headed.
        assert.match(statementPage(statementOf({}, [])), /^Énoncé\n/);
    });

    await t.test('in English when the interface is', () => {
        setLanguage('en');
        try {
            assert.equal(statementPage(statementOf({ title: 'Midterm', exam_minutes: 60, exam_waiting: true }, [])),
                'Midterm\n60-minute exam\n\nThis exam must be written in the Certimens editor. Writing here will be flagged to your teacher.\n\nThe exam has not started yet.\n');
            assert.equal(formatSize(1.5 * 1024 * 1024), '1.5 MiB');
        } finally {
            setLanguage('fr');
        }
    });

    await t.test('nothing is trusted for its shape', () => {
        const statement = statementOf({ title: 42, deadline: 'demain', exam_minutes: '120', description: { html: 'x' } }, [
            null, 'att', { id: '../auth/me', name: 'x.pdf' }, { id: 'att-2', name: '' }, { id: 'att-3', name: 'a\nb.pdf', size: -1 },
        ]);
        assert.deepEqual(statement, {
            title: '', deadline: '', examMinutes: null, examTools: ['webapp'], waiting: false, text: '',
            attachments: [{ id: 'att-3', name: 'a b.pdf', size: null }],
        });
    });
});

test('the name a handout is written under', async (t) => {
    await t.test('a name and nothing of a path, of a type a teacher may attach', () => {
        assert.equal(handoutFileName('sujet.pdf'), 'sujet.pdf');
        assert.equal(handoutFileName('Corpus Été.DOCX'), 'Corpus Été.docx');
        assert.equal(handoutFileName('../../etc/x.PDF'), '_.._etc_x.pdf');
        assert.equal(handoutFileName('a/b\\c:d.png'), 'a_b_c_d.png');
        assert.equal(handoutFileName('...caché.txt'), 'caché.txt');
        assert.equal(handoutFileName('x'.repeat(400) + '.pdf').length, 124);
    });

    await t.test('anything a system would run, or that is no document, is not opened', () => {
        for (const name of ['outil.exe', 'a.pdf.exe', 'run.bat', 'x.desktop', 'x.sh', 'x.lnk', 'x.html', 'x.svg', 'x.js', '.pdf', 'pdf', 'sans extension', '', null, 12]) {
            assert.equal(handoutFileName(name), '', String(name));
        }
        // The list is the engine's own, and holds nothing that executes.
        for (const extension of ['exe', 'bat', 'cmd', 'sh', 'html', 'htm', 'svg', 'js', 'jar', 'lnk', 'desktop', 'app']) {
            assert.equal(HANDOUT_EXTENSIONS.has(extension), false, extension);
        }
    });
});

// --- the engine client ---

function json(body, { status = 200 } = {}) {
    return {
        ok: status >= 200 && status < 300, status, statusText: 'status ' + status,
        headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: () => Promise.resolve(body),
    };
}

function file(bytes, { type = 'application/pdf', length = bytes.length } = {}) {
    const sent = { 'content-type': type, 'content-length': String(length) };
    return {
        ok: true, status: 200, statusText: 'OK',
        headers: { get: (name) => sent[String(name).toLowerCase()] ?? null },
        arrayBuffer: () => Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
        json: () => Promise.reject(new SyntaxError('not JSON')),
    };
}

const BASE = 'https://engine.test/api/assignments/assign-1';

function engine(table, stored = {}) {
    const calls = [];
    const map = new Map(Object.entries({ signedIn: true, config: { engineUrl: 'https://engine.test' }, engineIds: { 'vscode:abcd:a.go': 'engine-1' }, ...stored }));
    const store = {
        map,
        get: (key, fallback) => (map.has(key) ? map.get(key) : fallback),
        set: (key, value) => {
            if (value === undefined) map.delete(key);
            else map.set(key, value);
            return Promise.resolve();
        },
    };
    const instance = new Engine({
        store,
        secrets: { get: () => Promise.resolve('api-token'), set: () => Promise.resolve(), delete: () => Promise.resolve() },
        userAgent: 'Certimens-VSCode/0.0.0 (test)', version: '1.4.2', hostLanguage: 'fr',
        schedule: () => 0, cancel: () => {},
        fetch: (url, init) => {
            calls.push({ url, method: init.method, headers: init.headers, redirect: init.redirect });
            if (Object.hasOwn(table, url)) return Promise.resolve(typeof table[url] === 'function' ? table[url]() : table[url]);
            if (url.endsWith('/api/auth/me')) return Promise.resolve(json({ email: 'a@b.fr', role: 'student' }));
            return Promise.resolve(json({ error: 'not found', code: 'not_found' }, { status: 404 }));
        },
    });
    return { instance, calls, store };
}

test('the engine client reads the statement', async (t) => {
    await t.test('the description comes back as text, with the handouts', async () => {
        const { instance, calls } = engine({ [BASE]: json(ASSIGNMENT), [BASE + '/attachments']: json(HANDOUTS) });
        const statement = await instance.readStatement('assign-1');
        assert.equal(statement.text, 'Rédigez deux parties.\n\n- Un');
        assert.deepEqual(statement.attachments.map((a) => a.id), ['att-1', 'att-2']);
        for (const call of calls) {
            assert.equal(call.method, 'GET');
            assert.equal(call.headers.Authorization, 'Bearer api-token');
            assert.equal(call.redirect, 'error');
        }
    });

    await t.test('an exam the teacher has not started: waiting, and the handouts are not asked for', async () => {
        const { instance, calls } = engine({ [BASE]: json({ title: 'Partiel', description: '', exam_minutes: 90, exam_waiting: true }) });
        const statement = await instance.readStatement('assign-1');
        assert.equal(statement.waiting, true);
        assert.deepEqual(calls.map((call) => call.url), [BASE]);
    });

    await t.test('a 404 is an answer — not started, or gone — and is not counted as a refusal', async () => {
        const { instance, store } = engine({});
        await assert.rejects(instance.readStatement('assign-1'), (err) => err instanceof HttpError && err.status === 404);
        assert.equal((store.get('telemetry', {}) || {})['error.rejected'], undefined);
        assert.equal(JSON.stringify([...store.map]).includes('error.rejected'), false);
    });

    await t.test('handouts refused or missing leave a statement without them; a failure stays one', async () => {
        for (const status of [403, 404]) {
            const { instance } = engine({ [BASE]: json(ASSIGNMENT), [BASE + '/attachments']: json({ error: 'no', code: 'exam_not_started' }, { status }) });
            assert.deepEqual((await instance.readStatement('assign-1')).attachments, []);
        }
        const { instance } = engine({ [BASE]: json(ASSIGNMENT), [BASE + '/attachments']: json({ error: 'boom' }, { status: 500 }) });
        await assert.rejects(instance.readStatement('assign-1'), (err) => err.status === 500);
    });

    await t.test('an identifier that is not one never reaches a path', async () => {
        const { instance, calls } = engine({});
        for (const id of ['../auth/tokens', 'a/b', '', null, 'x'.repeat(65), 'a?b']) {
            await assert.rejects(instance.readStatement(id), (err) => err.status === 404);
            await assert.rejects(instance.readAttachment('assign-1', id), (err) => err.status === 404);
            await assert.rejects(instance.readAttachment(id, 'att-1'), (err) => err.status === 404);
        }
        assert.equal(calls.length, 0);
    });

    await t.test('a handout comes back as bytes, under the token', async () => {
        const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);
        const { instance, calls } = engine({ [BASE + '/attachments/att-1']: file(bytes) });
        assert.deepEqual([...await instance.readAttachment('assign-1', 'att-1')], [...bytes]);
        assert.equal(calls[0].headers.Authorization, 'Bearer api-token');
        assert.equal(calls[0].redirect, 'error');
    });

    await t.test('a page in the engine\'s place, or more than a handout can weigh, is no handout', async () => {
        const portal = engine({ [BASE + '/attachments/att-1']: file(new Uint8Array(4), { type: 'text/html; charset=utf-8' }) });
        await assert.rejects(portal.instance.readAttachment('assign-1', 'att-1'), (err) => err.code === 'not_json');
        const large = engine({ [BASE + '/attachments/att-1']: file(new Uint8Array(4), { length: STATEMENT_MAX_BYTES + 1 }) });
        await assert.rejects(large.instance.readAttachment('assign-1', 'att-1'), (err) => err.status === 413);
        const refused = engine({ [BASE + '/attachments/att-1']: json({ error: 'not started', code: 'exam_not_started' }, { status: 403 }) });
        await assert.rejects(refused.instance.readAttachment('assign-1', 'att-1'), (err) => err.status === 403 && err.code === 'exam_not_started');
    });

    await t.test('which assignment a file answers is kept from the engine\'s reading, and leaves with the account', async () => {
        const DOC = 'vscode:abcd:a.go';
        let assignment = 'assign-1';
        const { instance, store } = engine({ 'https://engine.test/api/documents/engine-1': () => json({ id: 'engine-1', assignment_id: assignment }) });
        assert.equal(instance.assignmentOf(DOC), '', 'nothing is known before a read');
        await instance.fileInfo(DOC);
        assert.equal(instance.assignmentOf(DOC), 'assign-1');
        assert.deepEqual(store.get('assignments'), { [DOC]: 'assign-1' });
        // Detached, or an identifier that is not one: no statement to offer.
        for (const value of [null, '../x', 12]) {
            assignment = value;
            await instance.fileInfo(DOC);
            assert.equal(instance.assignmentOf(DOC), '', JSON.stringify(value));
        }
        assignment = 'assign-2';
        await instance.fileInfo(DOC);
        await instance.logout();
        assert.equal(store.get('assignments'), undefined);
    });
});

// --- the command ---

function commanding({ assignmentId = 'assign-1', statement = statementOf(ASSIGNMENT, HANDOUTS), refusal = null, bytes = Buffer.from('%PDF-1.7') } = {}) {
    state.shown.length = 0;
    state.picks.length = 0;
    state.opened.length = 0;
    state.answer = undefined;
    state.pick = () => undefined;
    const made = double.agent();
    const document = textDocument('/home/etu/projet/src/main.go', 'package main');
    vscode.workspace.textDocuments = [document];
    double.front(made.agent, document);
    const asked = [];
    Object.assign(made.agent.engine, {
        fileInfo: () => Promise.resolve({ engineId: 'engine-1', file: { id: 'engine-1', assignment_id: assignmentId } }),
        readStatement: (id) => {
            asked.push(id);
            return refusal ? Promise.reject(refusal) : Promise.resolve(statement);
        },
        readAttachment: (assignment, attachment) => {
            asked.push([assignment, attachment]);
            return refusal ? Promise.reject(refusal) : Promise.resolve(bytes);
        },
    });
    const shown = [];
    const view = { show: (id, title, page) => Promise.resolve(shown.push({ id, title, page })) };
    return { ...made, asked, shown, view };
}
const warned = () => state.shown.filter(([kind]) => kind === 'warn').map(([, message]) => message);

test('the command shows the statement of the assignment the file in front answers', async (t) => {
    await t.test('read from the engine and shown as text, with its handouts announced', async () => {
        const { agent, asked, shown, view } = commanding();
        await showStatement(agent, view);
        assert.deepEqual(asked, ['assign-1']);
        assert.equal(shown.length, 1);
        assert.equal(shown[0].id, 'assign-1');
        assert.equal(shown[0].title, 'Dissertation');
        assert.match(shown[0].page, /^Dissertation\n.*\n\nRédigez deux parties\.\n\n- Un\n\nPièces jointes\n- sujet\.pdf \(2 Kio\)/);
        const [kind, message, action] = state.shown.at(-1);
        assert.equal(kind, 'info');
        assert.equal(message, 'Certimens : cet énoncé a des pièces jointes (2).');
        assert.equal(action, 'Ouvrir une pièce jointe…');
    });

    await t.test('a file that answers no assignment: said, and nothing is read or shown', async () => {
        const { agent, asked, shown, view } = commanding({ assignmentId: null });
        await showStatement(agent, view);
        assert.deepEqual(asked, []);
        assert.deepEqual(shown, []);
        assert.deepEqual(warned(), ['Ce document ne répond à aucun devoir.']);
    });

    await t.test('no file of the project in front: the same sentence', async () => {
        const { agent, shown, view } = commanding();
        double.front(agent, undefined);
        await showStatement(agent, view);
        assert.deepEqual(shown, []);
        assert.deepEqual(warned(), ['Ce document ne répond à aucun devoir.']);
    });

    await t.test('a 404 and a 403 each have their sentence; any other failure is the command\'s to report', async () => {
        for (const [status, sentence] of [[404, /^Cet énoncé n’est pas disponible/], [403, /^L’énoncé ne peut pas être lu d’ici/]]) {
            const { agent, shown, view } = commanding({ refusal: new HttpError(status, 'no', 'x') });
            await showStatement(agent, view);
            assert.deepEqual(shown, []);
            assert.match(warned()[0], sentence);
        }
        const { agent, view } = commanding({ refusal: new HttpError(500, 'boom') });
        await assert.rejects(showStatement(agent, view), (err) => err.status === 500);
    });

    await t.test('an exam not started: the page says so, and no handout is announced', async () => {
        const { agent, shown, view } = commanding({ statement: statementOf({ title: 'Partiel', exam_minutes: 90, exam_waiting: true }, []) });
        await showStatement(agent, view);
        assert.match(shown[0].page, /L’épreuve n’a pas encore commencé\./);
        assert.deepEqual(state.shown, []);
    });

    await t.test('asked again from the statement itself, it is that statement that is read again', async () => {
        const { agent, asked, view } = commanding({ assignmentId: null });
        vscode.window.activeTextEditor = { document: { uri: vscode.Uri.from({ scheme: 'certimens-statement', path: '/Énoncé — Dissertation', query: 'assign-7' }) } };
        await showStatement(agent, view);
        assert.deepEqual(asked, ['assign-7']);
        // An address of that scheme that names nothing usable reads nothing.
        const other = commanding();
        vscode.window.activeTextEditor = { document: { uri: vscode.Uri.from({ scheme: 'certimens-statement', path: '/x', query: '../auth/me' }) } };
        await showStatement(other.agent, other.view);
        assert.deepEqual(other.asked, []);
    });

    await t.test('an account that changed while the engine answered is shown nothing', async () => {
        const { agent, shown, view } = commanding();
        const read = agent.engine.readStatement;
        agent.engine.readStatement = async (id) => {
            const statement = await read(id);
            await agent.context?.globalState?.update?.('accountEpoch', 99);
            agent.engine.epoch = () => 99;
            return statement;
        };
        await assert.rejects(showStatement(agent, view), { code: 'account_changed' });
        assert.deepEqual(shown, []);
    });
});

test('a handout is downloaded and handed to the system\'s viewer', async (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'certimens-test-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const statement = statementOf(ASSIGNMENT, HANDOUTS);

    await t.test('written under its own name, for this user alone, and opened', async () => {
        const { agent, asked } = commanding();
        const written = await openHandout(agent, 'assign-1', statement.attachments[0], folder);
        assert.deepEqual(asked, [['assign-1', 'att-1']]);
        assert.equal(basename(written), 'sujet.pdf');
        assert.equal(dirname(dirname(written)), folder);
        assert.equal(readFileSync(written, 'utf8'), '%PDF-1.7');
        if (process.platform !== 'win32') {
            assert.equal(statSync(written).mode & 0o777, 0o600);
            assert.equal(statSync(dirname(written)).mode & 0o777, 0o700);
        }
        assert.deepEqual(state.opened.map((uri) => uri.fsPath), [written]);
    });

    await t.test('the list names each handout with its size, under the assignment\'s title', async () => {
        const { agent } = commanding();
        await pickHandout(agent, 'assign-1', statement);
        assert.deepEqual(state.picks[0].items.map((item) => item.label), ['sujet.pdf (2 Kio)', 'outil.exe (10 o)']);
        assert.equal(state.picks[0].options.title, 'Certimens — pièces jointes de « Dissertation »');
        assert.deepEqual(state.opened, [], 'nothing picked, nothing opened');
    });

    await t.test('a type the system would run is neither downloaded nor opened', async () => {
        const { agent, asked } = commanding();
        const before = readdirSync(folder).length;
        assert.equal(await openHandout(agent, 'assign-1', statement.attachments[1], folder), null);
        assert.deepEqual(asked, []);
        assert.deepEqual(state.opened, []);
        assert.equal(readdirSync(folder).length, before);
        assert.match(warned()[0], /^« outil\.exe » ne s’ouvre pas d’ici/);
    });

    await t.test('refused because the exam has not started: said; any other refusal is the command\'s to report', async () => {
        const waiting = commanding({ refusal: new HttpError(403, 'not started', 'exam_not_started') });
        assert.equal(await openHandout(waiting.agent, 'assign-1', statement.attachments[0], folder), null);
        assert.deepEqual(warned(), ['L’épreuve n’a pas encore commencé.']);
        assert.deepEqual(state.opened, []);
        const failing = commanding({ refusal: new HttpError(500, 'boom') });
        await assert.rejects(openHandout(failing.agent, 'assign-1', statement.attachments[0], folder), (err) => err.status === 500);
    });
});

test('the editor holds the command, and the page its button', () => {
    const manifest = require('../package.json');
    assert.ok(manifest.contributes.commands.some((command) => command.command === 'certimens.statement'));
    for (const nls of ['../package.nls.json', '../package.nls.en.json']) assert.ok(require(nls)['command.statement']);
});
