// What can only be checked inside the editor, run by VS Code itself (see run.mjs).
//
// Each case answers "does the extension do anything once installed?", not "does it count
// right?" — that is the business of the unit suites, which hold the measurement rules. Here the
// host is exercised: activation, the commands the manifest promises, the webview, and a
// document really being edited.
//
// No mocha: a failure is an exception, and that is all a suite needs.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const vscode = require('vscode');
const manifest = require('../../package.json');

const EXTENSION_ID = `${manifest.publisher}.${manifest.name}`;

const results = [];

async function check(name, fn) {
    try {
        await fn();
        results.push(`  ✔ ${name}`);
    } catch (err) {
        results.push(`  ✖ ${name}\n      ${err.message.split('\n').join('\n      ')}`);
    }
}

// A command that throws comes back here: that is what we want to see, not a silent rejection.
async function run(command, ...args) {
    return vscode.commands.executeCommand(command, ...args);
}

exports.run = async function () {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);

    await check(`the editor sees the extension "${EXTENSION_ID}"`, () => {
        assert.ok(extension, `not found — publisher and name from package.json form its identifier`);
    });

    await check('it activates without throwing', async () => {
        await extension.activate();
        assert.ok(extension.isActive);
    });

    await check('every command of the manifest is registered', async () => {
        const registered = new Set(await vscode.commands.getCommands(true));
        const promised = manifest.contributes.commands.map((entry) => entry.command);
        const missing = promised.filter((command) => !registered.has(command));
        // A command declared and never registered shows in the palette and answers "command
        // not found": nothing, on the development side, says so.
        assert.deepEqual(missing, [], 'commands promised by package.json and absent from the host');
    });

    await check('the declared setting is readable, with its default value', () => {
        const [key] = Object.keys(manifest.contributes.configuration.properties);
        const [section, name] = [key.slice(0, key.indexOf('.')), key.slice(key.indexOf('.') + 1)];
        const value = vscode.workspace.getConfiguration(section).get(name);
        assert.notEqual(value, undefined, `${key} returns nothing`);
        assert.deepEqual(value, manifest.contributes.configuration.properties[key].default);
    });

    await check('the token has somewhere to live: SecretStorage answers', async () => {
        // `activate()` returns what the panel — and an integration suite — can talk to.
        const api = await extension.activate();
        const secrets = api.agent.engine.secrets;
        // A key of our own, never `token`: writing a token would make the agent connected, and
        // its queue would go to the default engine from a CI runner.
        await secrets.set('host-suite-probe', 'a-value');
        assert.equal(await secrets.get('host-suite-probe'), 'a-value');
        await secrets.delete('host-suite-probe');
        assert.equal(await secrets.get('host-suite-probe'), undefined);
    });

    await check('the panel opens: its webview is accepted as it is', async () => {
        // A webview whose security policy refuses the script stays blank, with no error anywhere
        // but in its own console.
        await run('certimens.focusPanel');
    });

    // The browser is not opened from a CI runner: `openExternal` is replaced for the length of
    // the case (the editor leaves `vscode.env` writable under an extension test, and only then).
    // What is checked is that the command runs in the real host, and that the editor is handed
    // the link **as a string** — a `vscode.Uri` would encode the fragment's `?`, `=` and `&`.
    await check('« report a problem » opens the prefilled form, and throws nothing', async () => {
        const opened = [];
        const original = vscode.env.openExternal;
        vscode.env.openExternal = (target) => {
            opened.push(target);
            return Promise.resolve(true);
        };
        let url;
        try {
            url = await run('certimens.reportProblem');
        } finally {
            vscode.env.openExternal = original;
        }
        assert.equal(opened.length, 1, 'openExternal was not called');
        assert.equal(typeof opened[0], 'string');
        assert.equal(opened[0], url);
        const match = /^https:\/\/monespace\.certimens\.fr\/#report\?kind=problem&details=([^&]+)$/.exec(url);
        assert.ok(match, url);
        const lines = decodeURIComponent(match[1]).split('\n');
        assert.equal(lines.length, 11);
        assert.match(lines[1], new RegExp(`^host: VS Code ${vscode.version.replace(/\./g, '\\.')}`));
        assert.match(lines[2], new RegExp(`^os: ${process.platform} ${process.arch}`));
    });

    await check('pausing toggles and comes back', async () => {
        await run('certimens.togglePause');
        await run('certimens.togglePause');
    });

    await check('a document really being edited makes nothing throw', async () => {
        const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: '' });
        const editor = await vscode.window.showTextDocument(document);
        // Character by character: it is what the sensor counts, and what inserting a whole
        // block would not let it see.
        for (const character of 'Mémoire : introduction.') {
            await editor.edit((edit) => edit.insert(document.positionAt(document.getText().length), character));
        }
        assert.equal(document.getText(), 'Mémoire : introduction.');
        // The send is asked for explicitly: with no reachable engine the window goes to the
        // queue, and the whole sensor → agent path is exercised.
        await run('certimens.flush');
    });

    await check('with a folder open, the queue is a file of the workspace storage', async () => {
        const api = await extension.activate();
        const engine = api.agent.engine;
        assert.ok(vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length, 'run.mjs opens a folder');
        assert.equal(engine.queueOwn, true, 'the editor gave no local storage folder: the queue fell back to the workspace state');
        // Not a real window: nobody is signed in here, so nothing leaves, and the probe is
        // cleared right after — the way a sign-out clears a queue.
        await engine.enqueue({ documentId: 'host-suite-probe' });
        const file = path.join(engine.queue.dir, 'queue.jsonl');
        assert.equal(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length, 1, `${file}: one line`);
        assert.equal(engine.pending(), 1);
        await engine.clearAccountState();
        assert.equal(fs.readFileSync(file, 'utf8'), '');
        assert.equal(engine.pending(), 0);
    });

    // --- WHAT BROUGHT A BLOCK ---
    // The agent tells a paste from an accepted suggestion by watching the editor's pastes and
    // drops (src/extension.js, watchPastes) — where the editor has the providers, 1.97 and
    // later. run.mjs passes this suite on the minimum declared, which has not, and on 1.97.
    // From 1.90 to 1.96 the function is there already, as a proposal that throws: the version
    // says whether the editor has the providers, not the function's presence.
    const [major, minor] = vscode.version.split('.').map((part) => parseInt(part, 10));
    const providers = major > 1 || (major === 1 && minor >= 97);
    const BLOCK = 'func main() { fmt.Println("bonjour tout le monde") }';

    // A file of the workspace: the providers watch the files the agent may measure, and an
    // untitled buffer is not one.
    async function fileEditor(name) {
        const folder = vscode.workspace.workspaceFolders[0].uri;
        const uri = vscode.Uri.joinPath(folder, name);
        await vscode.workspace.fs.writeFile(uri, new Uint8Array());
        const document = await vscode.workspace.openTextDocument(uri);
        return vscode.window.showTextDocument(document);
    }

    await check(`the paste watch is registered ${providers ? 'without throwing' : 'nowhere: this editor has no paste provider'}`, async () => {
        const api = await extension.activate();
        assert.equal(api.agent.announcing, providers);
    });

    // An edit made through the API — what a completion, a snippet, an assistant does — asks no
    // paste provider: nothing is noted, and the text is what was written.
    await check('a programmatic edit is no paste, and lands as written', async () => {
        const api = await extension.activate();
        const editor = await fileEditor('suggestion.go');
        await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), BLOCK));
        assert.equal(editor.document.getText(), BLOCK);
        assert.equal(api.agent.notices.size, 0, 'a note was taken for an edit no one pasted');
    });

    await check(providers
        ? 'a real paste is announced, and the editor applies it untouched'
        : 'a real paste lands untouched (nothing to announce it in this editor)', async () => {
        const api = await extension.activate();
        const editor = await fileEditor('paste.go');
        await vscode.env.clipboard.writeText(BLOCK);
        await run('editor.action.clipboardPasteAction');
        // The editor applies a paste once every provider has answered.
        for (let i = 0; i < 50 && editor.document.getText() !== BLOCK; i++) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        assert.equal(editor.document.getText(), BLOCK, 'the paste the editor would have made, and no other');
        // Nobody is signed in here, so nothing is measured and the note is not spent: it is
        // still there to be seen.
        assert.equal(api.agent.notices.has(editor.document.uri.toString()), providers);
    });

    // What the sensor makes of each, through the host's own handler. Nobody is signed in, so the
    // agent measures nothing: it is told it does for the length of this case, on this instance
    // only, and what its windows would queue is dropped (`flushed` queues only when signed in).
    await check(providers
        ? 'a pasted block is a `paste`, an edit and a snippet are `suggest`'
        : 'every block is a `paste`, as this editor cannot tell', async () => {
        const api = await extension.activate();
        const agent = api.agent;
        agent.measuring = () => true;
        try {
            const kinds = [];
            const lastRun = (editor) => {
                const runs = agent.sensors.get(editor.document.uri.toString()).measure.runs;
                return runs[runs.length - 1].kind;
            };
            let editor = await fileEditor('pasted.go');
            await vscode.env.clipboard.writeText(BLOCK);
            await run('editor.action.clipboardPasteAction');
            for (let i = 0; i < 50 && editor.document.getText() !== BLOCK; i++) {
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
            kinds.push(lastRun(editor));
            editor = await fileEditor('edited.go');
            await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), BLOCK));
            kinds.push(lastRun(editor));
            editor = await fileEditor('snippet.go');
            await editor.insertSnippet(new vscode.SnippetString('for i := 0; i < ${1:n}; i++ {\n\t$0\n}'));
            kinds.push(lastRun(editor));
            assert.deepEqual(kinds, providers ? ['paste', 'suggest', 'suggest'] : ['paste', 'paste', 'paste']);
        } finally {
            delete agent.measuring;
            agent.endSessions('logout');
        }
    });

    // `counts.rewrites` rests on one thing no double can vouch for: that the text the sensor
    // follows from the editor's change events — their offsets, and the order of several changes
    // in one event — stays the editor's own text. The key is only sent for a window whose
    // followed text equalled the document when it was sealed, so its presence is the proof.
    await check('the text followed from the change events is the editor\'s, and a typed replacement is counted', async () => {
        const api = await extension.activate();
        const agent = api.agent;
        agent.measuring = () => true;
        try {
            const editor = await fileEditor('rewrite.md');
            const document = editor.document;
            let at = 0;
            const type = async (text) => {
                for (const character of text) {
                    await editor.edit((edit) => edit.insert(document.positionAt(at), character));
                    at += character.length;
                }
            };
            const erase = async (count) => {
                for (let i = 0; i < count; i++) {
                    await editor.edit((edit) => edit.delete(new vscode.Range(document.positionAt(at - 1), document.positionAt(at))));
                    at--;
                }
            };
            await type('Été. however');
            const sensor = agent.sensors.get(document.uri.toString());
            // The first window of a session has nothing to follow from yet: no key.
            assert.equal('rewrites' in sensor.flush('save').window.counts, false);
            await erase(7);
            await type('but yes');
            // Two places in one event, and a line break: what the shadow has to survive.
            await editor.edit((edit) => {
                edit.insert(new vscode.Position(0, 0), '# ');
                edit.insert(document.positionAt(document.getText().length), '\nfin');
            });
            const sealed = sensor.flush('save').window;
            assert.equal(document.getText(), '# Été. but yes\nfin');
            assert.equal(sealed.counts.rewrites, 14, 'seven characters out, seven typed in their place');
        } finally {
            delete agent.measuring;
            agent.endSessions('logout');
        }
    });

    // --- THE FILE IN FRONT ---
    // Whether the file in front is measured is said in the status bar, and worked out when the
    // editor in front changes (src/extension.js, lookFront). Nobody is signed in here, and a
    // missing session is what the bar says first: the agent is told there is one for the length
    // of these cases, on this instance only, and nothing it measures is queued.
    const { t } = require('../../src/i18n.js');
    const os = require('node:os');

    async function signedIn(agent, fn) {
        const enqueue = agent.engine.enqueue;
        agent.measuring = () => true;
        agent.signedIn = () => true;
        // The suspension is not what these cases are about, and an earlier case toggled it.
        agent.paused = () => false;
        agent.engine.status = () => ({ state: 'idle' });
        // What the sensors seal here is dropped: nothing waits for an engine nobody is paired to.
        agent.engine.enqueue = () => Promise.resolve();
        try {
            agent.onFront();
            await fn();
        } finally {
            agent.endSessions('logout');
            // What the case edited is left behind unsaved and closed: a notebook editor still
            // open, and dirty, is one the next notebook has to share its place with.
            if (vscode.window.activeNotebookEditor) await run('workbench.action.revertAndCloseActiveEditor');
            delete agent.measuring;
            delete agent.signedIn;
            delete agent.paused;
            delete agent.engine.status;
            agent.engine.enqueue = enqueue;
        }
    }

    // The editor tells its extensions of a new active editor a moment after `showTextDocument`
    // resolves: the bar is read once it has.
    async function settled(predicate, what) {
        for (let i = 0; i < 100 && !predicate(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
        assert.ok(predicate(), what);
    }

    await check('the status bar says, for the file in front, whether it is measured and why not', async () => {
        const api = await extension.activate();
        const agent = api.agent;
        await signedIn(agent, async () => {
            const reasonIs = (reason) => settled(() => (agent.front ? agent.front.reason : undefined) === reason,
                `the front reads ${agent.front && agent.front.reason}, expected ${reason}`);

            await fileEditor('measured.md');
            await reasonIs(null);
            assert.match(agent.status.text, /^\$\(shield\) Certimens/);

            const excluded = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, 'node_modules', 'pkg', 'index.js');
            await vscode.workspace.fs.writeFile(excluded, new Uint8Array());
            await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(excluded));
            await reasonIs('excluded');
            assert.equal(agent.status.text, t('bar.excluded'));
            assert.equal(agent.status.tooltip, t('bar.excludedTip'));

            const outside = vscode.Uri.file(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'certimens-outside-')), 'notes.md'));
            await vscode.workspace.fs.writeFile(outside, new Uint8Array());
            await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(outside));
            await reasonIs('outside');
            assert.equal(agent.status.text, t('bar.outside'));

            await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: 'markdown', content: '' }));
            await reasonIs('untitled');
            assert.equal(agent.status.text, t('bar.untitled'));
        });
    });

    await check('« exclude this file » writes its relative path to the folder\'s settings, and takes it back', async () => {
        const api = await extension.activate();
        const agent = api.agent;
        await signedIn(agent, async () => {
            const editor = await fileEditor('brouillon.md');
            const uri = editor.document.uri;
            await settled(() => agent.front && agent.front.uri.toString() === uri.toString(), 'the file is in front');
            // A window open in it: excluding seals it and ends its session first.
            await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'a'));
            assert.ok(agent.sensors.has(uri.toString()), 'the file is being measured');
            const read = () => vscode.workspace.getConfiguration('certimens', uri).inspect('exclude');
            const defaults = read().defaultValue;

            await run('certimens.toggleExclude');
            assert.deepEqual(read().workspaceFolderValue, [...defaults, 'brouillon.md']);
            assert.equal(agent.sensors.has(uri.toString()), false, 'its sensor is gone');
            assert.equal(agent.front.reason, 'excluded');
            assert.equal(agent.status.text, t('bar.excluded'));
            // Nothing typed afterwards is measured.
            await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'b'));
            assert.equal(agent.sensors.has(uri.toString()), false);

            await run('certimens.toggleExclude');
            assert.deepEqual(read().workspaceFolderValue, defaults);
            assert.equal(agent.front.reason, null);

            // Excluded by a shipped pattern, not by an entry of its own: nothing is rewritten.
            const vendored = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, 'vendor', 'lib.js');
            await vscode.workspace.fs.writeFile(vendored, new Uint8Array());
            await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vendored));
            await settled(() => agent.front && agent.front.reason === 'excluded', 'the vendored file is in front, excluded');
            const result = await agent.toggleExclude();
            assert.deepEqual(result, { done: 'pattern', name: `${vscode.workspace.workspaceFolders[0].name}/vendor/lib.js`, pattern: '**/vendor/**' });
            assert.deepEqual(read().workspaceFolderValue, defaults);
        });
    });

    // --- NOTEBOOKS ---
    // A notebook is measured as one file (src/extension.js, NOTEBOOKS): what no double can vouch
    // for is the editor's side of it — that a cell being edited is the active text editor, that
    // its change events carry offsets inside the cell, that the notebook lists its cells in the
    // order the offsets are added up in. `counts.rewrites` is only sent for a window whose
    // followed text equalled the notebook's when it was sealed: its presence is the proof.
    const { chars } = require('../../src/sensor.js');
    const CELLS = ['# Analyse\nOn charge les notes.', 'import math\nx = math.sqrt(2)', 'print(x)'];

    async function notebookEditor(name, { outputs = [] } = {}) {
        const uri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, name);
        const content = {
            cells: CELLS.map((source, index) => (index === 0
                ? { cell_type: 'markdown', metadata: {}, source }
                : { cell_type: 'code', metadata: {}, source, outputs: index === 1 ? outputs : [], execution_count: null })),
            metadata: {}, nbformat: 4, nbformat_minor: 5,
        };
        await vscode.workspace.fs.writeFile(uri, Buffer.from(JSON.stringify(content)));
        const notebook = await vscode.workspace.openNotebookDocument(uri);
        // The editor sometimes refuses to build a notebook editor while the one before it is
        // still being torn down ("Notebook Editor creation failure"): asked again, it does.
        for (let attempt = 0; ; attempt++) {
            try {
                await vscode.window.showNotebookDocument(notebook);
                return notebook;
            } catch (err) {
                if (attempt >= 5) throw err;
                await new Promise((resolve) => setTimeout(resolve, 500));
            }
        }
    }

    // Puts a cell in edit mode, as a click in it does: its editor becomes the active text editor.
    async function editCell(notebook, index) {
        const document = notebook.cellAt(index).document;
        const active = () => !!vscode.window.activeTextEditor && vscode.window.activeTextEditor.document === document;
        // Asked again when the focus was elsewhere — a kernel just selected, an editor still
        // settling: the command only acts on the notebook editor that has it.
        for (let attempt = 0; attempt < 6 && !active(); attempt++) {
            await vscode.window.showNotebookDocument(notebook, { selections: [new vscode.NotebookRange(index, index + 1)] });
            await run('notebook.cell.edit');
            for (let i = 0; i < 20 && !active(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
        }
        const seen = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document.uri.toString() : 'none';
        const shown = vscode.window.activeNotebookEditor ? vscode.window.activeNotebookEditor.notebook.uri.path : 'none';
        assert.ok(active(), `cell ${index} is not the active text editor (active text editor: ${seen}; notebook editor: ${shown})`);
        return vscode.window.activeTextEditor;
    }

    const textOf = (notebook) => notebook.getCells().map((cell) => cell.document.getText()).join('\n');

    await check('a notebook edited for real is one measured file, and its cells\' offsets are the editor\'s', async () => {
        const api = await extension.activate();
        const agent = api.agent;
        await signedIn(agent, async () => {
            const notebook = await notebookEditor('analyse.ipynb');
            assert.equal(notebook.cellCount, CELLS.length, 'the editor read the notebook');
            const key = notebook.uri.toString();
            await settled(() => agent.front && agent.front.notebook && agent.front.reason === null, 'the notebook is in front, measured');

            // Typed for real, a key at a time, in the third cell: the editor's own `type`.
            let editor = await editCell(notebook, 2);
            assert.equal(editor.document.uri.scheme, 'vscode-notebook-cell');
            const end = editor.document.positionAt(editor.document.getText().length);
            editor.selection = new vscode.Selection(end, end);
            for (const character of ' # however') await run('type', { text: character });
            assert.equal(notebook.cellAt(2).document.getText(), 'print(x) # however');
            assert.deepEqual([...agent.sensors.keys()], [key], 'one sensor, the notebook\'s — none for a cell');
            const sensor = agent.sensors.get(key);
            assert.match(sensor.documentName, /\/analyse\.ipynb$/);
            assert.match(agent.status.text, /^\$\(shield\) Certimens/);

            // The first window of a session has nothing to follow from: no key. Its volume is
            // the cells' text.
            const first = sensor.flush('save').window;
            assert.equal('rewrites' in first.counts, false);
            assert.equal(first.text.len, chars(textOf(notebook)));
            assert.deepEqual(first.runs.filter(([kind]) => kind === 'type').map(([, n]) => n), [10]);

            // A replacement typed at the end of the third cell, behind two others.
            for (let i = 0; i < 7; i++) await run('deleteLeft');
            for (const character of 'but yes') await run('type', { text: character });
            assert.equal(notebook.cellAt(2).document.getText(), 'print(x) # but yes');
            // Then the first cell grows, and the second is edited after it: every offset behind
            // the first cell has moved.
            editor = await editCell(notebook, 0);
            await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'T'));
            editor = await editCell(notebook, 1);
            await editor.edit((edit) => edit.insert(editor.document.positionAt(editor.document.getText().length), '\n'));
            const second = sensor.flush('save').window;
            assert.equal(second.counts.rewrites, 14, 'seven characters out, seven typed in their place — and the text followed to the end');
            assert.equal(sensor.shadow, textOf(notebook));

            // A cell added is not typing: the window it happens in says nothing of rewriting.
            const keys = sensor.sum.keys;
            const insert = new vscode.WorkspaceEdit();
            insert.set(notebook.uri, [vscode.NotebookEdit.insertCells(1, [new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'y = 1  # cellule ajoutée', 'python')])]);
            assert.ok(await vscode.workspace.applyEdit(insert));
            assert.equal(notebook.cellCount, CELLS.length + 1);
            editor = await editCell(notebook, 3);
            await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), '#'));
            const third = sensor.flush('save').window;
            assert.equal('rewrites' in third.counts, false);
            assert.equal(third.sum.keys, keys + 1, 'the cell added counted for nothing, the character typed for one');
            assert.equal(third.text.len, chars(textOf(notebook)));
            // And the next window follows the notebook as it now is.
            await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), '#'));
            assert.equal(sensor.flush('save').window.counts.rewrites, 0);
        });
    });

    // An output only ever changes at a kernel's word or at the editor's own: the notebook is
    // saved with one, and the editor's « clear outputs » takes it away — the same event, with
    // no kernel to install in a container.
    await check('a cell\'s output changed is not typing, and the notebook is followed again after it', async () => {
        const api = await extension.activate();
        const agent = api.agent;
        await signedIn(agent, async () => {
            const notebook = await notebookEditor('sorties.ipynb',
                { outputs: [{ output_type: 'stream', name: 'stdout', text: '1.4142135623730951\n' }] });
            assert.equal(notebook.cellAt(1).outputs.length, 1, 'the notebook was read with its output');
            const editor = await editCell(notebook, 1);
            await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), '#'));
            const sensor = agent.sensors.get(notebook.uri.toString());
            const first = sensor.flush('save').window;
            assert.equal(first.text.len, chars(textOf(notebook)), 'no output is in the volume');
            await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), '#'));
            const keys = sensor.measure.keystrokes;
            assert.notEqual(sensor.shadow, null, 'the notebook\'s text is being followed');

            await run('notebook.cell.clearOutputs');
            await settled(() => notebook.cellAt(1).outputs.length === 0, 'the output did not leave the notebook');
            // The notebook's change event follows the edit by a turn of the host.
            await settled(() => sensor.shadow === null, 'the sensor was not told the notebook changed');
            assert.equal(sensor.measure.keystrokes, keys, 'an output is nobody\'s keystroke');

            const window = sensor.flush('save').window;
            assert.equal('rewrites' in window.counts, false);
            assert.equal(window.text.len, first.text.len + 1);
            await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), '#'));
            assert.equal(sensor.flush('save').window.counts.rewrites, 0);
        });
    });

    await check(providers
        ? 'in a cell, a real paste is a `paste` and an edit is a `suggest`'
        : 'in a cell, every block is a `paste`, as this editor cannot tell', async () => {
        const api = await extension.activate();
        const agent = api.agent;
        await signedIn(agent, async () => {
            const notebook = await notebookEditor('collage.ipynb');
            const key = notebook.uri.toString();
            const lastRun = () => {
                const runs = agent.sensors.get(key).measure.runs;
                return runs[runs.length - 1].kind;
            };
            let editor = await editCell(notebook, 2);
            const before = editor.document.getText();
            editor.selection = new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 0));
            await vscode.env.clipboard.writeText(BLOCK);
            await run('editor.action.clipboardPasteAction');
            for (let i = 0; i < 50 && editor.document.getText() !== BLOCK + before; i++) {
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
            assert.equal(editor.document.getText(), BLOCK + before, 'the paste the editor would have made, and no other');
            const kinds = [lastRun()];
            editor = await editCell(notebook, 1);
            await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'def aire(rayon): return math.pi * rayon ** 2\n'));
            kinds.push(lastRun());
            assert.deepEqual(kinds, providers ? ['paste', 'suggest'] : ['paste', 'paste']);
        });
    });

    const failed = results.filter((line) => line.startsWith('  ✖'));
    console.log(`\nCertimens in VS Code ${vscode.version}:\n${results.join('\n')}\n`);
    if (failed.length) throw new Error(`${failed.length} failing case(s) in the extension host`);
};
