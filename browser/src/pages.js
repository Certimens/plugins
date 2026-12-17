// What the popup and the options page share, and the Word task pane must not have.
//
// ui.js is the window itself — the same markup, the same stylesheet, the same helpers — and it
// is a symbolic link into the add-in: everything it declares runs in a task pane too. What is
// here reaches for `chrome.*`, which no Office pane has. Kept in ui.js they were dead code shipped to
// Word, and a landmine for whoever called one of them from the pane.
//
// Loaded after i18n.js and ui.js, whose `t` and `showMessage` it uses.

// The language of a page: the Certimens account's if the student is logged in, the browser's
// otherwise. Called before anything is rendered — a page that flashed French before switching
// to English would be worse than one that never switched. The pane has its own, from Word's
// display language (`taskpane.js`).
//
// `lang` follows on <html>: it is what tells a screen reader which voice to read the page with,
// and English read with a French voice is not understood. The page's <title> is translated with
// the rest (`data-i18n` on the element).
function startLanguage(config) {
    document.documentElement.lang = setLanguage(config && config.language, chrome.i18n.getUILanguage());
    applyTranslations();
}

// What the student last saw, against what is running — and the line in ui.js when the two
// differ. The store installed the new version without asking and without saying so; this window
// is the first place that can mention it.
//
// `version_name` is the readable label (`1.4.2-a9085f3` on a build of a branch), `version` the
// plain number a store demands. The comparison is a straight inequality: a version going
// backwards is as much a change as one going forward, and the student is owed the same line.
//
// **An install that has never written the key is a fresh one, not an update**: it records the
// version without a word, and the first notice is the one after the *next* update. That is also
// what the installs already out there get the day this ships — nobody is told they updated to
// the version they have been running for a month.
async function showUpdateIfNew() {
    const manifest = chrome.runtime.getManifest();
    const version = manifest.version_name || manifest.version;
    const { seenVersion } = await chrome.storage.local.get('seenVersion');
    if (seenVersion === version) return;
    await chrome.storage.local.set({ seenVersion: version });
    if (seenVersion) showUpdateNotice(version);
}

// Requests access to the engine host (Firefox doesn't automatically grant host_permissions in MV3)
// and returns its normalized address, or null after showing the error. Must be called with no
// prior await: Firefox requires permissions.request() to be called directly in the
// click handler. If already granted, access is confirmed without asking anything.
async function requestEngineAccess(rawUrl) {
    const engineUrl = rawUrl.trim().replace(/\/+$/, '');
    // Before the browser's dialog, not after: an address the agent will refuse to call must not
    // first have the student grant a permission for it. `engineUrlAllowed` is also what the
    // worker applies on the way out (constants.js) — this is the same refusal, worded.
    if (!engineUrlAllowed(engineUrl)) {
        showMessage(t('error.engineUrlInsecure'), false);
        flagEngineUrl();
        return null;
    }
    try {
        if (await chrome.permissions.request({ origins: [new URL(engineUrl).origin + '/*'] })) return engineUrl;
        showMessage(t('error.permissionDenied'), false);
    } catch (err) {
        // An address that is not one is the field's fault, and the field is shown (ui.js); a
        // browser that refused to ask is nobody's.
        const invalid = err instanceof TypeError && /URL/i.test(err.message);
        showMessage(invalid ? t('error.engineUrlInvalid') : t('error.permissionFailed', { message: err.message }), false);
        if (invalid) flagEngineUrl();
    }
    return null;
}

// "Signaler un problème", from the popup or the options page. The worker builds the link and
// opens the tab: it holds the state the block describes, and a page asking it for the
// configuration would be asking for the token. Said only when it fails — otherwise the form
// opening in its tab is the answer.
async function openReport() {
    const res = await chrome.runtime.sendMessage({ type: 'CERTIMENS_REPORT' });
    if (!res?.ok) showMessage(errorText(res || {}), false);
}

// --- PAIRING AND SIGNING OUT ---
//
// The same card, the same exchange and the same sentences in the two windows; what each redraws
// afterwards is its own.

// Draws a pairing in flight, or puts the card back to its initial state when there is none.
function showPairing(pairing) {
    $('pairing').hidden = !pairing;
    $('pairStart').hidden = !!pairing;
    $('advanced').hidden = !!pairing;
    if (!pairing) return;
    $('userCode').textContent = pairing.userCode;
    $('pairOpen').href = pairing.verificationUriComplete;
    showMessage(t('pair.showCode'), true);
}

// Picks a pairing back up: the student confirmed the code in another tab and came back, and this
// is what finishes the connection on the spot rather than at the next minute's alarm. Resolves to
// whether an account has just connected.
async function resumePairing() {
    const res = await chrome.runtime.sendMessage({ type: 'CERTIMENS_PAIR_STATE' });
    if (!res?.ok) {
        showPairing(null);
        showMessage(errorText(res || {}), false);
        return false;
    }
    showPairing(res.me ? null : res.pairing);
    if (res.me) showMessage(t('pair.connectedAs', { email: res.me.display_name || res.me.email }), true);
    // The token this pairing replaced is still alive: the one thing here the student can act on.
    if (res.tokenLeft) showMessage(t('account.replacedLocal'), false);
    return !!res.me;
}

// Asks the engine for a code and shows it. No password is asked for, here or anywhere: the engine
// hands out a code, the student confirms it in their Certimens space, in another tab, and the
// worker — which outlives the popup — is given an API token.
async function askForPairing(event) {
    event.preventDefault();
    // Read before anything is hidden: the button pressed, or the address field Enter was
    // pressed in — both leave the screen once the code is shown.
    const active = document.activeElement;
    const engineUrl = await requestEngineAccess(engineUrlValue());
    if (!engineUrl) return;
    const button = event.submitter;
    button.disabled = true;
    showMessage(t('pair.asking'), true);
    const res = await chrome.runtime.sendMessage({ type: 'CERTIMENS_PAIR_START', engineUrl });
    button.disabled = false;
    if (!res?.ok) {
        showMessage(errorText(res || {}), false);
        return;
    }
    showPairing(res.pairing);
    // The focus goes to the next thing to do — the link, which names the code.
    keepFocus(active, 'pairOpen');
}

async function cancelPairing() {
    await chrome.runtime.sendMessage({ type: 'CERTIMENS_PAIR_CANCEL' });
    showPairing(null);
    showMessage('', true);
    keepFocus($('pairCancel'), 'pairStart');
}

// Signs out, and says whether the engine revoked the token. Signing out clears the queue: what
// still waits is counted at the click, and asked about. `redraw` puts the window in its
// signed-out state before the sentence is written. The button goes with the session: the focus
// lands on the way back in.
async function signOut(redraw) {
    const s = await chrome.runtime.sendMessage({ type: 'CERTIMENS_STATUS' });
    if (!await confirmLogout(s?.ok ? s.queued : 0)) return;
    const result = await chrome.runtime.sendMessage({ type: 'CERTIMENS_LOGOUT' });
    await redraw();
    const revoked = !!result?.revoked;
    showMessage(t(revoked ? 'account.loggedOut' : 'account.loggedOutLocal'), revoked);
    keepFocus($('logout'), 'pairStart', 'engineUrl');
}

// An uncaught exception in this page, told to the worker for its `error.runtime` counter and its
// faults (background.js, SELF-TELEMETRY). The exception's type and stack cross to the worker, in
// the browser's memory; what the worker keeps of them, and sends, is only where our code broke
// (`faultOf`) — never the message, which could quote what the student wrote. An extension page
// runs nothing but the extension's own scripts, so every error here is ours. Once per page: a
// broken render would otherwise say the same thing at every redraw.
let runtimeErrorReported = false;
function reportPageError(/** @type {any} */ event) {
    if (runtimeErrorReported) return;
    runtimeErrorReported = true;
    const error = event?.error ?? event?.reason;
    const real = error && typeof error === 'object' && typeof error.stack === 'string';
    try {
        Promise.resolve(chrome.runtime.sendMessage({
            type: 'CERTIMENS_RUNTIME_ERROR',
            name: real ? String(error.name) : '',
            stack: real ? error.stack : '',
        })).catch(() => {});
    } catch (_) { /* the extension is being reloaded: nobody to tell */ }
}
window.addEventListener('error', reportPageError);
window.addEventListener('unhandledrejection', reportPageError);
