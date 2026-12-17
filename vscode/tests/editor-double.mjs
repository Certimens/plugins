// A double of the editor, for the suites that exercise the host (`Agent` in src/extension.js)
// rather than one of its functions: documents that hold a text and answer for their lines,
// notebooks made of them, a workspace with folders and settings, a status bar item.
//
// It is not a test file (`npm test` runs tests/*.test.mjs): front.test.mjs and notebook.test.mjs
// import it. Like every other double here it replaces the `vscode` module for the length of the
// load and changes nothing of the shipped file. What only the real editor can say — that a cell
// editor is the active text editor, that its change events carry these offsets — is exercised in
// tests/host/suite.cjs.

import Module from 'node:module';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

class Position {
    constructor(line, character) {
        this.line = line;
        this.character = character;
    }
}

class Range {
    constructor(start, end) {
        this.start = start;
        this.end = end;
    }
}

class ThemeColor {
    constructor(id) {
        this.id = id;
    }
}

class ThemeIcon {
    constructor(id) {
        this.id = id;
    }
}

const TARGET = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };

const uriOf = (scheme, path, fragment = '') => ({
    scheme, path, fragment,
    toString: () => `${scheme}://${path}${fragment ? '#' + fragment : ''}`,
});

/**
 * A text document: a text, its lines, and the offsets between the two — clamped as the
 * editor's are.
 */
export function textDocument(path, text = '', { scheme = 'file', untitled = false, fragment = '' } = {}) {
    const document = {
        uri: uriOf(scheme, path, fragment),
        isUntitled: untitled,
        text,
        reads: 0,
        get lineCount() {
            return this.text.split('\n').length;
        },
        lineAt(line) {
            const lines = this.text.split('\n');
            return { range: new Range(new Position(line, 0), new Position(line, lines[line].length)) };
        },
        offsetAt(position) {
            const lines = this.text.split('\n');
            if (position.line >= lines.length) return this.text.length;
            let offset = 0;
            for (let i = 0; i < position.line; i++) offset += lines[i].length + 1;
            return offset + Math.min(position.character, lines[position.line].length);
        },
        positionAt(offset) {
            const before = this.text.slice(0, offset).split('\n');
            return new Position(before.length - 1, before[before.length - 1].length);
        },
        getText(range) {
            if (!range) {
                this.reads++;
                return this.text;
            }
            return this.text.slice(this.offsetAt(range.start), this.offsetAt(range.end));
        },
    };
    return document;
}

/** A notebook over the cells given: each a text, kept as a document of the cell scheme. */
export function notebookDocument(path, texts, { scheme = 'file', untitled = false } = {}) {
    let handle = 0;
    const notebook = {
        uri: uriOf(scheme, path),
        isUntitled: untitled,
        cells: [],
        get cellCount() {
            return this.cells.length;
        },
        cellAt(index) {
            return this.cells[index];
        },
        getCells() {
            return [...this.cells];
        },
        // A cell made for this notebook, not yet in it.
        cell(text) {
            return { document: textDocument(path, text, { scheme: 'vscode-notebook-cell', fragment: `W${handle++}` }), notebook };
        },
    };
    notebook.cells = texts.map((text) => notebook.cell(text));
    return notebook;
}

/**
 * The editor: a `vscode` module the shipped file is loaded against, and the levers a test
 * pulls — which folders are open, what `certimens.exclude` holds at each scope, what is in
 * front.
 */
export function editorDouble() {
    const state = {
        folders: [{ name: 'projet', uri: uriOf('file', '/home/etu/projet') }],
        // `certimens.exclude` at each scope; `undefined` is "not set there".
        exclude: { default: undefined, global: undefined, workspace: undefined, folder: undefined },
        updates: [],
        asked: { configuration: 0 },
        shown: [],
        answer: undefined,
        bars: [],
        // What each quick pick offered, and how the student answers one (the item, or nothing).
        picks: [],
        pick: () => undefined,
        // What the extension handed to the system, and the documents it showed in the editor.
        opened: [],
        documents: [],
    };
    const folderOf = (uri) => state.folders.find((folder) => uri.path === folder.uri.path || uri.path.startsWith(folder.uri.path + '/'));
    const show = (kind) => (...args) => {
        state.shown.push([kind, ...args]);
        return Promise.resolve(state.answer);
    };
    const vscode = {
        version: '1.150.0',
        Position, Range, ThemeColor, ThemeIcon,
        // An address of a scheme of the extension's own, or of a file: what the statement's
        // read-only document and a handout handed to the system are named by.
        Uri: {
            from: ({ scheme, path, query = '' }) => ({ scheme, path, query, toString: () => `${scheme}:${path}${query ? '?' + query : ''}` }),
            file: (path) => ({ scheme: 'file', path, fsPath: path, toString: () => `file://${path}` }),
        },
        EventEmitter: class {
            constructor() {
                this.fired = [];
                this.event = () => ({ dispose() {} });
            }

            fire(value) {
                this.fired.push(value);
            }

            dispose() {}
        },
        ViewColumn: { Active: -1, Beside: -2 },
        StatusBarAlignment: { Left: 1, Right: 2 },
        ConfigurationTarget: TARGET,
        TextDocumentChangeReason: { Undo: 1, Redo: 2 },
        TextEditorSelectionChangeKind: { Keyboard: 1, Mouse: 2, Command: 3 },
        UIKind: { Desktop: 1, Web: 2 },
        env: {
            language: 'fr', uiKind: 1, isTelemetryEnabled: true,
            // What was handed to the system to open.
            openExternal: (uri) => {
                state.opened.push(uri);
                return Promise.resolve(true);
            },
        },
        extensions: { getExtension: () => undefined },
        window: {
            activeTextEditor: undefined,
            activeNotebookEditor: undefined,
            createStatusBarItem: () => {
                const item = { text: '', tooltip: '', accessibilityInformation: undefined, backgroundColor: undefined, command: '', shown: false, show() { this.shown = true; }, dispose() {} };
                state.bars.push(item);
                return item;
            },
            showInformationMessage: show('info'),
            showWarningMessage: show('warn'),
            showErrorMessage: show('error'),
            showTextDocument: (document, options) => {
                state.documents.push({ document, options });
                return Promise.resolve({ document });
            },
            showQuickPick: (items, options) => {
                state.picks.push({ items, options });
                return Promise.resolve(state.pick(items));
            },
        },
        workspace: {
            textDocuments: [],
            notebookDocuments: [],
            isTrusted: true,
            openTextDocument: (uri) => Promise.resolve({ uri }),
            getWorkspaceFolder: (uri) => folderOf(uri),
            asRelativePath: (uri) => {
                const folder = folderOf(uri);
                return folder ? uri.path.slice(folder.uri.path.length + 1) : uri.path;
            },
            getConfiguration: (section) => {
                state.asked.configuration++;
                if (section !== 'certimens') return { get: (key, fallback) => fallback };
                // A restricted setting: an untrusted workspace's own values are not read.
                const trusted = vscode.workspace.isTrusted;
                const scopes = state.exclude;
                return {
                    get: (key, fallback) => (trusted ? scopes.folder ?? scopes.workspace : undefined) ?? scopes.global ?? scopes.default ?? fallback,
                    inspect: () => ({
                        defaultValue: scopes.default, globalValue: scopes.global,
                        workspaceValue: scopes.workspace, workspaceFolderValue: scopes.folder,
                    }),
                    update: (key, value, target) => {
                        state.updates.push({ key, value, target });
                        const scope = { [TARGET.Global]: 'global', [TARGET.Workspace]: 'workspace', [TARGET.WorkspaceFolder]: 'folder' }[target];
                        scopes[scope] = value;
                        return Promise.resolve();
                    },
                };
            },
        },
    };

    const load = Module._load;
    Module._load = function (request, ...rest) {
        return request === 'vscode' ? vscode : load.call(this, request, ...rest);
    };
    const extension = require('../src/extension.js');
    Module._load = load;

    // The editor's storage, reduced to what the host hands on.
    const memento = (initial = {}) => {
        const map = new Map(Object.entries(initial));
        return {
            map,
            get: (key, fallback) => (map.has(key) ? map.get(key) : fallback),
            update: (key, value) => {
                if (value === undefined) map.delete(key);
                else map.set(key, value);
                return Promise.resolve();
            },
        };
    };

    /**
     * An agent as `activate` builds it, signed in unless told otherwise. What its sensors seal
     * is kept in `sealed` instead of being queued: nothing is sent from a test.
     */
    function agent({ signedIn = true, global = {} } = {}) {
        const secrets = new Map();
        const context = {
            subscriptions: [],
            globalState: memento({ signedIn, ...global }),
            workspaceState: memento(),
            secrets: {
                get: (key) => Promise.resolve(secrets.get(key)),
                store: (key, value) => Promise.resolve(secrets.set(key, value)),
                delete: (key) => Promise.resolve(secrets.delete(key)),
            },
            extension: { packageJSON: { version: '1.4.2' } },
        };
        const made = new extension.Agent(context);
        const sealed = [];
        made.engine.enqueue = (item) => {
            sealed.push(item);
            return Promise.resolve();
        };
        return { agent: made, sealed, context, bar: state.bars[state.bars.length - 1] };
    }

    /** Puts a document (or a notebook, or nothing) in front, and tells the agent as the editor would. */
    function front(agentUnderTest, subject) {
        const isNotebook = !!subject && 'cells' in subject;
        vscode.window.activeNotebookEditor = isNotebook ? { notebook: subject } : undefined;
        vscode.window.activeTextEditor = subject && !isNotebook ? { document: subject } : undefined;
        agentUnderTest.onFront();
    }

    /** A cell of a notebook in front: the notebook's editor is the active one, the cell's the active text editor. */
    function frontCell(agentUnderTest, notebook, index) {
        vscode.window.activeNotebookEditor = { notebook };
        vscode.window.activeTextEditor = { document: notebook.cells[index].document };
        agentUnderTest.onFront();
    }

    /**
     * One change of a document, applied to it and then told to the agent — the editor's order:
     * the event describes the text as it was, and the document already holds the new one.
     */
    function edit(agentUnderTest, document, rangeOffset, text, rangeLength = 0, reason = undefined) {
        document.text = document.text.slice(0, rangeOffset) + text + document.text.slice(rangeOffset + rangeLength);
        agentUnderTest.onChange({ document, contentChanges: [{ text, rangeLength, rangeOffset }], reason });
    }

    /** Typed one character at a time from `at`, as a hand does. */
    function type(agentUnderTest, document, at, text) {
        let offset = at;
        for (const character of text) {
            edit(agentUnderTest, document, offset, character);
            offset += character.length;
        }
        return offset;
    }

    /** `count` characters erased backwards from `at`, one at a time. */
    function erase(agentUnderTest, document, at, count) {
        for (let i = 1; i <= count; i++) edit(agentUnderTest, document, at - i, '', 1);
        return at - count;
    }

    return { vscode, extension, state, agent, front, frontCell, edit, type, erase, TARGET };
}
