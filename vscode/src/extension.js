// Certimens — VS Code extension, host: turns the editor's events into measurements and hands the
// finished windows to the engine client.
//
// A project is measured file by file. Each file the student writes in gets its own sensor, its
// own measurement windows and its own engine document, so a project of twenty files arrives as
// twenty documents rather than one undifferentiated blob — which is what a teacher grades.
//
// Nothing is created on the engine for a file that is merely opened: a sensor exists locally as
// soon as a document is touched, and it reaches the engine only when a window carries real
// activity (see Engine.ensureDocument).

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');

const { Sensor, SESSION_ID_BYTES, INJECTION_MIN_CHARS } = require('./sensor.js');
const { Engine, HttpError, DEFAULT_ENGINE_URL, trimUrl, deadlinePassed, assignmentOpen, assignmentLabel, byDeadline } = require('./engine.js');
const { FileQueue } = require('./queue-file.js');
const { CertimensPanel, notify, statusText, expiryText, logoutPendingText } = require('./panel.js');
const { t, plural, setLanguage } = require('./i18n.js');
const { STATEMENT_ID, statementPage, attachmentLabel, handoutFileName } = require('./statement.js');

// Files no one writes a submission in: dependencies, build output, and the lock files a package
// manager generates. Overridable through `certimens.exclude`.
const DEFAULT_EXCLUDE = [
    '**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/out/**', '**/target/**',
    '**/vendor/**', '**/.venv/**', '**/__pycache__/**', '**/*.min.*', '**/*.lock', '**/*-lock.json',
];

// A Memento is a synchronous read and an asynchronous write; the engine client asks for exactly
// that, so it is handed the editor's storage with no adapter of its own.
function storeOf(memento) {
    return {
        get: (key, fallback) => memento.get(key, fallback),
        set: (key, value) => Promise.resolve(memento.update(key, value)),
    };
}

// The offline queue, in a file of the workspace's own storage folder: appending a window there
// costs a line, where the workspace state rewrites everything it holds (queue-file.js). No
// folder — no workspace open, or a storage that is not a local path — and the engine client keeps
// it in the workspace state, as before; with no workspace, nothing is measured anyway.
function queueOf(context) {
    const uri = context.storageUri;
    return uri && uri.scheme === 'file' ? new FileQueue(uri.fsPath) : undefined;
}

function secretsOf(secrets) {
    return {
        get: (key) => secrets.get(key),
        set: (key, value) => secrets.store(key, value),
        delete: (key) => secrets.delete(key),
    };
}

// Where a measured file may live: on this machine, or on the one a remote window is connected to
// (WSL, a container, SSH). The extension runs beside the interface either way, and the editor
// hands it the documents of both; a file of any other scheme — a diff, an output pane, a
// virtual file system — is not something the student is writing a submission in.
const MEASURED_SCHEMES = new Set(['file', 'vscode-remote']);

// --- NOTEBOOKS ---
// A notebook is one file and many small documents: each cell is a text document of its own, of
// this scheme, and the editor reports what is typed cell by cell. It is measured as the file it
// is — **one sensor and one engine document per notebook**, never one per cell: two sessions
// feeding one engine document would send windows that overlap, which the engine refuses.
//
// The sensor's text is the cells' text, code and markup alike, in the notebook's order, joined
// by a line break; a change in a cell reaches the sensor with its offset moved by the length of
// what stands before that cell, and a caret likewise. The outputs are not text anybody wrote and
// are never read. A cell added, removed or moved, and an output replaced, are not typing: the
// sensor is told its text is no longer the one it followed (`UNFOLLOWED`), counts nothing, and
// takes the text again when its window is sealed.
const NOTEBOOK_CELL_SCHEME = 'vscode-notebook-cell';
// What stands between two cells in the text the sensor is given. A line break is not counted in
// the volume (`text.len`), and keeps the last word of a cell from running into the first of the
// next.
const CELL_SEPARATOR = '\n';
// A change the sensor cannot place: with no offset, it lets go of the text it followed, counts
// nothing of rewriting for the window in progress, and reads the document again when that
// window is sealed (Sensor.follow).
const UNFOLLOWED = Object.freeze([Object.freeze({ text: '', rangeLength: 0 })]);

// The length of a document in UTF-16 units, without building its text: the editor keeps the
// offsets of its lines, and the position past the last line is clamped to the end.
const lengthOf = (document) => document.offsetAt(new vscode.Position(document.lineCount, 0));

/**
 * Where a cell's document starts in its notebook's text: the units and the lines of the cells
 * before it, and its rank. Null when the notebook does not hold that cell — it was just added
 * and the notebook has not said so yet. Read from the editor at each event rather than kept:
 * a count kept beside the editor's own is one more thing that can drift from it.
 *
 * @param {vscode.NotebookDocument} notebook
 * @param {vscode.TextDocument} document
 * @returns {{ offset: number, line: number, index: number } | null}
 */
function placeIn(notebook, document) {
    let offset = 0;
    let line = 0;
    for (let index = 0; index < notebook.cellCount; index++) {
        const cell = notebook.cellAt(index).document;
        if (cell === document) return { offset, line, index };
        offset += lengthOf(cell) + CELL_SEPARATOR.length;
        line += cell.lineCount;
    }
    return null;
}

// The text of a notebook, as its sensor reads it: every cell, in order.
function notebookText(notebook) {
    return notebook.getCells().map((cell) => cell.document.getText()).join(CELL_SEPARATOR);
}

// Whether nothing but blank space follows a caret in a notebook: the rest of its cell, and the
// few cells after it. Asked near the bottom only, like `atEndOfText`.
function atEndOfNotebook(notebook, index, document, position) {
    if (notebook.cellCount - 1 - index > END_LINES || !atEndOfText(document, position)) return false;
    for (let next = index + 1; next < notebook.cellCount; next++) {
        const cell = notebook.cellAt(next).document;
        if (cell.lineCount > END_LINES + 1 || cell.getText().trim() !== '') return false;
    }
    return true;
}

const slashed = (path) => path.replace(/\\/g, '/');

// The paths `certimens.exclude` keeps out of the measurement, for the folder a file is in. The
// setting is resource-scoped: a project of a multi-root workspace has its own list.
function excludePatterns(uri) {
    const patterns = vscode.workspace.getConfiguration('certimens', uri).get('exclude', DEFAULT_EXCLUDE);
    return Array.isArray(patterns) ? patterns : [];
}

// Why the file in front is not measured, as the status bar says it: the text, then the tooltip.
const UNMEASURED = {
    excluded: ['bar.excluded', 'bar.excludedTip'],
    closed: ['bar.closed', 'doc.closed'],
    outside: ['bar.outside', 'bar.outsideTip'],
    untitled: ['bar.untitled', 'bar.untitledTip'],
    scheme: ['bar.notFile', 'bar.notFileTip'],
    notebookSource: ['bar.notebookSource', 'bar.notebookSourceTip'],
};

// The status bar item as one sentence for a screen reader: its text without the `$(icon)`, then
// its tooltip, on one line.
function barLabel(text, tooltip) {
    return [text, tooltip].map((part) => String(part || '').replace(/\$\([^)]*\)/g, '').replace(/\s+/g, ' ').trim())
        .filter(Boolean).join(' — ');
}

// --- WHAT BROUGHT A BLOCK ---
// The change event gives the text a gesture inserted, never the gesture: a paste, an accepted
// completion, an assistant's suggestion, a snippet and a code action all arrive the same way.
// What the editor does give — since VS Code 1.97, below the minimum this extension declares, so
// the API is called with no detection of it — is a look at every paste and every drop before it
// is applied: `registerDocumentPasteEditProvider`
// and the metadata of `registerDocumentDropEditProvider`. Both are registered here for
// the files this agent may measure, and both return no edit: the editor then applies its own
// paste or drop exactly as it would have — it already runs its built-in providers on every
// paste and every drop — with no widget, and no choice put to the student. They note one thing:
// a paste or a drop is landing in this document now. What is being pasted is never read: the
// sensor sees the text the change event inserted, as it always did, and nothing else.
//
// The next change of that document is then the paste. A block that lands with no note, where
// the editor would have given one, was put there by the editor or an assistant at the writer's
// command, and is a `suggest`. Where the editor cannot give one, nothing is said and a block
// stays a `paste`: not knowing is not a suggestion.

// How long a note waits for the change it announces. The editor applies a paste once every
// provider has answered — one of them may ask a language server — and offers the plain paste
// on a click after half a second. A note is spent by the first change of its document anyway,
// so its age only matters when nothing changed at all; a stale one can then only make a later
// suggestion read as a paste, which is how every block read before.
const PASTE_NOTICE_MS = 10 * 1000;
// "Paste as…" puts a list to the student before anything lands: the note waits for the choice.
const PASTE_AS_NOTICE_MS = 2 * 60 * 1000;

// The documents a paste or a drop is noted for: those this agent may measure, in any language,
// and the cells of a notebook — each cell is edited in an editor of its own, which asks the
// paste providers as any other does.
const WATCHED = [...MEASURED_SCHEMES, NOTEBOOK_CELL_SCHEME].map((scheme) => ({ scheme }));

// What a paste or a drop of text carries, and what the editor's own path and link providers
// answer to: a provider is only asked about the kinds of data it names.
const PASTED_TYPES = ['text/plain', 'text/uri-list'];
const DROPPED_TYPES = ['text/plain', 'text/uri-list', 'files'];

// Extensions that bring the clipboard in by edits of their own, without the editor's paste: a
// Vim or a Neovim mode's `p`. With one of them installed, a paste can land unannounced, so no
// block is called a suggestion.
const PASTES_ON_ITS_OWN = ['vscodevim.vim', 'asvetliakov.vscode-neovim'];

/**
 * Registers the two providers that tell a paste or a drop from every other block, where the
 * editor consults them; returns what to dispose, and nothing where it does not.
 *
 * @param {Agent} agent
 * @returns {vscode.Disposable[]}
 */
function watchPastes(agent) {
    // In a browser tab (a codespace, code-server) the editor's own Paste — from the menu or the
    // palette — reads the clipboard and writes it in without asking any provider: a paste would
    // land unannounced, so none is announced at all, and the round trip is not added.
    if (vscode.env.uiKind === vscode.UIKind.Web) return [];
    // A provider declares the kinds of edit it may return; this one returns none. `Text` keeps
    // it asked when the student picks "Paste as…" plain text.
    const kinds = [vscode.DocumentDropOrPasteEditKind.Text];
    // Both are stable API of every editor this extension installs on (`engines.vscode`), so
    // neither is looked for before it is called. The guard below is not a detection: a
    // registration the editor refuses for any reason must not keep the extension from
    // activating, nor leave half a watch behind.
    /** @type {vscode.Disposable[]} */
    const registered = [];
    try {
        registered.push(vscode.languages.registerDocumentPasteEditProvider(WATCHED, {
            // Neither `ranges` nor `dataTransfer` is looked at: what is pasted is not read.
            provideDocumentPasteEdits(document, ranges, dataTransfer, context) {
                const pasteAs = context.triggerKind === vscode.DocumentPasteTriggerKind.PasteAs;
                agent.notePaste(document, pasteAs ? PASTE_AS_NOTICE_MS : PASTE_NOTICE_MS);
                return undefined;
            },
        }, { providedPasteEditKinds: kinds, pasteMimeTypes: PASTED_TYPES }));
        registered.push(vscode.languages.registerDocumentDropEditProvider(WATCHED, {
            provideDocumentDropEdits(document) {
                agent.notePaste(document, PASTE_NOTICE_MS);
                return undefined;
            },
        }, { providedDropEditKinds: kinds, dropMimeTypes: DROPPED_TYPES }));
    } catch (err) {
        // Half a watch would announce pastes and not drops: a drop would read as a suggestion.
        for (const disposable of registered) disposable.dispose();
        warn(err);
        return [];
    }
    agent.announcing = true;
    return registered;
}

// A project's identity, derived from its folder path but never carrying it: what travels to the
// engine is the path inside the project, never the one above it, which names the student's
// account and the machine's layout.
function projectId(folder) {
    return crypto.createHash('sha1').update(folder.uri.toString()).digest('hex').slice(0, 8);
}

// A folder whose own name says who the student is: their home folder — its name is the name of
// their account — or the root of a disk. Told by where it is, on this machine or on the one a
// remote window is connected to, whose home this side cannot ask for: `/home/<name>`,
// `/Users/<name>`, `/root`, with or without a drive in front.
const HOME_PATH = /^(?:\/[a-z]:)?\/(?:(?:home|users)\/[^/]+|root)$/i;
const ROOT_PATH = /^(?:\/[a-z]:)?$/i;

function isPersonalFolder(folder) {
    const path = String(folder.uri.path || '').replace(/\/+$/, '');
    if (ROOT_PATH.test(path) || HOME_PATH.test(path)) return true;
    if (folder.uri.scheme !== 'file') return false;
    // A home folder kept anywhere else, on this machine: asked of the system.
    const here = slashed(String(folder.uri.fsPath || '')).replace(/\/+$/, '').toLowerCase();
    return here !== '' && here === slashed(os.homedir()).replace(/\/+$/, '').toLowerCase();
}

/**
 * The name a file of `folder` is given to the engine: `project/path/in/the/project`. The project
 * is the folder's name — except a home folder or the root of a disk, whose name is the student's
 * account or nothing at all: the path inside it then stands alone.
 *
 * @param {vscode.WorkspaceFolder} folder
 * @param {string} relative the file's path inside the folder, with forward slashes
 */
function documentNameOf(folder, relative) {
    return isPersonalFolder(folder) ? relative : `${folder.name}/${relative}`;
}

class Agent {
    constructor(context) {
        this.context = context;
        this.engine = new Engine({
            store: storeOf(context.globalState),
            // The queue and the files' engine documents belong to the workspace: the global
            // state is one value shared by every window, where two writers lose each other's
            // windows (see ACCOUNT_KEYS in engine.js).
            local: storeOf(context.workspaceState),
            queue: queueOf(context),
            secrets: secretsOf(context.secrets),
            userAgent: userAgent(context),
            // The same build, as its own field: the User-Agent is a sentence the engine parses
            // loosely for a client family, while `X-Certimens-Agent` is a value it stores and
            // shows. Deriving one from the other would make a change of wording in the first a
            // silent change of data in the second.
            version: extensionVersion(context),
            hostLanguage: vscode.env.language,
            runtime: runtimeOf(),
            // The editor's telemetry setting (`telemetry.telemetryLevel`), read at each count:
            // off, this agent counts and sends nothing (docs/moteur.md, « Quand et comment »).
            telemetryEnabled: () => vscode.env.isTelemetryEnabled,
            // Another account is about to take over (Engine.adoptToken).
            endSessions: () => this.endSessions('logout'),
            schedule: (fn, ms) => setInterval(fn, ms),
            cancel: (id) => clearInterval(id),
        });
        // One sensor per file being written in, keyed by the file's URI — a notebook's own, for
        // all its cells.
        this.sensors = new Map();
        // The account they measure for (`followAccount`).
        this.accountEpoch = this.engine.epoch();
        // The notebooks among them, by the same key: the sensor of such a file is fed by its
        // cells, and never by the file's raw text.
        /** @type {Map<string, vscode.NotebookDocument>} */
        this.followed = new Map();
        // The notebook each cell document belongs to, by the cell's URI: asked at every
        // keystroke in a cell, answered by a walk of the notebooks once. Emptied whenever a
        // notebook gains or loses a cell, opens or closes.
        /** @type {Map<string, vscode.NotebookDocument>} */
        this.cellHomes = new Map();
        // The files open as notebooks, by URI: their raw text, opened beside, is not measured.
        /** @type {Set<string>} */
        this.openNotebooks = new Set((vscode.workspace.notebookDocuments || []).map((n) => n.uri.toString()));
        // Exclusion decisions, keyed by file identity. An excluded document has no sensor to
        // remember it, so without this the list is re-walked on every event.
        this.exclusions = new Map();
        // What stands in front of the student, and whether it is measured (`lookFront`): worked
        // out when the active editor or the settings change, read by the bar and the panel.
        /** @type {{ identity: any, file: any, reason: string | null, uri: vscode.Uri, notebook: boolean } | null} */
        this.front = null;
        // Whether the token's coming expiry was already announced since the editor started.
        this.expiryWarned = false;
        // Listeners on the measurement's own state (the panel, the status bar). The engine has
        // its own for the queue: what is suspended here is the sensor, not the sending.
        this.listeners = [];
        // Whether the editor announces pastes and drops to this agent (see watchPastes), and
        // the notes it gave, by document: until when each explains the next change.
        this.announcing = false;
        /** @type {Map<string, number>} */
        this.notices = new Map();
        this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
        this.status.command = 'certimens.focusPanel';
        context.subscriptions.push(this.status);
        context.subscriptions.push({ dispose: this.engine.onChange(() => {
            this.dropClosed();
            this.refreshStatus();
        }) });
    }

    // --- 1. SUSPENDING THE MEASUREMENT ---
    // Suspension is explicit and it lasts: it survives a reload of the window, and only an
    // explicit resume lifts it. An agent that quietly resumed would be worse than one that never
    // paused, since the student would believe they are measured when they are not.
    paused() {
        return this.context.globalState.get('paused', false);
    }

    // The one question every event handler asks. Measurement belongs to a session: signing out
    // revokes the token, and what the student writes afterwards is nobody's to send — the queue
    // would hold it for whichever account pairs next. A suspension and a sign-out stop the same
    // thing for different reasons, and a handler that remembers only one of them is how both
    // shipped. Read synchronously, which is why it is a flag in the store and not the secret.
    measuring() {
        this.followAccount();
        return !this.paused() && this.signedIn();
    }

    // The account may have changed in another window, which can only end its own sensors: those
    // open here belong to the account before, and go with it. Their last windows are nobody's to
    // send any more (`startSensor`).
    followAccount() {
        const epoch = this.engine.epoch();
        if (epoch === this.accountEpoch) return;
        this.accountEpoch = epoch;
        this.expiryWarned = false;
        this.endSessions('logout');
        this.dropClosed();
    }

    signedIn() {
        return this.context.globalState.get('signedIn', false);
    }

    async setPaused(paused) {
        if (paused === this.paused()) return;
        // The window in progress is closed before the pause: what was measured is already the
        // engine's, and nothing keeps accumulating behind a suspended sensor.
        if (paused) this.flushAll('pause');
        await this.context.globalState.update('paused', paused);
        this.refreshStatus();
        this.emit();
    }

    // Tells the panel that what it shows of the measurement changed.
    emit() {
        for (const listener of [...this.listeners]) listener();
    }

    onStateChange(listener) {
        this.listeners.push(listener);
        return () => {
            this.listeners = this.listeners.filter((l) => l !== listener);
        };
    }

    // --- 2. WHAT IS MEASURED ---
    // The identity of a document for the engine: a project id and the path inside the project.
    // A file outside any workspace folder, an untitled buffer, a git diff, an output pane or an
    // excluded path is not measured at all — its `null` is what keeps a sensor from ever being
    // created for it.
    identify(document) {
        return this.explain(document).identity;
    }

    // The same, with the reason when it is not measured — what the status bar says of the file
    // in front. `file` is the identity the path has in its project, measured or not: it is what
    // an exclusion names.
    explain(document) {
        const uri = document.uri;
        if (document.isUntitled) return { identity: null, file: null, reason: 'untitled', uri, notebook: false };
        const { identity: file, reason } = this.locate(uri);
        if (!file) return { identity: null, file: null, reason, uri, notebook: false };
        // The raw text of a file that is open as a notebook: the notebook is what is measured,
        // and one file has one sensor.
        if (this.openNotebooks.has(uri.toString())) return { identity: null, file, reason: 'notebookSource', uri, notebook: false };
        if (this.isExcluded(file, uri)) return { identity: null, file, reason: 'excluded', uri, notebook: false };
        if (this.engine.closed(file.documentId)) return { identity: null, file, reason: 'closed', uri, notebook: false };
        return { identity: file, file, reason: null, uri, notebook: false };
    }

    // A notebook is identified as the file it is, by the path of the notebook itself.
    explainNotebook(notebook) {
        const uri = notebook.uri;
        if (notebook.isUntitled) return { identity: null, file: null, reason: 'untitled', uri, notebook: true };
        const { identity: file, reason } = this.locate(uri);
        if (!file) return { identity: null, file: null, reason, uri, notebook: true };
        if (this.isExcluded(file, uri)) return { identity: null, file, reason: 'excluded', uri, notebook: true };
        if (this.engine.closed(file.documentId)) return { identity: null, file, reason: 'closed', uri, notebook: true };
        return { identity: file, file, reason: null, uri, notebook: true };
    }

    // The same, for a path that may no longer hold a file — the old side of a rename.
    identifyUri(uri) {
        return this.locate(uri).identity;
    }

    // A path's identity in its project, or why it has none.
    locate(uri) {
        if (!MEASURED_SCHEMES.has(uri.scheme)) return { identity: null, reason: 'scheme' };
        const folder = vscode.workspace.getWorkspaceFolder(uri);
        if (!folder) return { identity: null, reason: 'outside' };
        const relative = slashed(vscode.workspace.asRelativePath(uri, false));
        return {
            identity: {
                relative,
                documentId: `vscode:${projectId(folder)}:${relative}`,
                documentName: documentNameOf(folder, relative),
            },
            reason: null,
        };
    }

    // An excluded path has no sensor, so nothing caches its decision: without this the whole
    // pattern list was walked again on every keystroke in every excluded file, and again on every
    // panel refresh. The answer only changes when the setting does.
    isExcluded(file, uri) {
        const known = this.exclusions.get(file.documentId);
        if (known !== undefined) return known;
        const excluded = excludePatterns(uri).some((pattern) => matches(pattern, file.relative));
        this.exclusions.set(file.documentId, excluded);
        return excluded;
    }

    // Called when `certimens.exclude` changes: the cached decisions were taken under the old
    // list, and so were the sensors. A file the student has just excluded stops being measured
    // now, not when it is next closed — the setting is the one lever they have over what is
    // measured, and it has to do what it says.
    resetExclusions() {
        this.exclusions.clear();
        for (const document of vscode.workspace.textDocuments) {
            const key = document.uri.toString();
            if (this.sensors.has(key) && !this.followed.has(key) && !this.identify(document)) this.retire(key);
        }
        for (const [key, notebook] of [...this.followed]) {
            if (!this.explainNotebook(notebook).identity) this.retire(key);
        }
        this.onFront();
    }

    // --- 2b. THE FILE IN FRONT ---
    // Whether the file the student is looking at is measured, and why not when it is not. Worked
    // out here — when another editor comes in front, when the settings or the folders change —
    // and never while typing: the bar and the panel read the answer.
    lookFront() {
        const notebook = vscode.window.activeNotebookEditor;
        const editor = vscode.window.activeTextEditor;
        if (notebook) {
            this.front = this.explainNotebook(notebook.notebook);
        } else if (editor && editor.document.uri.scheme === NOTEBOOK_CELL_SCHEME) {
            const home = this.notebookOf(editor.document);
            this.front = home
                ? this.explainNotebook(home)
                : { identity: null, file: null, reason: 'scheme', uri: editor.document.uri, notebook: false };
        } else {
            this.front = editor ? this.explain(editor.document) : null;
        }
        return this.front;
    }

    // Another editor came in front, or what decides of the one in front changed.
    onFront() {
        this.lookFront();
        this.refreshStatus();
        this.emit();
    }

    /**
     * Excludes the file in front from the measurement, or measures it again
     * (`certimens.toggleExclude`): its project-relative path is added to `certimens.exclude` at
     * the scope of its folder, or taken out of the list that holds it. Returns what was done:
     * 'excluded', 'included', or the reason nothing was — 'none' (no file of a project in
     * front), 'pattern' (excluded by a broader pattern, which this command does not rewrite),
     * 'untrusted' (the workspace's settings are not read: writing one would change nothing).
     *
     * @returns {Promise<{ done: string, name?: string, pattern?: string }>}
     */
    async toggleExclude() {
        const front = this.lookFront();
        if (!front || !front.file) return { done: 'none' };
        const { file, uri } = front;
        const name = file.documentName;
        const patterns = excludePatterns(uri);
        const hits = patterns.filter((pattern) => matches(pattern, file.relative));
        // Excluded by a pattern that names more than this file — a shipped default, a folder:
        // taking it out would measure files nobody asked about, and adding the path would
        // change nothing. Said, not pretended.
        const broader = hits.find((pattern) => pattern !== file.relative);
        if (broader !== undefined) return { done: 'pattern', name, pattern: broader };
        // `certimens.exclude` is a restricted setting: in a workspace that is not trusted the
        // editor ignores what the workspace says of it.
        if (vscode.workspace.isTrusted === false) return { done: 'untrusted', name };
        const config = vscode.workspace.getConfiguration('certimens', uri);
        if (hits.length === 0) {
            // As pausing does: the window in progress is sealed and its session ended first —
            // what was measured until now is the engine's, and nothing is measured after.
            this.retire(uri.toString());
            await config.update('exclude', [...patterns, file.relative], vscode.ConfigurationTarget.WorkspaceFolder);
            this.resetExclusions();
            return { done: 'excluded', name };
        }
        // Its own entry: taken out of the list in force, at the scope that holds it.
        const inspected = /** @type {any} */ (config.inspect('exclude') || {});
        const scopes = [
            [inspected.workspaceFolderValue, vscode.ConfigurationTarget.WorkspaceFolder],
            [inspected.workspaceValue, vscode.ConfigurationTarget.Workspace],
            [inspected.globalValue, vscode.ConfigurationTarget.Global],
        ];
        const [value, target] = scopes.find(([list]) => Array.isArray(list)) || [patterns, vscode.ConfigurationTarget.WorkspaceFolder];
        await config.update('exclude', /** @type {string[]} */ (value).filter((pattern) => pattern !== file.relative), target);
        this.resetExclusions();
        return { done: 'included', name };
    }

    // --- 2c. NOTEBOOKS ---
    // The notebook a cell's document belongs to, or null: the input box of an interactive
    // window, a cell the editor has not attached yet.
    notebookOf(document) {
        const key = document.uri.toString();
        const known = this.cellHomes.get(key);
        if (known) return known;
        for (const notebook of vscode.workspace.notebookDocuments) {
            for (const cell of notebook.getCells()) this.cellHomes.set(cell.document.uri.toString(), notebook);
        }
        return this.cellHomes.get(key) || null;
    }

    // The key a document's sensor and paste notes are kept under: its notebook's for a cell,
    // its own otherwise.
    keyOf(document) {
        if (document.uri.scheme === NOTEBOOK_CELL_SCHEME) {
            const notebook = this.notebookOf(document);
            if (notebook) return notebook.uri.toString();
        }
        return document.uri.toString();
    }

    // The key of what is in front, when it may have a sensor.
    frontKey() {
        const notebook = vscode.window.activeNotebookEditor;
        if (notebook) return notebook.notebook.uri.toString();
        const editor = vscode.window.activeTextEditor;
        if (!editor) return null;
        const key = this.keyOf(editor.document);
        // The raw text of a file measured as a notebook is not what its sensor follows.
        return editor.document.uri.scheme !== NOTEBOOK_CELL_SCHEME && this.followed.has(key) ? null : key;
    }

    onNotebookOpen(notebook) {
        const key = notebook.uri.toString();
        this.openNotebooks.add(key);
        this.cellHomes.clear();
        // The same file was being measured as raw text: that session ends here, and the
        // notebook's own starts with its first keystroke. One file, one sensor.
        if (this.sensors.has(key) && !this.followed.has(key)) this.retire(key);
        this.onFront();
    }

    onNotebookClose(notebook) {
        const key = notebook.uri.toString();
        this.openNotebooks.delete(key);
        this.cellHomes.clear();
        if (this.followed.has(key)) this.retire(key);
        this.onFront();
    }

    onNotebookSave(notebook) {
        if (!this.measuring()) return;
        const key = notebook.uri.toString();
        const sensor = this.followed.has(key) && this.sensors.get(key);
        if (sensor) sensor.flush('save');
    }

    // The notebook itself changed. What is typed in a cell arrives as a change of that cell's
    // document (`onChange`) and is not read again here. What is left is not typing: a cell
    // added, removed or moved shifts every offset after it, and an output replaced is the
    // kernel's doing — the sensor is told its text is no longer the one it followed.
    onNotebookChange(event) {
        const structural = event.contentChanges.length > 0;
        if (structural) this.cellHomes.clear();
        if (!this.measuring()) return;
        const key = event.notebook.uri.toString();
        const sensor = this.followed.has(key) && this.sensors.get(key);
        if (!sensor) return;
        if (structural || event.cellChanges.some((change) => change.outputs !== undefined)) sensor.foreign(UNFOLLOWED);
    }

    sensorFor(document) {
        const key = document.uri.toString();
        const existing = this.sensors.get(key);
        if (existing) return existing;
        const identity = this.identify(document);
        return identity ? this.startSensor(key, identity, () => document.getText()) : null;
    }

    // The one sensor of a notebook, whichever of its cells is being written in.
    sensorForNotebook(notebook) {
        const key = notebook.uri.toString();
        const existing = this.sensors.get(key);
        if (existing) return existing;
        const { identity } = this.explainNotebook(notebook);
        if (!identity) return null;
        this.followed.set(key, notebook);
        return this.startSensor(key, identity, () => notebookText(notebook));
    }

    startSensor(key, identity, text) {
        const epoch = this.engine.epoch();
        const sensor = new Sensor({
            documentId: identity.documentId,
            documentName: identity.documentName,
            // Read when a block lands in one shot — it is how the sensor tells a sentence
            // duplicated from the document from one brought into it — and when a window is
            // sealed, for its size: the sensor keeps that
            // one reading in memory until the next, to measure how far the text moved, and
            // sends lengths only.
            text,
            // A session is one stretch of measuring one file. Its name is drawn at random and
            // derived from nothing: not the account, not the machine, not the path.
            newSession: () => crypto.randomBytes(SESSION_ID_BYTES).toString('base64url'),
            // Node's monotonic clock, on which the sensor measures every duration. The engine
            // reads it beside the wall clock, which only dates a window: a wall clock that was
            // set back between two windows shows, and moves nothing that was measured.
            monotonic: () => performance.now(),
            // A window sealed after the session ended — the idle timer of a keystroke typed
            // while signing out — is nobody's to send: queued, it would wait for whichever
            // account pairs next. So is one sealed after another account took over.
            flushed: (item) => {
                if (this.signedIn() && this.engine.epoch() === epoch) this.engine.enqueue(item, epoch).catch(warn);
            },
            schedule: (fn, ms) => setTimeout(this.engine.guard(fn), ms),
            cancel: (id) => clearTimeout(id),
        });
        this.sensors.set(key, sensor);
        this.engine.noteName(identity.documentId, identity.documentName).catch(warn);
        return sensor;
    }

    // --- 3. EDITOR EVENTS ---
    onChange(event) {
        if (!this.measuring() || event.contentChanges.length === 0) return;
        const document = event.document;
        // A cell is written in for its notebook: same sensor, offsets moved to where the cell
        // stands in the notebook's text.
        const notebook = document.uri.scheme === NOTEBOOK_CELL_SCHEME ? this.notebookOf(document) : null;
        if (!notebook && document.uri.scheme === NOTEBOOK_CELL_SCHEME) return;
        const key = (notebook || document).uri.toString();
        // The raw text of a file measured as a notebook is not what its sensor follows.
        if (!notebook && this.followed.has(key)) return;
        let changes = event.contentChanges.map(asChange);
        if (notebook) {
            const place = placeIn(notebook, document);
            changes = place ? changes.map((change) => ({ ...change, rangeOffset: change.rangeOffset + place.offset })) : null;
        }
        // Only the file in front of the student is being written by them. The event fires for
        // every document of the workspace, whoever changed it: a symbol renamed across twenty
        // files, a log reloaded from disk, a formatter run on a file in the background. Counted,
        // each became keystrokes nobody typed and an engine document nobody wrote.
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document !== document) {
            // Not counted — but a file being measured has changed, and its sensor follows the
            // text from one change to the next to know what a later edit removes (sensor.js,
            // REWRITTEN MATTER): it is told, so that what it follows stays the document.
            const followed = this.sensors.get(key);
            if (followed) followed.foreign(changes || UNFOLLOWED);
            return;
        }
        const known = this.sensors.size;
        const sensor = notebook ? this.sensorForNotebook(notebook) : this.sensorFor(document);
        if (!sensor) return;
        if (!changes) {
            // A cell the notebook does not list yet: where it was typed is not known.
            sensor.foreign(UNFOLLOWED);
            return;
        }
        sensor.change(changes, reasonOf(event.reason), Date.now(), { pasted: this.pastedInto(event, key) });
        // The bar counts the files measured: it has something new to say when one was added,
        // not at every keystroke. The queue redraws it by itself (Engine.onChange).
        if (this.sensors.size !== known) {
            this.refreshStatus();
            this.emit();
        }
    }

    // The editor is about to apply a paste or a drop to `document` (see watchPastes). Noted
    // whether or not the file is measured yet: the paste may be what starts measuring it.
    notePaste(document, life) {
        this.notices.set(this.keyOf(document), performance.now() + life);
    }

    // What is known of the gesture behind this change, for the sensor (`Sensor.change`): true
    // for the paste or the drop the editor announced, false for a change it would have announced
    // and did not, undefined where it cannot tell.
    pastedInto(event, key = this.keyOf(event.document)) {
        const until = this.notices.get(key);
        // A note is spent by the first change of its document, whatever that change carries: it
        // is the paste the editor announced, or a keystroke that cancelled it — the editor drops
        // a paste whose document changed while its providers were answering.
        if (until !== undefined) this.notices.delete(key);
        if (!this.announcing) return undefined;
        if (until !== undefined && performance.now() <= until) return true;
        // Only a change long enough to be a block reads the answer, so an ordinary keystroke
        // asks nothing more of the editor. The length in UTF-16 units bounds the characters.
        if (!event.contentChanges.some((c) => c.text.length > INJECTION_MIN_CHARS)) return false;
        // A paste can still land without a note: with `editor.pasteAs.enabled` off the editor
        // asks no paste provider at all, and an extension that writes the clipboard in by its own
        // edits asks none either.
        if (!vscode.workspace.getConfiguration('editor', event.document).get('pasteAs.enabled', true)) return undefined;
        if (PASTES_ON_ITS_OWN.some((id) => vscode.extensions.getExtension(id))) return undefined;
        return false;
    }

    onSelection(event) {
        if (!this.measuring()) return;
        const document = event.textEditor.document;
        const cell = document.uri.scheme === NOTEBOOK_CELL_SCHEME;
        const notebook = cell ? this.notebookOf(document) : null;
        if (cell && !notebook) return;
        const key = (notebook || document).uri.toString();
        // A move in a file never written in opens no window: reading a project is not writing it.
        const sensor = this.sensors.get(key);
        if (!sensor || (!cell && this.followed.has(key))) return;
        const selected = event.selections.some((s) => !s.isEmpty);
        // Where the primary cursor went: the sensor measures a keyboard move by its distance,
        // the editor never saying which key made it.
        const active = event.selections[0].active;
        // Its offset too: it is what tells a caret that stayed where a replacement is being
        // typed from one that left it (sensor.js, REWRITTEN MATTER).
        const offset = document.offsetAt(active);
        if (!notebook) {
            sensor.move(kindOf(event.kind), selected, Date.now(), { line: active.line, character: active.character, offset },
                atEndOfText(document, active));
            return;
        }
        // In a notebook the caret is placed in the notebook's text, as the changes are.
        const place = placeIn(notebook, document);
        if (!place) return;
        sensor.move(kindOf(event.kind), selected, Date.now(),
            { line: place.line + active.line, character: active.character, offset: place.offset + offset },
            atEndOfNotebook(notebook, place.index, document, active));
    }

    // Leaving the editor closes the window of the file being written, and only that one: the
    // other sensors hold windows that ended before the student left. Coming back is signalled
    // too — not as an activity, but to date what is injected just after it.
    onWindowState(state) {
        // The state may have changed in another window while this one was behind: a suspension,
        // a sign-out. Coming back to the front is when the bar must say so.
        if (state.focused) this.refreshStatus();
        if (!this.measuring()) return;
        const key = this.frontKey();
        const sensor = key && this.sensors.get(key);
        if (state.focused) {
            // A departure belongs to the file it was counted in: the others were not come back
            // to, and must not date a later return that no exit of theirs precedes.
            for (const other of this.sensors.values()) {
                if (other !== sensor) other.forgetDeparture();
            }
            if (sensor) sensor.focus();
        } else if (sensor) {
            sensor.blur();
        }
    }

    onSave(document) {
        if (!this.measuring()) return;
        const key = document.uri.toString();
        // A notebook's sensor is sealed by the notebook's own save (`onNotebookSave`).
        const sensor = !this.followed.has(key) && this.sensors.get(key);
        if (sensor) sensor.flush('save');
    }

    onClose(document) {
        const key = document.uri.toString();
        // The raw text of a notebook's file closing says nothing of the notebook.
        if (this.followed.has(key)) return;
        this.retire(key);
    }

    // A file stops being measured in this window — closed, excluded: its window is sealed, its
    // session ended, and its sensor let go.
    retire(key) {
        this.notices.delete(key);
        const sensor = this.sensors.get(key);
        if (!sensor) return;
        sensor.flush('close');
        this.sensors.delete(key);
        this.followed.delete(key);
        this.refreshStatus();
    }

    // The engine said a document is closed: its sensor ends, and the file in front says why. And
    // the other way round: a file in front that was closed under another account, or whose engine
    // document was replaced by a new one, is measured again and must not be said closed.
    // Nothing to look at while no sensor runs and the file in front is not one of them.
    dropClosed() {
        for (const [key, sensor] of [...this.sensors]) {
            if (this.engine.closed(sensor.documentId)) this.retire(key);
        }
        const { file, reason } = this.front || {};
        if (file && (!reason || reason === 'closed') && this.engine.closed(file.documentId) !== (reason === 'closed')) this.onFront();
    }

    // A file renamed or moved keeps its measurements: its engine document is renamed, not
    // replaced, and everything known under the old path follows it to the new one — the file
    // reopened there is the same document, and the windows still waiting go with it. A folder
    // arrives as one entry and carries every file below it.
    onRename(event) {
        for (const { oldUri, newUri } of event.files) {
            const prefix = oldUri.toString() + '/';
            for (const [key, sensor] of [...this.sensors]) {
                if (key !== oldUri.toString() && !key.startsWith(prefix)) continue;
                sensor.flush('rename');
                this.sensors.delete(key);
                this.followed.delete(key);
            }
            const from = this.identifyUri(oldUri);
            const to = this.identifyUri(newUri);
            // Moved out of every project: nothing follows it, and it is no longer measured.
            if (!from || !to) continue;
            // Moved to a path `certimens.exclude` keeps out of the measurement: that path is not
            // the engine's to know, so the engine document keeps the last name it was given and
            // nothing is moved. Asked with the list in force, not a decision cached before.
            this.exclusions.delete(to.documentId);
            if (this.isExcluded(to, newUri)) continue;
            this.engine.moveFile(from.documentId, to.documentId, to.documentName)
                .then(() => this.engine.drain())
                .catch(warn);
        }
        this.exclusions.clear();
        this.onFront();
    }

    // The end of an account's session in this window: every open window is sealed, and no sensor
    // outlives it. One that did would carry its session, its rank and its reading of the text
    // into the next account's first window.
    endSessions(reason) {
        this.flushAll(reason);
        this.sensors.clear();
        this.followed.clear();
        this.refreshStatus();
    }

    // --- 4. STATUS ---
    // The status bar carries a state, not the brand: what it must say is whether the measurement
    // is running, and how much has not reached the engine yet.
    refreshStatus() {
        const status = this.engine.status();
        const queued = this.engine.pending();
        const measured = this.sensors.size;
        const front = this.front;
        // What waits, since when, and until when the engine asked to be left alone: the
        // panel's own sentence, so the two never say two things.
        const waiting = () => statusText(status, queued, false,
            { since: this.engine.oldestWaiting(), retryAt: this.engine.retryAt() }).text;
        if (this.paused()) {
            // Said plainly and permanently: a suspended measurement that looks like a running one
            // is the one state this bar must never produce.
            this.status.text = t('bar.paused');
            this.status.tooltip = t('bar.pausedTip');
            this.status.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
        } else if (!this.signedIn() || status.state === 'unconfigured' || status.state === 'auth_error') {
            // Nobody signed in is asked of the session itself, not only of the sending status:
            // the status is this workspace's, and a sign-out made in another window is known
            // here before anything has written it.
            this.status.text = t('bar.offline');
            this.status.tooltip = t('bar.offlineTip');
            this.status.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
        } else if (this.engine.exempt()) {
            // Nothing is sent for this account: the bar must not read as a measurement running.
            this.status.text = t('bar.exempt');
            this.status.tooltip = t('account.exempt');
            this.status.backgroundColor = undefined;
        } else if (front && front.reason && UNMEASURED[front.reason]) {
            // The file in front is not measured, and why: a student who believes a file is
            // measured when it is not learns it the day it is graded.
            const [text, tip] = UNMEASURED[front.reason];
            this.status.text = t(text);
            this.status.tooltip = queued > 0 ? `${t(tip)}\n${waiting()}` : t(tip);
            this.status.backgroundColor = undefined;
        } else if (queued > 0) {
            this.status.text = t('bar.queued', { count: queued });
            this.status.tooltip = waiting();
            this.status.backgroundColor = undefined;
        } else {
            this.status.text = plural('bar.measuring', measured);
            this.status.tooltip = t('bar.measuringTip');
            this.status.backgroundColor = undefined;
        }
        // What a screen reader says of the item. Left to itself the editor reads the text and
        // nothing else: the tooltip — which is where the bar says *why* a file is not measured,
        // and what to do about it — only exists under a pointer. Both are given, without the
        // icon's `$(name)`, and the role says the item can be pressed (it opens the panel).
        this.status.accessibilityInformation = { label: barLabel(this.status.text, this.status.tooltip), role: 'button' };
        this.status.show();
        this.warnExpiry();
    }

    // The token is about to expire: said once since the editor started, for a student who never
    // opens the panel — where the line stays.
    warnExpiry() {
        if (this.expiryWarned || !this.signedIn()) return;
        const text = expiryText(this.engine.tokenExpiryDays());
        if (!text) return;
        this.expiryWarned = true;
        void notify.warn(text);
    }

    // Every open window of every file, so nothing measured is lost when VS Code closes.
    flushAll(reason) {
        for (const sensor of this.sensors.values()) sensor.flush(reason);
    }
}

// The user agent the engine recognizes this agent by (its client family). Node sends none of
// the headers a browser
// adds on its own, so without it every push would be filed as coming from a client the platform
// does not know. It carries the extension's version and the editor's, the way a browser's does —
// what it must not carry is anything naming the student.
function userAgent(context) {
    return `Certimens-VSCode/${extensionVersion(context)} (VS Code ${vscode.version}; Node ${process.versions.node})`;
}

// This extension's own build, as the Marketplace package declares it. A checkout that was never
// packaged has none to claim and says 0.0.0 — the number the four other agents fall back on.
function extensionVersion(context) {
    return (context.extension && context.extension.packageJSON.version) || '0.0.0';
}

// How many lines from the last one a caret may be and still be asked about: a file ends on a
// line break more often than not, and sometimes on two.
const END_LINES = 3;

// Whether nothing but blank space follows the caret — the end of the text, as a writer means
// it: the last line of code of a file that ends on a line break is the end, though the editor
// counts one more line below it. Only asked near the bottom, so what is read is a few
// characters and never the file.
function atEndOfText(document, position) {
    if (document.lineCount - 1 - position.line > END_LINES) return false;
    const last = document.lineAt(document.lineCount - 1);
    return document.getText(new vscode.Range(position, last.range.end)).trim() === '';
}

// What the sensor is given of a change: what it inserted, how many characters it replaced, and
// where — never the range's text, which the editor does not hand over anyway.
function asChange(change) {
    return { text: change.text, rangeLength: change.rangeLength, rangeOffset: change.rangeOffset };
}

function reasonOf(reason) {
    if (reason === vscode.TextDocumentChangeReason.Undo) return 'undo';
    if (reason === vscode.TextDocumentChangeReason.Redo) return 'redo';
    return '';
}

function kindOf(kind) {
    if (kind === vscode.TextEditorSelectionChangeKind.Mouse) return 'mouse';
    if (kind === vscode.TextEditorSelectionChangeKind.Keyboard) return 'keyboard';
    return 'command';
}

// Within one segment: '*' matches any run of characters, '?' exactly one, and neither crosses a
// separator. Greedy with a single backtrack point, which is what keeps the cost proportional to
// the pattern and the path rather than to what the pattern contains.
function matchSegment(pattern, text) {
    let p = 0;
    let t = 0;
    let star = -1;
    let resume = 0;
    while (t < text.length) {
        if (pattern[p] === '?' || (pattern[p] !== undefined && pattern[p] !== '*' && pattern[p] === text[t])) {
            p++;
            t++;
        } else if (pattern[p] === '*') {
            star = p++;
            resume = t;
        } else if (star >= 0) {
            p = star + 1;
            t = ++resume;
        } else {
            return false;
        }
    }
    while (pattern[p] === '*') p++;
    return p === pattern.length;
}

// A '**' standing alone as a segment matches any number of segments, including none; every other
// segment matches exactly one. Same single-backtrack shape, one level up.
function matchSegments(patterns, segments) {
    let p = 0;
    let s = 0;
    let star = -1;
    let resume = 0;
    while (s < segments.length) {
        if (patterns[p] === '**') {
            star = p++;
            resume = s;
        } else if (p < patterns.length && matchSegment(patterns[p], segments[s])) {
            p++;
            s++;
        } else if (star >= 0) {
            p = star + 1;
            s = ++resume;
        } else {
            return false;
        }
    }
    while (patterns[p] === '**') p++;
    return p === patterns.length;
}

// The exclusion patterns are matched here rather than by a file watcher: the decision is taken
// once per document, on a path VS Code has already made relative.
//
// Matched segment by segment, never through a regular expression. Compiling one with chained
// String.replace passes let each pass rewrite the metacharacters the previous had emitted —
// '(?:.*/)?' and '.*' both contain a '*' and a '?' — so not one shipped default matched anything
// at all; and the expression it produced backtracked without bound, which let a pattern taken
// from a workspace's own settings file freeze the extension host, shared by every extension in
// it, for minutes on a single keystroke.
function matches(pattern, relativePath) {
    return matchSegments(String(pattern).split('/'), String(relativePath).replace(/\\/g, '/').split('/'));
}

// What an entry point could not do. An exception that is not the engine's refusal is a fault of
// this agent's own code, and is counted as such (see Engine.countRuntime).
function warn(err) {
    if (current) current.engine.countRuntime(err);
    console.warn('Certimens :', (err && err.message) || err);
}

function report(err) {
    void notify.failure(err);
}

// --- « SIGNALER UN PROBLÈME » ---
// What the report block says of the editor (docs/moteur.md, « Le bloc »): the engine client
// knows nothing of VS Code, so the host names it. The application's name is added when it is
// not VS Code — VSCodium, Cursor and the others run this same extension, and do not always
// behave alike. A remote window says its kind (`wsl`, `ssh-remote`, `dev-container`), never the
// machine it is connected to.
// What runs the agent, as the telemetry report's context names it (docs/moteur.md, « Ce que
// l'agent dit de lui-même »): the editor's own name — which tells VS Code from VSCodium, Cursor or
// Windsurf —, its version, and the system family. The platform is that of the extension host, so
// the remote machine's in a remote window. Engine reduces each value to the receiver's charset.
const OS_FAMILY = { win32: 'windows', darwin: 'macos', linux: 'linux' };
function runtimeOf() {
    return {
        host: String(vscode.env.appName || ''),
        hostVersion: String(vscode.version || ''),
        os: Object.hasOwn(OS_FAMILY, process.platform) ? OS_FAMILY[process.platform] : '',
    };
}

function aboutEditor() {
    const appName = String(vscode.env.appName || '');
    const remote = vscode.env.remoteName;
    return {
        host: `VS Code ${vscode.version}${appName && !appName.startsWith('Visual Studio Code') ? ` ${appName}` : ''}`,
        os: `${process.platform} ${process.arch}${remote ? ` remote ${remote}` : ''}`,
    };
}

// Opens the engine's help form, prefilled. The address goes to the editor **as the string it
// is**: a `vscode.Uri` is written back with `?`, `=` and `&` encoded in the fragment, which the
// form would no longer read, while a string is opened as given. The link is returned too, which
// is what the host suite reads.
async function reportProblem(agent) {
    const url = agent.engine.reportUrl({ ...aboutEditor(), paused: agent.paused() });
    await vscode.env.openExternal(/** @type {vscode.Uri} */ (/** @type {unknown} */ (url)));
    return url;
}

// --- 5. COMMANDS ---
// Pairing from the palette, for a student who would rather not open the panel. No password is
// asked for: the engine hands out a short code, the student confirms it in their Certimens
// space, and this extension is given an API token.
//
// The notification carries the code **and** the button that opens the page, because a modal
// input box asking the student to copy a code out of a notification would be a worse way to
// read eight characters than a notification that holds them. The waiting is the panel's, opened
// or not: there is one pairing at a time, and one loop that asks for it (CertimensPanel.pair).
async function login(agent, panel) {
    // The engine address is not asked here: it is the panel's advanced setting, and every
    // student but those whose institution hosts its own engine uses the default one.
    const pairing = await panel.pair(trimUrl(agent.engine.config().engineUrl || DEFAULT_ENGINE_URL));
    if (!pairing) return;
    void notify.info(t('notify.pairCode', { code: pairing.userCode }), t('pair.open')).then((choice) => {
        // As a string, like the report link: written back from a `vscode.Uri`, the `=` of its
        // `?user_code=` would be encoded and the page would not find the code.
        if (choice) void vscode.env.openExternal(/** @type {vscode.Uri} */ (/** @type {unknown} */ (pairing.verificationUriComplete)));
    });
}

// Signing out, from the palette or the panel's button.
async function logout(agent, panel) {
    // Nobody is signed in: there is no token to revoke and nothing of an account to clear. Said
    // as it is — the sentence of a sign-out the engine did not confirm would tell of a token
    // that may still be valid, and ending an account that is not there would empty, in every
    // other window, a state that is nobody's. A pairing still waiting is ended all the same.
    if (!agent.signedIn() && !(await agent.engine.configured())) {
        panel.stopPairing();
        notify.info(t('logout.none'));
        return;
    }
    // Windows still waiting would be lost with the account's state: asked first, with
    // their number as it is at the click. Nothing below changes for an empty queue.
    const waiting = agent.engine.pending();
    if (waiting > 0 && !(await notify.confirm(logoutPendingText(waiting), t('account.logout')))) return;
    // A pairing still waiting for its confirmation would sign in again by itself.
    panel.stopPairing();
    // The windows still open belong to the session that is ending, so they are sealed
    // and sent while the token that measured them is still valid. What signing out then
    // clears, it clears for good: a window left in the queue would be sent under the
    // next account's bearer, towards this account's documents.
    agent.endSessions('logout');
    // The last chance these windows have: tried now, whatever wait the engine had asked for.
    await agent.engine.drain({ force: true }).catch(warn);
    const revoked = await agent.engine.logout();
    // Whatever was typed while the engine was answering was measured under a session
    // that no longer exists: its sensors go, and their windows are not queued.
    agent.endSessions('logout');
    notify.info(t(revoked ? 'logout.done' : 'logout.doneLocal'));
}

// Sends the active file to the engine and attaches it to an assignment. This is the only command
// that sends the student's own text: the measurement never does.
//
// It belongs to the account that asked for it. Each step awaits the engine, and one waits for the
// student to choose: an account that changed meanwhile, here or in another window, ends it
// (`assertAccount`) — a file handed in by one is not to land in the other's space.
async function submit(agent) {
    const epoch = agent.engine.epoch();
    // A notebook is measured, and is not handed in from here: what would leave is its cells'
    // text or its file, outputs included, and neither has been decided. Said as it is.
    const front = agent.lookFront();
    if (front && front.reason === 'closed') throw new HttpError(409, t('error.documentClosed'), 'document_closed');
    if (front && front.notebook && front.identity) throw new HttpError(0, t('error.notebookSubmit'));
    const editor = vscode.window.activeTextEditor;
    if (!editor) throw new HttpError(0, t('error.noEditor'));
    const identity = agent.identify(editor.document);
    if (!identity) throw new HttpError(0, t('error.notMeasured'));

    const sensor = agent.sensors.get(editor.document.uri.toString());
    if (sensor) sensor.flush('submit');
    await agent.engine.createFileFor(identity.documentId, identity.documentName);
    await agent.engine.drain();
    agent.engine.assertAccount(epoch);

    // A copy handed in to an assignment whose deadline has gone by is finished work: the engine
    // refuses its content as well as its assignment. Asked before the upload rather than after,
    // so the student reads the refusal instead of waiting for a send that was never going to
    // land — and so the file is not read for nothing.
    let { engineId, file } = await agent.engine.fileInfo(identity.documentId);
    agent.engine.assertAccount(epoch);
    if (!engineId) {
        // Deleted on the engine since: the student asked to hand this file in, so it gets a
        // document again rather than a sentence telling them to create one they cannot.
        ({ engineId } = await agent.engine.createFileFor(identity.documentId, identity.documentName));
        file = null;
    }
    if (file && file.closed_at) throw new HttpError(409, t('error.documentClosed'), 'document_closed');
    if (file && deadlinePassed(file.assignment_deadline)) throw new HttpError(403, t('error.deadlinePassed'));
    agent.engine.assertAccount(epoch);
    await agent.engine.uploadDocument(identity.documentId, editor.document.getText());

    const assignments = await agent.engine.listAssignments();
    if (assignments.length === 0) {
        notify.info(t('submit.sent', { name: identity.documentName }));
        return;
    }
    // A quick pick has no disabled item, where the other agents grey the line out. An assignment
    // that can no longer be handed in — past its deadline, or closed to this student — is
    // therefore listed, says so in its label beside a lock, and is turned down on the way out,
    // rather than hidden, which would read as a missing assignment. Listed by deadline, those
    // without one last, as the other agents do. A timed exam stays a choice:
    // its label says where it is meant to be sat.
    // Each line carries the assignment alongside what the editor displays, which is what the
    // checks below read. Named, because a quick pick takes plain strings just as happily and
    // would then answer with one.
    /** @type {(vscode.QuickPickItem & { assignment: any })[]} */
    const items = byDeadline(assignments).map((a) => ({
        label: assignmentLabel(a),
        description: a.class_name || '',
        iconPath: assignmentOpen(a) ? undefined : new vscode.ThemeIcon('lock'),
        assignment: a,
    }));
    const picked = await vscode.window.showQuickPick(items,
        { title: t('submit.assignmentTitle'), ignoreFocusOut: true });
    if (!picked) {
        notify.info(t('submit.sentNoAssignment', { name: identity.documentName }));
        return;
    }
    const chosen = picked.assignment;
    // The deadline first, as the label says it: it is the door a teacher can reopen.
    if (deadlinePassed(chosen.deadline)) throw new HttpError(403, t('error.deadlinePassed'));
    if (!assignmentOpen(chosen)) throw new HttpError(403, t('error.notEnrolled'));
    agent.engine.assertAccount(epoch);
    await agent.engine.submitDocument(engineId, chosen.id);
    notify.info(t('notify.submitted', { name: identity.documentName, assignment: chosen.title }));
}

// --- THE STATEMENT OF THE ASSIGNMENT A FILE ANSWERS ---
//
// What the student is asked to write, readable beside the file it is written in: a read-only
// document of a scheme of ours, opened to the side **without taking the focus** — the caret
// stays in the file, and nothing of what is measured sees it happen. It is text (statement.js):
// the description a teacher wrote is never rendered. A document of this scheme is not a file of
// the project, so nothing typed or selected in it is ever measured (`MEASURED_SCHEMES`).
const STATEMENT_SCHEME = 'certimens-statement';
// How many statements are kept for the documents that show them.
const STATEMENT_PAGES_MAX = 8;

class StatementView {
    constructor() {
        /** @type {Map<string, string>} */
        this.pages = new Map();
        this.changes = new vscode.EventEmitter();
        this.onDidChange = this.changes.event;
    }

    // `vscode.TextDocumentContentProvider`: the editor asks for the text of one of our addresses.
    provideTextDocumentContent(uri) {
        return this.pages.get(uri.toString()) || '';
    }

    /**
     * Shows a statement, or refreshes the document that already shows it. The address carries
     * the assignment in its query, which is how asking again from the statement itself knows
     * which one to read; its path is only the tab's title.
     */
    async show(assignmentId, title, page) {
        const label = `${t('statement.title')} — ${title}`.replace(/[\p{Cc}\\/?#]/gu, ' ').trim();
        const uri = vscode.Uri.from({ scheme: STATEMENT_SCHEME, path: `/${label}`, query: assignmentId });
        const key = uri.toString();
        this.pages.delete(key);
        this.pages.set(key, page);
        for (const old of [...this.pages.keys()].slice(0, -STATEMENT_PAGES_MAX)) this.pages.delete(old);
        this.changes.fire(uri);
        const document = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true, preview: true });
    }

    dispose() {
        this.changes.dispose();
    }
}

// The assignment the file in front answers, as the engine says it now — read again at each
// asking, since a copy is attached or moved from the Certimens space as well as from here. Asked
// from a statement already shown, it is that statement's own assignment. '' when there is none.
async function assignmentInFront(agent) {
    const front = agent.lookFront();
    if (front && front.uri && front.uri.scheme === STATEMENT_SCHEME) {
        return STATEMENT_ID.test(front.uri.query || '') ? front.uri.query : '';
    }
    // A closed document is not measured any more, and still answers its assignment.
    const identity = front ? (front.reason === 'closed' ? front.file : front.identity) : null;
    if (!identity) return '';
    const { file } = await agent.engine.fileInfo(identity.documentId);
    return file && typeof file.assignment_id === 'string' && STATEMENT_ID.test(file.assignment_id) ? file.assignment_id : '';
}

/**
 * `certimens.statement`: shows the statement of the assignment the file in front answers, then
 * offers its handouts when it has some. A file that answers none, an assignment that cannot be
 * read (not started, gone) and an engine that does not open it to an agent are each said in a
 * sentence — they are answers, not faults of the extension.
 * @param {Agent} agent
 * @param {{ show: (assignmentId: string, title: string, page: string) => Promise<void> }} view
 */
async function showStatement(agent, view) {
    const epoch = agent.engine.epoch();
    const assignmentId = await assignmentInFront(agent);
    agent.engine.assertAccount(epoch);
    if (!assignmentId) {
        notify.warn(t('statement.none'));
        return;
    }
    let statement;
    try {
        statement = await agent.engine.readStatement(assignmentId);
    } catch (err) {
        if (!(err instanceof HttpError) || (err.status !== 404 && err.status !== 403)) throw err;
        notify.warn(t(err.status === 404 ? 'statement.unavailable' : 'statement.refused'));
        return;
    }
    agent.engine.assertAccount(epoch);
    await view.show(assignmentId, statement.title, statementPage(statement));
    if (statement.attachments.length === 0) return;
    // Not awaited by the command: the notification stays for as long as the student leaves it.
    void notify.info(t('notify.statementAttachments', { count: statement.attachments.length }), t('statement.openAttachment'))
        .then((choice) => (choice ? run(() => pickHandout(agent, assignmentId, statement))() : undefined));
}

// The handouts of a statement, to pick one from.
async function pickHandout(agent, assignmentId, statement) {
    /** @type {(vscode.QuickPickItem & { attachment: any })[]} */
    const items = statement.attachments.map((attachment) => ({ label: attachmentLabel(attachment), attachment }));
    const picked = await vscode.window.showQuickPick(items, { title: t('statement.pickAttachment', { title: statement.title }) });
    if (picked) await openHandout(agent, assignmentId, picked.attachment);
}

/**
 * Downloads a handout under the token and hands it to the system's viewer. Only a type a
 * teacher may attach is opened (`handoutFileName`): "open with the default application" is how
 * a system runs a program, and the name comes from the engine. It is written under a name of
 * ours, in a folder of the temporary directory made for it and readable by this user alone.
 */
async function openHandout(agent, assignmentId, attachment, folder = os.tmpdir()) {
    const name = handoutFileName(attachment.name);
    if (!name) {
        notify.warn(t('statement.attachmentType', { name: attachment.name }));
        return null;
    }
    const epoch = agent.engine.epoch();
    let bytes;
    try {
        bytes = await agent.engine.readAttachment(assignmentId, attachment.id);
    } catch (err) {
        // The teacher has not started the exam: its handouts are not open yet.
        if (err instanceof HttpError && err.code === 'exam_not_started') {
            notify.warn(t('statement.waiting'));
            return null;
        }
        throw err;
    }
    agent.engine.assertAccount(epoch);
    const file = path.join(await fs.promises.mkdtemp(path.join(folder, 'certimens-')), name);
    await fs.promises.writeFile(file, bytes, { mode: 0o600, flag: 'wx' });
    await vscode.env.openExternal(vscode.Uri.file(file));
    return file;
}

// A command: what it throws is told to the student, and counted when it is a fault of ours
// rather than the engine's answer.
function run(fn) {
    return (...args) => Promise.resolve()
        .then(() => fn(...args))
        .catch((err) => {
            if (current) current.engine.countRuntime(err);
            report(err);
        });
}

// The running agent, so deactivate() can close the windows still open.
let current = null;

function activate(context) {
    // The account's language if the student is already logged in, the editor's until then.
    setLanguage(context.globalState.get('config', {}).language, vscode.env.language);
    const agent = new Agent(context);
    const panel = new CertimensPanel(context, agent);
    const statements = new StatementView();
    current = agent;
    // Turned off while the editor was closed: nothing counted before is sent either.
    if (!vscode.env.isTelemetryEnabled) agent.engine.forgetTelemetry().catch(warn);
    agent.engine.noteStart();

    // Each listener is guarded, so an exception of ours is counted as `error.runtime`. There is
    // deliberately no process-wide `uncaughtException` or `unhandledRejection` handler: the
    // extension host is shared with every other extension installed, and what they throw is not
    // this agent's to count — nor to swallow. Commands go through `run`, timers through
    // `Engine.guard` or `Engine.tick`.
    const guard = (fn) => agent.engine.guard(fn);
    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument(guard((e) => agent.onChange(e))),
        vscode.window.onDidChangeTextEditorSelection(guard((e) => agent.onSelection(e))),
        vscode.window.onDidChangeWindowState(guard((e) => agent.onWindowState(e))),
        vscode.workspace.onDidSaveTextDocument(guard((d) => agent.onSave(d))),
        vscode.workspace.onDidCloseTextDocument(guard((d) => agent.onClose(d))),
        vscode.workspace.onDidRenameFiles(guard((e) => agent.onRename(e))),
        vscode.workspace.onDidChangeConfiguration(guard((e) => {
            if (e.affectsConfiguration('certimens.exclude')) agent.resetExclusions();
        })),
        // A workspace just trusted is one whose `certimens.exclude` starts being read, and a
        // folder added or removed changes which files are in a project at all.
        vscode.workspace.onDidGrantWorkspaceTrust(guard(() => agent.resetExclusions())),
        vscode.workspace.onDidChangeWorkspaceFolders(guard(() => agent.resetExclusions())),
        // Whether the file in front is measured is worked out when it comes in front, never
        // while typing in it.
        vscode.window.onDidChangeActiveTextEditor(guard(() => agent.onFront())),
        vscode.window.onDidChangeActiveNotebookEditor(guard(() => agent.onFront())),
        vscode.workspace.onDidOpenNotebookDocument(guard((n) => agent.onNotebookOpen(n))),
        vscode.workspace.onDidCloseNotebookDocument(guard((n) => agent.onNotebookClose(n))),
        vscode.workspace.onDidSaveNotebookDocument(guard((n) => agent.onNotebookSave(n))),
        vscode.workspace.onDidChangeNotebookDocument(guard((e) => agent.onNotebookChange(e))),
        // Telemetry turned off in the editor: what was counted and not sent goes with it.
        vscode.env.onDidChangeTelemetryEnabled(guard((enabled) => {
            if (!enabled) agent.engine.forgetTelemetry().catch(warn);
        })),
        ...watchPastes(agent),
        // A pairing still waiting when the extension is let go of: its timer stops, and a token
        // it was already handed is given back.
        panel,
        vscode.window.registerWebviewViewProvider(CertimensPanel.viewType, panel),
        vscode.commands.registerCommand('certimens.login', run(() => login(agent, panel))),
        vscode.commands.registerCommand('certimens.logout', run(() => logout(agent, panel))),
        vscode.commands.registerCommand('certimens.submit', run(() => submit(agent))),
        statements,
        vscode.workspace.registerTextDocumentContentProvider(STATEMENT_SCHEME, statements),
        vscode.commands.registerCommand('certimens.statement', run(() => showStatement(agent, statements))),
        vscode.commands.registerCommand('certimens.togglePause', run(async () => {
            const paused = !agent.paused();
            await agent.setPaused(paused);
            notify.info(t(paused ? 'notify.paused' : 'notify.resumed'));
        })),
        vscode.commands.registerCommand('certimens.focusPanel', run(() => vscode.commands.executeCommand(`${CertimensPanel.viewType}.focus`))),
        vscode.commands.registerCommand('certimens.flush', run(async () => {
            agent.flushAll('manual');
            await agent.engine.drain({ force: true });
        })),
        // "Send now": the ordinary drain — same lock, same order, same refusals — asked for by
        // a person, which is the one reason it does not wait out what the engine asked to wait.
        vscode.commands.registerCommand('certimens.sendNow', run(() => agent.engine.drain({ force: true }))),
        vscode.commands.registerCommand('certimens.toggleExclude', run(async () => {
            const { done, name, pattern } = await agent.toggleExclude();
            if (done === 'excluded') notify.info(t('notify.excluded', { name }));
            else if (done === 'included') notify.info(t('notify.included', { name }));
            else if (done === 'pattern') notify.warn(t('notify.excludedByPattern', { name, pattern }));
            else if (done === 'untrusted') notify.warn(t('notify.excludeUntrusted'));
            else notify.warn(t('notify.excludeNoFile'));
        })),
        vscode.commands.registerCommand('certimens.reportProblem', run(() => reportProblem(agent))),
    );

    agent.engine.start().catch(warn);
    // An installation paired before the token's expiry was kept reads it once, now.
    agent.engine.readTokenExpiry().catch(warn);
    agent.onFront();
    // What the host suite talks to, and nobody else: whatever is returned here is handed to any
    // other extension that asks for this one's exports, and the agent reads the token.
    return context.extensionMode === vscode.ExtensionMode.Test ? { agent } : undefined;
}

// VS Code awaits what deactivate returns, but only briefly: the open windows are closed and
// queued, and whatever the network did not carry away goes out at the next start.
//
// **Written first, sent after.** A window is appended to the queue under the lock a send holds
// across its call: stopping the client cuts that call short (`Engine.stop`), the windows just
// sealed reach the disk (`settled`), and only then is the engine tried — a try the editor may
// well end, which costs a resend and never a window.
function deactivate() {
    if (!current) return undefined;
    const agent = current;
    current = null;
    agent.flushAll('deactivate');
    agent.engine.stop();
    return agent.engine.settled()
        .then(() => agent.engine.drain())
        .catch(warn);
}

module.exports = { activate, deactivate, matches, projectId, documentNameOf, watchPastes, placeIn, notebookText, logout, submit, showStatement, pickHandout, openHandout, Agent };
