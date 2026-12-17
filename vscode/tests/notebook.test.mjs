// A notebook measured as the one file it is (src/extension.js, NOTEBOOKS).
//
// The cells of a notebook are text documents of their own, of a scheme this agent did not
// measure: a student writing in a .ipynb was silently unmeasured. The rule pinned here is the
// host's, not the sensor's — the counting rules are untouched, only where the events come from
// changes: ONE sensor and ONE engine document per notebook, the sensor's text being the cells'
// text in order, and every offset moved by the length of what stands before the cell.
//
// What proves the offsets right is the sensor itself: `counts.rewrites` is only sent for a
// window whose followed text was found equal to the document's when it was sealed. A cell's
// change placed one unit off, and the key is gone.
//
// The editor is a double (tests/editor-double.mjs); a real notebook is edited in a real editor
// in tests/host/suite.cjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { editorDouble, notebookDocument, textDocument } from './editor-double.mjs';

const require = createRequire(import.meta.url);
const double = editorDouble();
const { vscode, state } = double;
const { placeIn, notebookText } = double.extension;
const { setLanguage } = require('../src/i18n.js');
const { chars } = require('../src/sensor.js');

setLanguage('fr');

const PATH = '/home/etu/projet/tp/analyse.ipynb';
const KEY = `file://${PATH}`;
const CELLS = ['# Analyse\nOn charge les données.', 'import pandas as pd\ndf = pd.read_csv("notes.csv")', 'df.describe()'];

function fresh(texts = CELLS, options = {}) {
    state.exclude = { default: ['**/node_modules/**'], global: undefined, workspace: undefined, folder: undefined };
    state.shown.length = 0;
    vscode.workspace.isTrusted = true;
    vscode.workspace.textDocuments = [];
    vscode.window.activeTextEditor = undefined;
    vscode.window.activeNotebookEditor = undefined;
    const notebook = notebookDocument(options.path || PATH, texts, options);
    vscode.workspace.notebookDocuments = [notebook];
    const made = double.agent();
    made.agent.onNotebookOpen(notebook);
    return { ...made, notebook, cell: (index) => notebook.cells[index].document };
}

// Seals the window in progress the way a save does, and returns it.
const seal = (agent) => agent.sensors.get(KEY).flush('save').window;

test('where a cell stands in its notebook\'s text', async (t) => {
    const notebook = notebookDocument(PATH, ['ab\ncd', '', 'été 🙂', 'fin']);
    const text = notebookText(notebook);

    await t.test('the text is every cell in order, a line break between two', () => {
        assert.equal(text, 'ab\ncd\n\nété 🙂\nfin');
    });

    await t.test('a cell starts after the units and the lines of those before it', () => {
        assert.deepEqual(placeIn(notebook, notebook.cells[0].document), { offset: 0, line: 0, index: 0 });
        assert.deepEqual(placeIn(notebook, notebook.cells[1].document), { offset: 6, line: 2, index: 1 });
        assert.deepEqual(placeIn(notebook, notebook.cells[2].document), { offset: 7, line: 3, index: 2 });
        // UTF-16 units, as the editor's offsets are: the emoji is two.
        assert.deepEqual(placeIn(notebook, notebook.cells[3].document), { offset: 14, line: 4, index: 3 });
        for (const cell of notebook.cells) {
            const { offset } = placeIn(notebook, cell.document);
            assert.equal(text.slice(offset, offset + cell.document.text.length), cell.document.text);
        }
    });

    await t.test('no cell\'s text is built to find it', () => {
        for (const cell of notebook.cells) cell.document.reads = 0;
        placeIn(notebook, notebook.cells[3].document);
        assert.deepEqual(notebook.cells.map((cell) => cell.document.reads), [0, 0, 0, 0]);
    });

    await t.test('a cell the notebook does not hold has no place', () => {
        assert.equal(placeIn(notebook, notebook.cell('nouvelle').document), null);
    });
});

test('a notebook is one file: one sensor, one engine document', async (t) => {
    await t.test('typing in two cells feeds one sensor, named by the notebook\'s path', () => {
        const { agent, sealed, notebook, cell } = fresh();
        double.frontCell(agent, notebook, 2);
        double.type(agent, cell(2), cell(2).text.length, '\ndf.head()');
        double.frontCell(agent, notebook, 0);
        double.type(agent, cell(0), cell(0).text.length, ' Puis on décrit.');
        assert.deepEqual([...agent.sensors.keys()], [KEY], 'never one per cell');
        const sensor = agent.sensors.get(KEY);
        assert.equal(sensor.documentName, 'projet/tp/analyse.ipynb');
        assert.match(sensor.documentId, /^vscode:[0-9a-f]{8}:tp\/analyse\.ipynb$/);
        agent.endSessions('logout');
        assert.equal(new Set(sealed.map((item) => item.session)).size, 1, 'one session');
        assert.equal(new Set(sealed.map((item) => item.documentId)).size, 1);
    });

    await t.test('the volume is the cells\' text, counted as a file\'s is', () => {
        const { agent, notebook, cell } = fresh();
        double.frontCell(agent, notebook, 1);
        double.type(agent, cell(1), 0, '# données\n');
        const window = seal(agent);
        assert.equal(window.text.len, chars(notebookText(notebook)));
        assert.equal(window.text.len, notebook.cells.reduce((sum, c) => sum + chars(c.document.text), 0),
            'what joins two cells is a line break, which the volume does not count');
        assert.deepEqual(window.runs.filter(([kind]) => kind === 'type').map(([, n]) => n), [10]);
        agent.endSessions('logout');
    });

    await t.test('the status bar counts it as one file, measured', () => {
        const { agent, bar, notebook, cell } = fresh();
        double.frontCell(agent, notebook, 0);
        assert.equal(agent.front.reason, null);
        assert.equal(agent.front.notebook, true);
        double.type(agent, cell(0), 0, 'x');
        assert.equal(bar.text, '$(certimens-nib) Certimens : 1 fichier');
        agent.endSessions('logout');
    });
});

test('a change in a cell reaches the sensor where the cell stands', async (t) => {
    await t.test('typed in the third cell, the text followed is still the notebook\'s', () => {
        const { agent, notebook, cell } = fresh();
        double.frontCell(agent, notebook, 2);
        let at = double.type(agent, cell(2), cell(2).text.length, '\nhowever');
        // The first window of a session has nothing to follow from: no key.
        assert.equal('rewrites' in seal(agent).counts, false);
        at = double.erase(agent, cell(2), at, 7);
        double.type(agent, cell(2), at, 'but yes');
        const window = seal(agent);
        assert.equal(window.counts.rewrites, 14, 'seven units out of the third cell, seven typed in their place');
        assert.equal(agent.sensors.get(KEY).shadow, notebookText(notebook));
        agent.endSessions('logout');
    });

    await t.test('then in the first: what follows it has moved, and is followed', () => {
        const { agent, notebook, cell } = fresh();
        double.frontCell(agent, notebook, 2);
        double.type(agent, cell(2), 0, 'x');
        seal(agent);
        double.frontCell(agent, notebook, 0);
        double.type(agent, cell(0), 0, 'Titre. ');
        double.frontCell(agent, notebook, 2);
        let at = double.type(agent, cell(2), cell(2).text.length, ' # because');
        at = double.erase(agent, cell(2), at, 7);
        double.type(agent, cell(2), at, 'so that');
        const window = seal(agent);
        assert.equal(window.counts.rewrites, 14);
        assert.equal(agent.sensors.get(KEY).shadow, notebookText(notebook));
        agent.endSessions('logout');
    });

    await t.test('a cell changed while another is in front is followed, and not counted', () => {
        const { agent, notebook, cell } = fresh();
        double.frontCell(agent, notebook, 2);
        double.type(agent, cell(2), 0, 'x');
        const before = seal(agent).sum.keys;
        // A formatter, a rename: the second cell changes with the third in front.
        double.edit(agent, cell(1), 0, 'import numpy as np\n');
        double.type(agent, cell(2), 0, 'y');
        const window = seal(agent);
        assert.equal(window.sum.keys, before + 1, 'only the letter typed');
        assert.equal(window.counts.rewrites, 0, 'and the text was followed through it');
        agent.endSessions('logout');
    });

    await t.test('several changes of one event are all moved', () => {
        const { agent, notebook, cell } = fresh();
        double.frontCell(agent, notebook, 1);
        double.type(agent, cell(1), 0, 'x');
        seal(agent);
        // Two cursors in the second cell, one letter at each: the later offset first, as the
        // editor gives them.
        const document = cell(1);
        const second = document.text.length;
        document.text = 'a' + document.text + 'a';
        agent.onChange({ document, contentChanges: [{ text: 'a', rangeLength: 0, rangeOffset: second }, { text: 'a', rangeLength: 0, rangeOffset: 0 }] });
        assert.equal(seal(agent).counts.rewrites, 0);
        assert.equal(agent.sensors.get(KEY).shadow, notebookText(notebook));
        agent.endSessions('logout');
    });

    await t.test('the caret is placed in the notebook\'s text too', () => {
        const { agent, notebook, cell } = fresh(['ab\ncd', 'efgh\nij']);
        double.frontCell(agent, notebook, 1);
        double.type(agent, cell(1), 0, 'x');
        const moves = [];
        const sensor = agent.sensors.get(KEY);
        sensor.move = (kind, selected, wall, caret, atEnd) => moves.push({ kind, selected, caret, atEnd });
        const at = (line, character) => agent.onSelection({
            textEditor: { document: cell(1) }, kind: 1,
            selections: [{ isEmpty: true, active: new vscode.Position(line, character) }],
        });
        at(0, 2);
        at(1, 2);
        assert.deepEqual(moves, [
            { kind: 'keyboard', selected: false, caret: { line: 2, character: 2, offset: 8 }, atEnd: false },
            { kind: 'keyboard', selected: false, caret: { line: 3, character: 2, offset: 14 }, atEnd: true },
        ]);
        delete sensor.move;
        agent.endSessions('logout');
    });

    await t.test('the end of the text is the end of the notebook, not of a cell', () => {
        const { agent, notebook, cell } = fresh(['ab', 'cd', '\n']);
        double.frontCell(agent, notebook, 0);
        double.type(agent, cell(0), 0, 'x');
        const ends = [];
        const sensor = agent.sensors.get(KEY);
        sensor.move = (kind, selected, wall, caret, atEnd) => ends.push(atEnd);
        const endOf = (index) => agent.onSelection({
            textEditor: { document: cell(index) }, kind: 1,
            selections: [{ isEmpty: true, active: new vscode.Position(0, cell(index).text.split('\n')[0].length) }],
        });
        endOf(0);
        endOf(1);
        assert.deepEqual(ends, [false, true], 'text follows the first cell; only blank cells follow the second');
        delete sensor.move;
        agent.endSessions('logout');
    });
});

test('what is not typing in a notebook is not counted, and says the text moved', async (t) => {
    // A window in which the text followed was lost carries no `counts.rewrites`; the next one,
    // sealed after the text was taken again, does.
    async function lostThenFound(t2, name, disturb) {
        await t2.test(name, () => {
            const made = fresh();
            const { agent, notebook, cell } = made;
            double.frontCell(agent, notebook, 0);
            double.type(agent, cell(0), 0, 'x');
            seal(agent);
            double.type(agent, cell(0), 0, 'y');
            const keys = agent.sensors.get(KEY).measure.keystrokes;
            disturb(made);
            assert.equal(agent.sensors.get(KEY).measure.keystrokes, keys, 'nothing was counted for it');
            const first = notebook.cells.findIndex((c) => c.document === cell(0));
            double.frontCell(agent, notebook, first);
            double.type(agent, notebook.cells[first].document, 0, 'z');
            const window = seal(agent);
            assert.equal('rewrites' in window.counts, false, 'the window in which it happened says nothing of rewriting');
            assert.equal(window.text.len, chars(notebookText(notebook)), 'and its volume is the notebook as it now is');
            double.type(agent, notebook.cells[first].document, 0, 'w');
            assert.equal(seal(agent).counts.rewrites, 0, 'the next one is measured again');
            agent.endSessions('logout');
        });
    }

    await lostThenFound(t, 'a cell added', ({ agent, notebook }) => {
        const added = notebook.cell('print("nouvelle cellule")');
        notebook.cells.splice(1, 0, added);
        agent.onNotebookChange({ notebook, contentChanges: [{ addedCells: [added], removedCells: [] }], cellChanges: [] });
    });

    await lostThenFound(t, 'a cell removed', ({ agent, notebook }) => {
        const [removed] = notebook.cells.splice(1, 1);
        agent.onNotebookChange({ notebook, contentChanges: [{ addedCells: [], removedCells: [removed] }], cellChanges: [] });
    });

    await lostThenFound(t, 'a cell moved', ({ agent, notebook }) => {
        const [moved] = notebook.cells.splice(0, 1);
        notebook.cells.push(moved);
        agent.onNotebookChange({ notebook, contentChanges: [{ addedCells: [], removedCells: [moved] }, { addedCells: [moved], removedCells: [] }], cellChanges: [] });
    });

    await lostThenFound(t, 'an output replaced', ({ agent, notebook }) => {
        agent.onNotebookChange({ notebook, contentChanges: [], cellChanges: [{ cell: notebook.cells[2], outputs: [{ items: [] }] }] });
    });

    await t.test('a cell\'s own text, said again by the notebook, is not read twice', () => {
        const { agent, notebook, cell } = fresh();
        double.frontCell(agent, notebook, 0);
        double.type(agent, cell(0), 0, 'x');
        seal(agent);
        double.type(agent, cell(0), 0, 'y');
        // The notebook's event that accompanies a cell's text change, and one for its metadata.
        agent.onNotebookChange({ notebook, contentChanges: [], cellChanges: [{ cell: notebook.cells[0], document: cell(0) }] });
        agent.onNotebookChange({ notebook, contentChanges: [], cellChanges: [{ cell: notebook.cells[0], executionSummary: { executionOrder: 3 } }] });
        const window = seal(agent);
        assert.equal(window.counts.rewrites, 0);
        assert.deepEqual(window.runs.filter(([kind]) => kind === 'type').map(([, n]) => n), [1]);
        agent.endSessions('logout');
    });

    await t.test('typed in a cell the notebook has not listed yet: not placed, so not followed', () => {
        const { agent, notebook, cell } = fresh();
        double.frontCell(agent, notebook, 0);
        double.type(agent, cell(0), 0, 'x');
        seal(agent);
        const added = notebook.cell('');
        agent.cellHomes.set(added.document.uri.toString(), notebook);
        vscode.window.activeTextEditor = { document: added.document };
        double.type(agent, added.document, 0, 'abc');
        notebook.cells.push(added);
        double.type(agent, added.document, 3, 'd');
        assert.equal('rewrites' in seal(agent).counts, false);
        agent.endSessions('logout');
    });

    await t.test('suspended, nothing of a notebook is counted either', async () => {
        const { agent, notebook, cell } = fresh();
        await agent.setPaused(true);
        double.frontCell(agent, notebook, 0);
        double.type(agent, cell(0), 0, 'abc');
        agent.onNotebookChange({ notebook, contentChanges: [{ addedCells: [], removedCells: [] }], cellChanges: [] });
        assert.equal(agent.sensors.size, 0);
    });
});

test('a block in a cell: pasted when the editor announced it, suggested when it would have', async (t) => {
    const BLOCK = 'df = df.dropna().reset_index(drop=True)';
    const lastRun = (agent) => agent.sensors.get(KEY).measure.runs.at(-1).kind;

    await t.test('a paste announced for a cell is the paste of its notebook', () => {
        const { agent, notebook, cell } = fresh();
        agent.announcing = true;
        double.frontCell(agent, notebook, 1);
        agent.notePaste(cell(1), 10_000);
        assert.deepEqual([...agent.notices.keys()], [KEY]);
        double.edit(agent, cell(1), 0, BLOCK);
        assert.equal(lastRun(agent), 'paste');
        assert.equal(agent.notices.size, 0, 'spent');
        agent.endSessions('logout');
    });

    await t.test('a block nothing announced, where a paste would have been: a suggestion', () => {
        const { agent, notebook, cell } = fresh();
        agent.announcing = true;
        double.frontCell(agent, notebook, 1);
        double.edit(agent, cell(1), 0, BLOCK);
        assert.equal(lastRun(agent), 'suggest');
        agent.endSessions('logout');
    });

    await t.test('an editor that cannot tell: a paste, as for a file', () => {
        const { agent, notebook, cell } = fresh();
        agent.announcing = false;
        double.frontCell(agent, notebook, 1);
        double.edit(agent, cell(1), 0, BLOCK);
        assert.equal(lastRun(agent), 'paste');
        agent.endSessions('logout');
    });

    await t.test('a cell\'s text pasted into another cell is the notebook\'s own text', () => {
        const { agent, notebook, cell } = fresh();
        agent.announcing = true;
        double.frontCell(agent, notebook, 2);
        agent.notePaste(cell(2), 10_000);
        double.edit(agent, cell(2), 0, 'df = pd.read_csv("notes.csv")');
        assert.equal(lastRun(agent), 'self');
        agent.endSessions('logout');
    });
});

test('what of a notebook is not measured, and says so', async (t) => {
    await t.test('a notebook never saved, one outside the project, one excluded', () => {
        const cases = [
            [{ path: 'Untitled-1.ipynb', scheme: 'untitled', untitled: true }, 'untitled', /non enregistré/],
            [{ path: '/home/etu/ailleurs/essai.ipynb' }, 'outside', /hors projet/],
            [{ path: '/home/etu/projet/node_modules/pkg/demo.ipynb' }, 'excluded', /fichier exclu/],
            [{ path: '/interactive-1', scheme: 'vscode-interactive' }, 'scheme', /non mesuré/],
        ];
        for (const [options, reason, text] of cases) {
            const { agent, bar, notebook, cell } = fresh(CELLS, options);
            double.frontCell(agent, notebook, 0);
            assert.equal(agent.front.reason, reason);
            assert.match(bar.text, text, reason);
            double.type(agent, cell(0), 0, 'abc');
            assert.equal(agent.sensors.size, 0, `${reason}: no sensor`);
        }
    });

    await t.test('a cell of no notebook the editor lists is not measured', () => {
        const { agent, bar } = fresh();
        const orphan = textDocument('/interactive-input', '', { scheme: 'vscode-notebook-cell', fragment: 'X1' });
        vscode.window.activeNotebookEditor = undefined;
        vscode.window.activeTextEditor = { document: orphan };
        agent.onFront();
        assert.equal(agent.front.reason, 'scheme');
        assert.match(bar.text, /non mesuré/);
        double.type(agent, orphan, 0, 'abc');
        assert.equal(agent.sensors.size, 0);
    });

    await t.test('the raw text of a file open as a notebook: the notebook is what is measured', () => {
        const { agent, bar, notebook, cell } = fresh();
        const raw = textDocument(PATH, '{"cells": []}');
        double.front(agent, raw);
        assert.equal(agent.front.reason, 'notebookSource');
        assert.match(bar.text, /texte brut non mesuré/);
        double.type(agent, raw, 0, 'abc');
        assert.equal(agent.sensors.size, 0);

        // And with the notebook measured, the raw text beside it feeds nothing into its sensor.
        double.frontCell(agent, notebook, 0);
        double.type(agent, cell(0), 0, 'x');
        seal(agent);
        vscode.window.activeNotebookEditor = undefined;
        vscode.window.activeTextEditor = { document: raw };
        const keys = agent.sensors.get(KEY).sum.keys;
        double.type(agent, raw, 0, 'abcdef');
        agent.onSelection({ textEditor: { document: raw }, kind: 2, selections: [{ isEmpty: true, active: new vscode.Position(0, 0) }] });
        agent.onSave(raw);
        agent.onClose(raw);
        assert.ok(agent.sensors.has(KEY), 'closing the raw text does not close the notebook');
        double.frontCell(agent, notebook, 0);
        double.type(agent, cell(0), 0, 'y');
        const window = seal(agent);
        assert.equal(window.sum.keys, keys + 1);
        assert.equal(window.counts.rewrites, 0);
        agent.endSessions('logout');
    });

    await t.test('measured as raw text, then opened as a notebook: that session ends, one file has one sensor', () => {
        state.exclude = { default: [], global: undefined, workspace: undefined, folder: undefined };
        vscode.workspace.notebookDocuments = [];
        vscode.window.activeNotebookEditor = undefined;
        const { agent, sealed } = double.agent();
        const raw = textDocument(PATH, '{}');
        double.front(agent, raw);
        double.type(agent, raw, 0, 'abc');
        assert.equal(agent.followed.size, 0);
        const notebook = notebookDocument(PATH, CELLS);
        vscode.workspace.notebookDocuments = [notebook];
        agent.onNotebookOpen(notebook);
        assert.equal(agent.sensors.size, 0);
        assert.equal(sealed.at(-1).window.why, 'end');
    });
});

test('a notebook saved, closed, excluded', async (t) => {
    await t.test('saving seals its window, the session goes on', () => {
        const { agent, sealed, notebook, cell } = fresh();
        double.frontCell(agent, notebook, 0);
        double.type(agent, cell(0), 0, 'abc');
        agent.onNotebookSave(notebook);
        assert.equal(sealed.length, 1);
        assert.equal(sealed[0].window.why, 'save');
        assert.ok(agent.sensors.has(KEY));
        agent.endSessions('logout');
    });

    await t.test('closing it ends the session; a cell\'s own document closing does not', () => {
        const { agent, sealed, notebook, cell } = fresh();
        double.frontCell(agent, notebook, 0);
        double.type(agent, cell(0), 0, 'abc');
        agent.onClose(cell(0));
        assert.ok(agent.sensors.has(KEY));
        agent.onNotebookClose(notebook);
        assert.equal(agent.sensors.size, 0);
        assert.equal(agent.followed.size, 0);
        assert.equal(sealed.at(-1).window.why, 'end');
    });

    await t.test('excluded from the command: sealed first, and no cell is measured after', async () => {
        const { agent, sealed, notebook, cell } = fresh();
        double.frontCell(agent, notebook, 0);
        double.type(agent, cell(0), 0, 'abc');
        assert.deepEqual(await agent.toggleExclude(), { done: 'excluded', name: 'projet/tp/analyse.ipynb' });
        assert.equal(state.exclude.folder.at(-1), 'tp/analyse.ipynb');
        assert.equal(sealed.at(-1).window.why, 'end');
        double.type(agent, cell(1), 0, 'abc');
        assert.equal(agent.sensors.size, 0);
        assert.equal(agent.front.reason, 'excluded');
    });

    await t.test('leaving the editor is counted in the notebook in front', () => {
        const { agent, sealed, notebook, cell } = fresh();
        double.frontCell(agent, notebook, 0);
        double.type(agent, cell(0), 0, 'abc');
        agent.onWindowState({ focused: false });
        assert.equal(sealed.at(-1).window.why, 'away');
        assert.equal(sealed.at(-1).window.counts.exits, 1);
        agent.endSessions('logout');
    });
});
