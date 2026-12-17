// The statement of an assignment, as an agent shows it (src/rules.js): the description a teacher
// wrote in HTML, turned into text, and the shape the windows are handed.
//
// **The cases of `CASES` are the same in the five agents** — `vscode/tests/statement.test.mjs`,
// `libreoffice/tests/test_statement.py` and the JetBrains plugin's `StatementTest.kt` hold them
// too: three converters in three languages, and a description must read the same in each.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers/sandbox.mjs';

const rules = () => load(new URL('../src/rules.js', import.meta.url), {
    globals: { Date, Number, String, parseInt }, expose: ['statementText', 'statementOf', 'STATEMENT_MAX_HTML'],
});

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
        const { statementText } = rules();
        for (const [html, text] of CASES) assert.equal(statementText(html), text, html);
    });

    await t.test('what is not a string is no statement', () => {
        const { statementText } = rules();
        for (const value of [null, undefined, 12, {}, ['<p>x</p>']]) assert.equal(statementText(value), '');
    });

    await t.test('nothing a server sends makes it rescan: a hundred thousand tags that never close', () => {
        const { statementText, STATEMENT_MAX_HTML } = rules();
        const started = Date.now();
        assert.equal(statementText('<a'.repeat(100000)), '<a'.repeat(100000));
        statementText('<'.repeat(STATEMENT_MAX_HTML) + '>');
        statementText('<script>'.repeat(30000));
        statementText('<a href="https://x">'.repeat(10000) + '</a>'.repeat(10000));
        assert.ok(Date.now() - started < 2000);
        // And what is read of it is bounded.
        assert.equal(statementText('x'.repeat(STATEMENT_MAX_HTML + 10)).length, STATEMENT_MAX_HTML);
    });
});

test('what a window is handed of an assignment', async (t) => {
    await t.test('text, a date, numbers and identifiers — nothing else of the answer', () => {
        const { statementOf } = rules();
        const statement = statementOf({
            id: 'assign-1', title: ' Dissertation ', deadline: '2026-12-18T17:00:00Z', exam_minutes: 120,
            description: '<p>Rédigez.</p>', owner_id: 'teacher-1',
        }, [{ id: 'att-1', name: 'sujet.pdf', content_type: 'application/pdf', size: 1536 }]);
        assert.deepEqual(JSON.parse(JSON.stringify(statement)), {
            title: 'Dissertation', deadline: '2026-12-18T17:00:00.000Z', examMinutes: 120, examAgents: null, waiting: false,
            text: 'Rédigez.', attachments: [{ id: 'att-1', name: 'sujet.pdf', size: 1536 }],
        });
    });

    await t.test('an exam the teacher has not started: waiting, and nothing to read', () => {
        const { statementOf } = rules();
        const statement = statementOf({ title: 'Partiel', description: '', exam_minutes: 60, exam_waiting: true }, []);
        assert.equal(statement.waiting, true);
        assert.equal(statement.text, '');
        // Only `true` is waiting: an answer without the field waits for nothing.
        for (const value of [undefined, false, 'true', 1]) assert.equal(statementOf({ exam_waiting: value }, []).waiting, false);
    });

    await t.test('nothing is trusted for its shape', () => {
        const { statementOf } = rules();
        const statement = statementOf({ title: 42, deadline: 'demain', exam_minutes: '120', description: { html: 'x' } }, [
            null, 'att', { id: '../auth/me', name: 'x.pdf' }, { id: 'att-2', name: '' }, { id: 'att-3', name: 'a\nb.pdf', size: -1 },
        ]);
        assert.deepEqual(JSON.parse(JSON.stringify(statement)), {
            title: '', deadline: '', examMinutes: null, examAgents: null, waiting: false, text: '',
            attachments: [{ id: 'att-3', name: 'a b.pdf', size: null }],
        });
        assert.deepEqual(JSON.parse(JSON.stringify(statementOf(null, 'nothing').attachments)), []);
        assert.equal(statementOf({}, Array.from({ length: 50 }, (_, i) => ({ id: `a${i}`, name: 'x' }))).attachments.length, 20);
    });

    await t.test('the tools an exam may be written with are passed on as words, or not at all', () => {
        const { statementOf } = rules();
        const agents = (exam) => JSON.parse(JSON.stringify(statementOf({ exam_minutes: 60, exam }, []).examAgents));
        assert.deepEqual(agents({ agents: ['webapp', 'vscode'] }), ['webapp', 'vscode']);
        // Anything that is not the engine's word for a tool is dropped, never shown.
        assert.deepEqual(agents({ agents: ['word', '<b>x</b>', 12, null, 'A', { kind: 'webapp' }] }), ['word']);
        // No rules, or rules of another shape: no list, and the window reads the default.
        for (const exam of [null, undefined, 'webapp', {}, { agents: 'webapp' }, { agents: null }]) assert.equal(agents(exam), null);
        assert.equal(agents({ agents: Array.from({ length: 100 }, () => 'webapp') }).length, 20);
    });
});
