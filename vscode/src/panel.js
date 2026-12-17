// Certimens — VS Code extension, side panel (the counterpart of browser/popup.html and
// word/taskpane.js).
//
// A webview rather than a tree view: it is the same screen as the browser popup and the Word
// task pane — log in, see what the file being written is tied to, send it — and it reuses the
// product's stylesheet, so a student who has seen one of the agents has seen them all.
//
// The webview holds no state and decides nothing: it renders what the extension sends it and
// posts back what the student clicked. Everything else stays on this side, where the API token
// is and where the webview cannot reach it.

const crypto = require('node:crypto');
const vscode = require('vscode');

const { t, plural, plain, currentLanguage } = require('./i18n.js');
const { DEFAULT_ENGINE_URL, RELEASE_NOTES_URL, errorMessage, pollDelay, formatInstant, formatDateTime } = require('./engine.js');

// Every notification of this extension leaves through here, so that none of them can carry a
// link the extension did not write (see `plain`).
const notify = {
    info: (message, ...actions) => vscode.window.showInformationMessage(plain(message), ...actions),
    warn: (message) => vscode.window.showWarningMessage(plain(message)),
    error: (message, ...actions) => vscode.window.showErrorMessage(plain(message), ...actions),
    // A question that stops the student: a modal warning whose one button names the action, and
    // which the editor's own Cancel — or Escape — turns down. Resolves to whether it was taken.
    confirm: (message, action) => vscode.window.showWarningMessage(plain(message), { modal: true }, action)
        .then((choice) => choice === action),
    // A failure told to the student, with the button that opens the engine's help form,
    // prefilled (`certimens.reportProblem`). What the form is given is the command's to build:
    // never the sentence shown here, which may quote the engine or name a file.
    failure: (err) => notify.error(t('error.prefix', { message: errorMessage(err) }), t('notify.report'))
        .then((choice) => {
            if (choice) return vscode.commands.executeCommand('certimens.reportProblem');
            return undefined;
        }),
};

// The webview may load only what the extension ships, from the extension's own folder: no CDN,
// no remote font, no inline script or style sheet but the ones this nonce allows. A `style`
// attribute is allowed by nothing here, and the page has none: the policy would drop it without
// a word, which is how the panel went without its own spacing.
function contentSecurityPolicy(webview, nonce) {
    return [
        "default-src 'none'",
        `img-src ${webview.cspSource}`,
        `style-src ${webview.cspSource} 'nonce-${nonce}'`,
        `font-src ${webview.cspSource}`,
        `script-src 'nonce-${nonce}'`,
    ].join('; ');
}

// The dictionary's strings go into the page as HTML: they are ours, but a template that only
// works as long as no translation holds a quote is a trap for whoever writes the next one.
function esc(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// A CSP nonce is only worth anything if it cannot be guessed: Math.random is a sequence, not a
// secret.
function nonce() {
    return crypto.randomBytes(24).toString('base64url');
}

// The token is about to expire: the sentence that says so, for a number of days that
// `Engine.tokenExpiryDays` found within the warning — '' when it found none.
function expiryText(days) {
    if (days === null || days === undefined) return '';
    return days <= 1 ? t('account.tokenExpiresSoon') : t('account.tokenExpires', { days });
}

// How many windows wait and since when. The shared sentence is a plural; one window has its own.
function waitingText(queued, since, now) {
    if (since === null || since === undefined) return plural('panel.queued', queued);
    return t('sync.waitingSince', { count: queued, since: formatInstant(since, now) });
}

// What signing out would lose, asked before it does.
function logoutPendingText(queued) {
    return t('account.logoutPending', { count: queued });
}

/**
 * What a status reads as for a student. The engine's own vocabulary ('synced', 'offline') says
 * nothing to them, and the queue length is what they actually want to know.
 *
 * @param {{ state: string, message?: string, retryAt?: number }} status
 * @param {number} queued how many windows wait
 * @param {boolean} paused
 * @param {object} [more] what the queue and the account add
 * @param {number | null} [more.since] when the oldest waiting window began (wall clock)
 * @param {number | null} [more.retryAt] until when the engine asked not to be called again
 * @param {boolean} [more.exempt] the account is exempt from measurement
 * @param {number} [more.now] the wall clock, for the tests
 */
function statusText(status, queued, paused, { since = null, retryAt = null, exempt = false, now = Date.now() } = {}) {
    // An exempt account is never "synchronised": nothing of it is sent, and that is the one
    // thing this line must say for as long as it is true — suspended or not.
    if (exempt) return { text: t('account.exempt'), kind: 'info' };
    // The engine asked to be left alone for a while: said after whatever else the line says.
    const retry = retryAt === null ? '' : t('sync.retryAt', { time: formatInstant(retryAt, now) });
    // The suspension comes first: it is the one state that changes what the other lines mean.
    // The queue keeps draining while paused — what was measured before belongs to the engine
    // already, and holding it back would only turn a pause into a late, suspicious batch.
    if (paused) {
        // The panel's banner already says it is suspended: this line only adds something when
        // measurements from before the pause are still waiting. Otherwise it keeps quiet rather
        // than repeating the banner right above it.
        return queued > 0
            ? { text: plural('panel.pausedQueued', queued), kind: 'error' }
            : { text: '', kind: '' };
    }
    if (status.state === 'unconfigured') return { text: t('panel.notConnected'), kind: 'info' };
    if (status.state === 'auth_error') return { text: t('panel.authRefused'), kind: 'error' };
    if (queued > 0) return { text: [waitingText(queued, since, now), retry].filter(Boolean).join(' '), kind: 'info' };
    if (retry) return { text: retry, kind: 'info' };
    if (status.state === 'offline') {
        return { text: t('error.engineUnreachable', { message: status.message || t('error.networkError') }), kind: 'error' };
    }
    return { text: t('panel.synced'), kind: 'ok' };
}

class CertimensPanel {
    constructor(context, agent) {
        this.context = context;
        this.agent = agent;
        this.view = null;
        // The pairing in flight and its timer. They live on the panel rather than in the
        // webview, which VS Code tears down the moment another view comes in front of it — and
        // that is exactly when the student is away confirming the code.
        this.pairing = null;
        this.pairTimer = null;
        // The version to announce in the page, settled when the view is resolved.
        this.updated = '';
        // The language the page was built in (see `html` and `refresh`).
        this.language = '';
        context.subscriptions.push({ dispose: agent.engine.onChange(() => this.refresh()) });
        context.subscriptions.push({ dispose: agent.onStateChange(() => this.refresh()) });
    }

    resolveWebviewView(view) {
        this.view = view;
        view.webview.options = {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'src', 'media')],
        };
        // Read before the page is built, and consumed by being read: the panel is torn down
        // and resolved again whenever another view comes in front of it, and the student is
        // owed this line once, not at every return.
        this.updated = this.noteVersion();
        view.webview.html = this.html(view.webview);
        view.webview.onDidReceiveMessage(this.agent.engine.guard((message) => this.handle(message)));
        view.onDidDispose(() => { this.view = null; });
        this.refresh();
    }

    // What the student was last shown, against what is running — '' when there is nothing to
    // say. The Marketplace installs an update in the background without a word: the student
    // finds a button moved and has nowhere to look.
    //
    // **An installation that has never written the key is a fresh install, not an update**: the
    // version is recorded in silence, and the first notice is the one after the *next* update.
    // That is also what everyone already running the extension gets the day this ships.
    noteVersion() {
        const version = (this.context.extension && this.context.extension.packageJSON.version) || '';
        const seen = this.context.globalState.get('seenVersion', '');
        if (!version || seen === version) return '';
        this.context.globalState.update('seenVersion', version);
        return seen ? version : '';
    }

    media(name) {
        return this.view.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'src', 'media', name));
    }

    // The page carries its sentences, and its `lang`, from the moment it is built: `refresh`
    // builds it again when the language changes, so that the two never disagree — a French
    // `lang` over English sentences is English read out with a French voice.
    html(webview) {
        const n = nonce();
        this.language = currentLanguage();
        return `<!DOCTYPE html>
<html lang="${this.language}">
<head>
    <meta charset="utf-8">
    <title>Certimens</title>
    <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(webview, n)}">
    <link rel="stylesheet" href="${this.media('ui.css')}">
    <style nonce="${n}">
        body { padding: 16px; gap: 12px; }
        main { gap: 12px; }
        #account { gap: 12px; }
        #who { color: var(--text); }
        .tight { gap: 8px; }
        h1 { font-size: 1.35rem; }
        h2 { font-size: 1rem; font-weight: 700; letter-spacing: 0; word-break: break-all; }
        .card { padding: 16px; }
        .measured { max-height: 180px; overflow-y: auto; }
        .measured div { padding: 2px 0; word-break: break-all; }
        /* A high-contrast theme of the editor: the panel keeps its own palette (dark, or light
           under the light one), whose texts already pass, and takes the editor's contrast
           border for every edge its own hairlines and shadows leave too faint to see. */
        body.vscode-high-contrast .card,
        body.vscode-high-contrast .alert,
        body.vscode-high-contrast .btn,
        body.vscode-high-contrast .icon-btn { border: 1px solid var(--vscode-contrastBorder, currentcolor); }
        body.vscode-high-contrast .alert:empty { border: 0; }
        body.vscode-high-contrast .field input { border-color: var(--vscode-contrastBorder, currentcolor); }
    </style>
</head>
<body class="stack">
    <header class="brand">
        <img class="mark" src="${this.media('icon128.png')}" alt="">
        <h1>Certi<span class="mens">mens</span></h1>
        <div id="actions" class="icon-actions" hidden>
            <button type="button" id="pause" class="icon-btn" aria-pressed="false">
                <svg id="iconPause" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9.5 5v14M14.5 5v14"/></svg>
                <svg id="iconPlay" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true" hidden><path d="M8 5.5l11 6.5-11 6.5z"/></svg>
            </button>
            <button type="button" id="logout" class="icon-btn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h9"/><path d="M17.5 8.5 21 12l-3.5 3.5"/><path d="M21 12H10"/></svg>
            </button>
        </div>
    </header>

    <main class="stack">
    ${this.updated ? `<p class="alert info small">${esc(t('update.installed', { version: this.updated }))} <a href="${RELEASE_NOTES_URL}" target="_blank" rel="noopener">${esc(t('update.notes'))}</a></p>` : ''}

    <form id="login" class="card stack" hidden>
        <p class="muted small">${esc(t('pair.intro'))}</p>
        <div id="pairing" class="stack" hidden>
            <!-- Hidden until a code is asked for, so not a live region (one that appears with
                 its text is not read out): the link takes the focus when the code arrives, and
                 names it as its description. -->
            <p class="code" id="userCode"></p>
            <a id="pairOpen" class="btn block" target="_blank" rel="noopener" aria-describedby="userCode">${esc(t('pair.open'))}</a>
            <p class="muted small">${esc(t('pair.waiting'))}</p>
            <button type="button" id="pairCancel" class="link small">${esc(t('pair.cancel'))}</button>
        </div>
        <details id="advanced" class="advanced">
            <summary>${esc(t('login.advanced'))}</summary>
            <div class="field">
                <label for="engineUrl">${esc(t('login.engineUrl'))}</label>
                <input id="engineUrl" type="url" placeholder="https://monespace.certimens.fr" aria-describedby="engineUrlHelp">
                <p id="engineUrlHelp" class="muted small">${esc(t('login.engineUrlHelp'))}</p>
            </div>
        </details>
        <button type="submit" id="pairStart" class="btn block">${esc(t('pair.submit'))}</button>
    </form>

    <!-- tabindex="-1": where the focus lands when the form it was in gives way to this block
         (signed in), without handing a keyboard user a button they did not choose. -->
    <div id="account" class="stack" tabindex="-1" hidden>
        <div class="small">
            <span class="muted">${esc(t('account.connected'))} <strong id="who"></strong></span>
            <div id="whoEmail" class="muted" hidden></div>
        </div>
        <div id="pausedAlert" class="alert error small" hidden>${esc(t('panel.pausedAlert'))}</div>
        <!-- A live region: there from the start, empty until it has something to say (an
             empty alert only shrinks, ui.css) and written only when its text changes. -->
        <div id="expiry" class="alert error small" role="status"></div>

        <div id="doc" class="card stack" hidden>
            <div class="muted small">${esc(t('panel.openFile'))}</div>
            <h2 id="docName"></h2>
            <div id="linked" class="alert ok small" hidden>${esc(t('panel.linked'))}</div>
            <div id="closed" class="alert info small" hidden>${esc(t('doc.closed'))}</div>
            <div id="unlinked" class="muted small" hidden>${esc(t('panel.unlinked'))}</div>
            <div id="lastReceived" class="muted small" hidden></div>
            <div id="archived" class="alert info small" hidden>${esc(t('doc.archived'))}</div>
            <!-- Only for a file the engine said answers an assignment: its statement, in a
                 read-only document beside the file. -->
            <button type="button" id="statement" class="btn outlined block" hidden>${esc(t('panel.statement'))}</button>
            <button type="button" id="submit" class="btn block">${esc(t('panel.submit'))}</button>
        </div>
        <div id="noDoc" class="card muted small" hidden>${esc(t('panel.noFile'))}</div>

        <div class="card stack tight">
            <div id="measuring" class="muted small">${esc(t('panel.measured'))}</div>
            <div id="measured" class="measured small"></div>
        </div>
    </div>

    <!-- The sending state, as a live region: polite, assertive when it is a failure — set
         before the text, and the text written only when it changes (the host posts the whole
         state at every refresh, and a sentence rewritten is a sentence read again). -->
    <div id="message" class="alert small" aria-live="polite" aria-atomic="true"></div>
    <button type="button" id="sendNow" class="btn block" hidden>${esc(t('sync.sendNow'))}</button>

    <button type="button" id="report" class="link small">${esc(t('panel.report'))}</button>
    </main>

    <script nonce="${n}">
        // The panel follows the **editor's** theme, not the system's: VS Code puts
        // vscode-light, vscode-dark or vscode-high-contrast on <body>, and swaps them live when
        // the student changes theme. ui.css reads data-theme; all we do is copy it across.
        // The light high-contrast theme carries vscode-high-contrast-light **and**
        // vscode-high-contrast (kept by the editor for compatibility): read as dark, it put a
        // dark panel in a white editor.
        const theme = () => {
            const has = (name) => document.body.classList.contains(name);
            const dark = has('vscode-dark')
                || (has('vscode-high-contrast') && !has('vscode-high-contrast-light'));
            document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        };
        theme();
        new MutationObserver(theme).observe(document.body, { attributeFilter: ['class'] });

        const DEFAULT_ENGINE_URL = ${JSON.stringify(DEFAULT_ENGINE_URL)};
        const vscode = acquireVsCodeApi();
        const $ = (id) => document.getElementById(id);
        const show = (id, on) => { $(id).hidden = !on; };
        // A text is written only when it changes: several of these lines are live regions.
        const setText = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
        const showIcon = (svg, on) => (on ? svg.removeAttribute('hidden') : svg.setAttribute('hidden', ''));

        // No password is asked for: the extension gets a code from the engine, the student
        // confirms it in their Certimens space, and the extension is handed an API token.
        $('login').addEventListener('submit', (e) => {
            e.preventDefault();
            vscode.postMessage({ type: 'pair', engineUrl: $('engineUrl').value.trim() || DEFAULT_ENGINE_URL });
        });
        $('pairCancel').addEventListener('click', () => vscode.postMessage({ type: 'pairCancel' }));
        // Drawn from what the host sends back: the panel holds no pairing of its own, because
        // the polling has to survive the panel being hidden.
        const showPairing = (pairing) => {
            show('pairing', !!pairing);
            show('pairStart', !pairing);
            show('advanced', !pairing);
            if (!pairing) return;
            setText('userCode', pairing.userCode);
            $('pairOpen').href = pairing.verificationUriComplete;
        };
        $('logout').addEventListener('click', () => vscode.postMessage({ type: 'logout' }));
        $('submit').addEventListener('click', () => vscode.postMessage({ type: 'submit' }));
        $('statement').addEventListener('click', () => vscode.postMessage({ type: 'statement' }));
        $('pause').addEventListener('click', () => vscode.postMessage({ type: 'togglePause' }));
        // Shown only while something waits. The host runs its ordinary drain: the page decides
        // nothing of what is sent.
        $('sendNow').addEventListener('click', () => vscode.postMessage({ type: 'sendNow' }));
        // Shown signed in or not: a pairing that fails is when a student most needs to write.
        // The page asks, and the host builds the link — the page never sees what it carries.
        $('report').addEventListener('click', () => vscode.postMessage({ type: 'reportProblem' }));

        window.addEventListener('message', (event) => {
            const state = event.data;
            // What holds the focus before anything is shown or hidden (see the end).
            const active = document.activeElement;
            show('login', !state.connected);
            show('account', state.connected);
            // The name the engine computes, with the e-mail underneath when it adds something.
            const name = state.displayName || state.email || '';
            $('who').textContent = name;
            $('whoEmail').textContent = state.email || '';
            $('whoEmail').hidden = !state.email || state.email === name;
            // The address is kept filled in; the section only opens by itself for an
            // institution running its own engine.
            $('engineUrl').value = state.engineUrl;
            $('advanced').open = (state.engineUrl || DEFAULT_ENGINE_URL) !== DEFAULT_ENGINE_URL;
            showPairing(state.pairing);

            show('doc', !!state.document);
            show('noDoc', state.connected && !state.document);
            if (state.document) {
                $('docName').textContent = state.document.name;
                show('linked', state.document.linked && !state.document.closed);
                // Closed by its author: final, and « measured » would be false.
                show('closed', state.document.closed);
                show('unlinked', !state.document.linked);
                // A notebook is measured, and is not handed in from here.
                show('submit', state.document.submittable);
                show('statement', state.document.statement);
                // What the engine said it had received, when the host has read it.
                $('lastReceived').textContent = state.document.lastReceived;
                show('lastReceived', !!state.document.lastReceived);
                show('archived', state.document.archived);
            }

            show('pausedAlert', state.paused);
            // The token is about to expire: a line that stays until the student pairs again.
            setText('expiry', state.expiry);
            show('sendNow', state.connected && state.canSend);
            show('measuring', !state.paused);
            show('actions', state.connected);

            // An icon names nothing on its own: each button carries its action as an accessible
            // name, and the sentence that says what pressing it does as a tooltip.
            const pause = $('pause');
            pause.setAttribute('aria-pressed', String(!!state.paused));
            pause.setAttribute('aria-label', state.paused ? state.labels.resume : state.labels.suspend);
            pause.title = state.paused ? state.labels.resumeTip : state.labels.suspendTip;
            // An SVG element does not implement the hidden property (it lives on HTMLElement):
            // the attribute has to be written by hand, or the icon never swaps. No backtick in
            // this block — all of it lives inside the template that builds the page.
            showIcon($('iconPause'), !state.paused);
            showIcon($('iconPlay'), !!state.paused);
            $('logout').setAttribute('aria-label', state.labels.logout);
            $('logout').title = state.labels.logoutTip;

            $('measured').textContent = '';
            for (const name of state.measured) {
                const row = document.createElement('div');
                row.textContent = name;
                $('measured').appendChild(row);
            }
            if (state.measured.length === 0) $('measured').textContent = state.labels.noneMeasured;
            show('measured', !state.paused);

            const message = $('message');
            message.setAttribute('aria-live', state.status.kind === 'error' ? 'assertive' : 'polite');
            setText('message', state.status.text);
            message.className = 'alert small ' + state.status.kind;

            // The control that held the focus has just been hidden — the button that asked for
            // a code, the code itself once confirmed or cancelled, the header after a sign-out.
            // The editor would drop the focus on the page: it goes to the next thing to do, or
            // to the account block once signed in. Never when the focus was elsewhere, nor when
            // the panel does not hold the keyboard: the student may be typing in a file.
            if (active && active.closest('[hidden]') && document.hasFocus()) {
                const next = ['pairOpen', 'pairStart', 'account'].map($).find((el) => !el.closest('[hidden]'));
                if (next) next.focus();
            }
        });
    </script>
</body>
</html>`;
    }

    // --- STATE ---
    refresh() {
        if (!this.view) return;
        // The account's language is learnt at pairing, after the page was built in the
        // editor's: built again, so its sentences and its `lang` follow.
        if (this.language && this.language !== currentLanguage()) this.view.webview.html = this.html(this.view.webview);
        const engine = this.agent.engine;
        const status = engine.status();
        const engineIds = engine.account('engineIds', {});
        const queued = engine.pending();
        const config = engine.config();
        // The file in front, as the host already worked it out when it came in front.
        const front = this.agent.front;
        // A closed document is not measured any more, and is still the file this panel speaks of.
        const closed = !!front && front.reason === 'closed';
        const identity = front ? (closed ? front.file : front.identity) : null;
        const received = identity ? engine.receivedBy(identity.documentId) : null;
        // An installation paired before the expiry was kept reads it once (Engine.readTokenExpiry).
        engine.readTokenExpiry().catch(() => {});

        engine.configured().then((connected) => {
            if (!this.view) return;
            this.view.webview.postMessage({
                connected,
                engineUrl: config.engineUrl,
                email: config.email,
                displayName: config.displayName,
                // The pairing in flight, **without its device code**: that is this extension's
                // own credential and has no business in a webview.
                pairing: this.pairing && !this.pairing.opening && {
                    userCode: this.pairing.userCode,
                    verificationUriComplete: this.pairing.verificationUriComplete,
                },
                paused: this.agent.paused(),
                labels: {
                    suspend: t('pause.suspend'),
                    resume: t('pause.resume'),
                    suspendTip: t('pause.suspendTip'),
                    resumeTip: t('pause.resumeTip'),
                    logout: t('account.logout'),
                    logoutTip: t('account.logoutTip'),
                    noneMeasured: t('panel.measuredNone'),
                },
                status: statusText(status, queued, this.agent.paused(), {
                    since: engine.oldestWaiting(), retryAt: engine.retryAt(), exempt: engine.exempt(),
                }),
                // A sentence, or '': the page is given neither the date nor the configuration.
                expiry: expiryText(engine.tokenExpiryDays()),
                canSend: queued > 0,
                document: identity && {
                    name: identity.documentName,
                    linked: !!engineIds[identity.documentId],
                    closed,
                    submittable: !front.notebook && !closed,
                    // The file answers an assignment, by the engine's last word on it.
                    statement: !!engine.assignmentOf(identity.documentId),
                    lastReceived: received && received.lastReceived !== null
                        ? t('doc.lastReceived', { date: formatDateTime(received.lastReceived) }) : '',
                    archived: !!received && received.archived,
                },
                // The files measured since this window opened, which is what the student can
                // check against what the engine shows.
                measured: [...this.agent.sensors.values()].map((sensor) => sensor.documentName).sort(),
            });
        }, () => {});
    }

    // Opens a pairing and keeps asking until it is confirmed. The timer lives on the panel
    // rather than in the webview, because a webview is torn down the moment the student puts
    // another view in front of it — and that is exactly when they are away confirming the code.
    //
    // There is one pairing at a time, whoever asked for it — this panel's form or the palette's
    // command, which has no loop of its own. Each `await` below may come back to a pairing that
    // was cancelled or replaced meanwhile: what it then holds is nobody's, and it stops there.
    // Without that check a form submitted twice polled one code on two timers, and a pairing
    // cancelled while a poll was in flight signed in anyway.
    async pair(engineUrl) {
        this.stopPairing();
        const mine = this.pairing = { opening: true };
        const pairing = await this.agent.engine.startPairing(engineUrl).catch((err) => {
            if (this.pairing === mine) this.stopPairing();
            throw err;
        });
        if (this.pairing !== mine) return null;
        this.pairing = pairing;
        this.refresh();
        this.pairTimer = setTimeout(() => this.advancePoll(), pollDelay(pairing));
        return pairing;
    }

    // Ends the pairing in flight, if any: confirmed, refused, cancelled, replaced by another, or
    // signed out of. A token it still holds was never adopted: it is given back to the engine,
    // unless an adoption is under way, which finds the pairing gone and does it itself.
    stopPairing() {
        if (this.pairTimer) clearTimeout(this.pairTimer);
        this.pairTimer = null;
        const dropped = this.pairing;
        this.pairing = null;
        if (dropped && !dropped.adopting) this.giveBack(dropped);
        this.refresh();
    }

    // The extension is let go of (disabled, uninstalled, the editor closing): the pairing in
    // flight ends with it — its timer would go on asking, and a token it already holds would
    // stay alive with nobody left to adopt or revoke it. The view is let go of first, so nothing
    // is posted to a page that is being torn down.
    dispose() {
        this.view = null;
        this.stopPairing();
    }

    // Revokes the token a pairing was handed and nobody adopted: it would stay alive for its 180
    // days. Best effort (Engine.revoke never throws), and nothing to tell the student.
    giveBack({ engineUrl, grant }) {
        if (grant) void this.agent.engine.revoke(engineUrl, grant.token, grant.tokenId, { fresh: true });
    }

    // Whether this pairing is still the one asked for: not cancelled, not replaced, and no
    // account signed out of since, in this window or another.
    wanted(pairing) {
        return this.pairing === pairing && pairing.epoch === this.agent.engine.epoch();
    }

    // The pairing timer's callback: a fault left over by `advancePairing` is counted rather than
    // left to the host as an unhandled rejection.
    advancePoll() {
        this.advancePairing().catch((err) => this.agent.engine.countRuntime(err));
    }

    async advancePairing() {
        const pairing = this.pairing;
        if (!pairing) return;
        // Signed out in another window since the code was asked for.
        if (!this.wanted(pairing)) {
            this.stopPairing();
            return;
        }
        // A code that ran out no longer matters once its token is held: only adoption is left.
        if (!pairing.grant && Date.now() >= pairing.expiresAt) {
            this.stopPairing();
            notify.warn(t('error.prefix', { message: t('pair.expired') }));
            return;
        }
        try {
            const grant = pairing.grant || await this.agent.engine.pollPairing(pairing);
            // Kept on the pairing: the engine hands a token out once, and the two calls that
            // adopt it can fail for a reason that has nothing to do with it. Dropped here, it
            // stayed alive at the engine with nobody left to revoke it.
            pairing.grant = grant;
            if (!this.wanted(pairing)) {
                if (this.pairing === pairing) this.stopPairing();
                else this.giveBack(pairing);
                return;
            }
            if (!grant) {
                // What a 429 asked to wait, when it said, rather than the interval.
                this.pairTimer = setTimeout(() => this.advancePoll(), pollDelay(pairing));
                return;
            }
            await this.adopt(pairing);
        } catch (err) {
            if (this.pairing !== pairing) return;
            this.agent.engine.countRuntime(err);
            this.stopPairing();
            void notify.failure(err);
        }
    }

    // Adopts the token a pairing holds. What throws from here ends the pairing.
    async adopt(pairing) {
        let adopted;
        pairing.adopting = true;
        try {
            adopted = await this.agent.engine.adoptToken(pairing.engineUrl, pairing.grant, () => this.wanted(pairing));
        } catch (err) {
            pairing.adopting = false;
            if (this.pairing !== pairing) {
                this.giveBack(pairing);
                return;
            }
            // Only the engine saying this token is not one ends it: a 429 or a 5xx on the two
            // adoption calls says nothing of the token, and letting go of it there left it alive
            // for 180 days with nobody able to revoke it. A failure that is no answer at all —
            // the system's keyring refusing the token — would only come back at every turn.
            // Nor does a 401 or a 403 the engine did not write: a proxy's.
            if (err.answered && err.status === 401) pairing.grant = null;
            if (err.status === undefined || (err.answered && (err.status === 401 || err.status === 403))) throw err;
            // Asked again at the next turn.
            this.pairTimer = setTimeout(() => this.advancePoll(), pairing.interval);
            return;
        }
        // Adopted, or given back by `adoptToken`: either way no longer the pairing's.
        pairing.grant = null;
        if (this.pairing === pairing) this.stopPairing();
        if (!adopted) return;
        const { me, replacedRevoked } = adopted;
        notify.info(t('notify.pairConnected', { email: me.display_name || me.email }));
        if (!replacedRevoked) notify.warn(t('notify.replacedAlive'));
    }

    handle(message) {
        const commands = {
            pair: () => this.pair(message.engineUrl),
            pairCancel: () => this.stopPairing(),
            // Through the commands, like the palette: signing out has an order to it (seal,
            // send, revoke, clear) that lives in one place.
            logout: () => vscode.commands.executeCommand('certimens.logout'),
            submit: () => vscode.commands.executeCommand('certimens.submit'),
            statement: () => vscode.commands.executeCommand('certimens.statement'),
            togglePause: () => vscode.commands.executeCommand('certimens.togglePause'),
            sendNow: () => vscode.commands.executeCommand('certimens.sendNow'),
            reportProblem: () => vscode.commands.executeCommand('certimens.reportProblem'),
        };
        // Own properties only: `constructor` is a message type like another to a plain object.
        if (!message || !Object.hasOwn(commands, message.type)) return;
        Promise.resolve()
            .then(commands[message.type])
            .then(() => this.refresh())
            .catch((err) => {
                this.agent.engine.countRuntime(err);
                void notify.failure(err);
            });
    }
}

// The id the view is declared under in package.json; the status bar focuses it by this name.
CertimensPanel.viewType = 'certimens.panel';

module.exports = { CertimensPanel, statusText, expiryText, waitingText, logoutPendingText, contentSecurityPolicy, notify };
