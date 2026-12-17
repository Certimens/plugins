// Popup: student login and creation of the Certimens document for the open document
// (Google Docs or Word Online).

// The open document is requested from the tab's content script: for Word Online, it runs
// in the editing iframe, the only one that knows the document (the tab URL doesn't say).
async function activeDocument() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) return null;
    try {
        const doc = await chrome.tabs.sendMessage(tab.id, { type: 'CERTIMENS_ACTIVE_DOC' });
        return doc ? { ...doc, tabId: tab.id } : null;
    } catch (_) {
        return null; // no supported editor in this tab
    }
}

// frozen: the deadline of the assignment this document answers has gone by. The engine then
// refuses the name, the assignment and the content of the copy, as it does for a document its
// author closed — so the popup stops offering
// them rather than offering a button whose refusal the student can do nothing about. It is a
// date, not a state: pushing the deadline reopens all three, and the next render says so. A
// closure is final.
/**
 * @typedef {{ id: string, name: string, deposit?: string, platform?: string | null, tabId: number }} ActiveDocument
 * @typedef {{ tabId: number, match: string, host: string }} PageOffer
 * @type {{ engineUrl: string, doc: ActiveDocument | null, engineId: string | null, assignmentId: string | null, frozen: boolean, paused: boolean, offer?: PageOffer | null }}
 */
const current = { engineUrl: DEFAULT_ENGINE_URL, doc: null, engineId: null, assignmentId: null, frozen: false, paused: false };

// The picker itself is ui.js's, shared with the task pane: here, only where the list comes
// from — the service worker, which holds the session.
async function loadAssignments() {
    const res = await chrome.runtime.sendMessage({ type: 'CERTIMENS_ASSIGNMENTS' });
    renderAssignments(res.ok ? res.assignments : [], current);
}

function showLinked(file) {
    current.engineId = file.id;
    current.assignmentId = file.assignment_id;
    const closed = !!file.closed_at;
    const late = deadlinePassed(file.assignment_deadline);
    current.frozen = late || closed;
    $('create').hidden = true;
    $('createBtn').hidden = true;
    $('linked').hidden = false;
    $('linkedName').textContent = file.name;
    $('open').href = `${current.engineUrl}/document/${file.id}`;
    $('submitted').hidden = !file.assignment_id;
    $('submitted').textContent = file.assignment_title
        ? t('doc.submittedTo', { title: file.assignment_title })
        : t('doc.submittedGeneric');
    showStatementFor(file.assignment_id);
    $('linkedAlert').hidden = closed;
    $('closedAlert').hidden = !closed;
    $('deadlineAlert').hidden = !late || closed;
    showReceived(file);
    showUpload(file);
    updateSubmitButton(current);
}

// How the copy is deposited, which is the editor's business and not the popup's: Google Docs
// exports it, Word Online and Overleaf cannot reach the file so the student picks a downloaded
// copy, and a page added by the student holds its copy in the page itself. One control each.
const DEPOSIT_CONTROL = { export: 'exportDocx', pick: 'pickDocx', text: 'sendText' };
const DEPOSIT_HINT = { export: null, pick: 'doc.wordSaveHint', text: 'doc.textHint' };

function showUpload(file) {
    const deposit = current.doc?.deposit || 'pick';
    for (const [mode, id] of Object.entries(DEPOSIT_CONTROL)) {
        $(id).hidden = current.frozen || mode !== deposit;
    }
    $('uploadHint').textContent = current.frozen ? '' : [
        file.content_type ? t('doc.alreadyUploaded') : null,
        // Saying which platform was recognised is what tells the student that "this page" is
        // the right page, before they press a button that sends what they wrote.
        current.doc?.platform ? t('doc.platform', { platform: current.doc.platform }) : null,
        DEPOSIT_HINT[deposit] ? t(DEPOSIT_HINT[deposit]) : null,
    ].filter(Boolean).join(' ');
}

async function submitTo(engineId, assignmentId) {
    const res = await chrome.runtime.sendMessage({ type: 'CERTIMENS_SUBMIT_FILE', engineId, assignmentId });
    if (!res.ok) {
        showMessage(res.status === 403 ? t('submit.refused', { message: res.message }) : errorText(res), false);
        return null;
    }
    return res.file;
}

// --- MEASURING A PAGE THE EXTENSION DOES NOT KNOW ---
//
// The manifest names three editors. Everywhere else — a Moodle, a Canvas, a wiki — nothing is
// declared in advance: the student says "this is where I write" **from the page itself**, one
// click, one permission for this origin, and the sensor starts without even a reload. The
// options page keeps the list, to look at it and to take an address back.
//
// Asking for `https://*/*` once and measuring everywhere would have been simpler, and it is the
// wrong trade: a sensor on every page would open a measurement window in a webmail, a private
// forum, a bank's message box — and would create an engine document for each. Counters only is
// a promise about what leaves the machine, not a licence to watch everything on it.
const KNOWN_EDITOR_HOST = /(^|\.)docs\.google\.com$|(^|\.)overleaf\.com$|\.officeapps\.live\.com$|\.cloud\.microsoft$/;

// The address of the page, which `activeTab` hands over only because the student opened this
// popup — that is the gesture. Null when there is nothing to offer: an internal page, an
// editor we already know, a site already added.
async function pageToOffer() {
    if (!chrome.scripting?.registerContentScripts) return null;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url || tab.id === undefined) return null;
    let url;
    try {
        url = new URL(tab.url);
    } catch (_) {
        return null;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (KNOWN_EDITOR_HOST.test(url.hostname)) return null;
    const res = await chrome.runtime.sendMessage({ type: 'CERTIMENS_SITES' });
    const match = url.origin + '/*';
    if (res?.ok && res.sites.includes(match)) return null;
    return { tabId: tab.id, match, host: url.hostname };
}

async function offerToMeasure() {
    current.offer = await pageToOffer();
    $('measureHere').hidden = !current.offer;
    if (current.offer) $('measureHere').title = t('sites.measureHereTip', { host: current.offer.host });
}

$('measureHere').addEventListener('click', async () => {
    const offer = current.offer;
    if (!offer) return;
    try {
        if (!await chrome.permissions.request({ origins: [offer.match] })) {
            showMessage(t('sites.denied'), false);
            return;
        }
    } catch (err) {
        showMessage(t('error.permissionFailed', { message: err.message }), false);
        return;
    }
    await chrome.runtime.sendMessage({ type: 'CERTIMENS_ADD_SITE', match: offer.match });
    // The registration only covers the next load: this page is already open, and asking the
    // student to reload the page they are writing on would be asking them to lose their place.
    try {
        await chrome.scripting.executeScript({ target: { tabId: offer.tabId }, files: ['content.js'] });
    } catch (_) { /* the page will carry the sensor on its next load */ }
    showMessage(t('sites.added', { host: offer.host }), true);
    await render();
    // The button goes with the card that held it: the focus follows to what replaced it.
    keepFocus($('measureHere'), 'documentName', 'open', 'pause');
});

// The account's standing lines and the sending line, from the fields the worker names one by
// one (CERTIMENS_STATUS): the days left before the token expires, the exemption, how many
// measurements wait and since when, and the instant the engine asked to be left alone until.
// The popup never sees the configuration these come from. Nothing of it is drawn without a
// session the engine accepts: the account block is not on screen then, and the message area
// already says what to do.
function drawStatus(s) {
    const loggedIn = s.configured && s.status.state !== 'auth_error';
    showAccountNotices(loggedIn ? { tokenDays: s.tokenExpiresInDays, exempt: s.exempt } : null);
    showSync(loggedIn ? {
        state: s.status.state, queued: s.queued, since: s.queuedSince, retryAt: s.retryAt,
        paused: s.paused, exempt: s.exempt, refused: s.refused, storageFailed: s.storageFailed,
    } : null);
}

async function render() {
    const s = await chrome.runtime.sendMessage({ type: 'CERTIMENS_STATUS' });
    // The account's language, as soon as it is known; the browser's until then.
    startLanguage(s);
    // After the language and not before: the notice is a sentence. Harmless on the renders that
    // follow — the first one consumes it, and the next ones find nothing to say. Whichever of
    // the two windows the student opens first is the one that says it.
    void showUpdateIfNew();
    current.engineUrl = s.engineUrl || DEFAULT_ENGINE_URL;
    const loggedIn = s.configured && s.status.state !== 'auth_error';
    $('login').hidden = loggedIn;
    $('account').hidden = !loggedIn;
    drawStatus(s);

    if (!loggedIn) {
        // A pairing may be waiting: the student asked for a code, went to confirm it, and is
        // back. Picked up here rather than only on the alarm, so coming back finishes it.
        void resumePairing().then((connected) => { if (connected) render(); });
        // A session the engine refuses is still a session held here, and its log out is the only
        // way to end it: pairing again writes a second token over the first, which stays live
        // until somebody revokes it from the Certimens space. Before any pairing there is
        // nothing to end, and the header stays empty.
        if (s.configured) renderIconActions(s.paused, false);
        else $('actions').hidden = true;
        fillEngineUrl(current.engineUrl);
        if (s.status.state === 'auth_error') showMessage(t('error.authRefused'), false);
        return;
    }

    showAccount(s.displayName, s.email);
    // The suspension is global: it is shown whether or not a document is open in this tab.
    current.paused = s.paused;
    $('pausedAlert').hidden = !s.paused;
    renderIconActions(s.paused);

    current.doc = await activeDocument();
    $('doc').hidden = !current.doc;
    $('noDoc').hidden = !!current.doc;
    if (!current.doc) {
        await offerToMeasure();
        return;
    }

    const info = await chrome.runtime.sendMessage({ type: 'CERTIMENS_DOC_INFO', documentId: current.doc.id, tabId: current.doc.tabId });
    if (!info.ok) showMessage(errorText(info), false);
    current.engineId = info.engineId || null;
    current.assignmentId = info.file?.assignment_id || null;
    // Read before the assignments are listed: a frozen copy hides the picker along with the rest.
    current.frozen = deadlinePassed(info.file?.assignment_deadline) || !!info.file?.closed_at;
    await loadAssignments();
    if (info.file) {
        // removes any "NEW" badge from the tab: we fall back to the global badge
        // `null` with a tab is what clears that tab's own text; @types/chrome only knows strings.
        try { await chrome.action.setBadgeText({ tabId: current.doc.tabId, text: /** @type {any} */ (null) }); } catch (_) { /* nothing to remove */ }
        showLinked(info.file);
    } else {
        $('linked').hidden = true;
        $('create').hidden = false;
        $('createBtn').hidden = false;
        $('submit').hidden = true;
        $('documentName').value = current.doc.name;
    }
}

// The statement of the assignment the document answers (ui.js): the worker reads it, holding the
// session, and answers text. A handout is downloaded by the worker too and handed to the
// browser's own download from here — as a file to save, **never as a page to display**: a blob
// opened in a tab would be a document of the extension's own origin, written by a server. The
// `download` attribute and a type no browser renders are what make it a file.
async function openAttachment(assignmentId, attachment) {
    const res = await chrome.runtime.sendMessage({ type: 'CERTIMENS_STATEMENT_ATTACHMENT', assignmentId, attachmentId: attachment.id });
    if (!res.ok || typeof res.bytes !== 'string') {
        showMessage(attachmentRefusal(res), false);
        return;
    }
    const bytes = Uint8Array.from(atob(res.bytes), (char) => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    Object.assign(document.createElement('a'), { href: url, download: attachment.name }).click();
    // Long enough for the download to have read it; the popup closing revokes it anyway.
    setTimeout(() => URL.revokeObjectURL(url), 60 * 1000);
    showMessage(t('statement.attachmentSaved', { name: attachment.name }), true);
}

setAgentKind('browser');
wireStatement((assignmentId) => chrome.runtime.sendMessage({ type: 'CERTIMENS_STATEMENT', assignmentId }), openAttachment);

$('login').addEventListener('submit', askForPairing);
$('pairCancel').addEventListener('click', cancelPairing);

$('create').addEventListener('submit', async (e) => {
    e.preventDefault();
    const doc = current.doc;
    if (!doc) return;
    // The form and its button leave the screen once the document exists.
    const active = document.activeElement;
    const name = $('documentName').value.trim() || doc.name;
    const assignmentId = $('assignment').value;
    const button = $('createBtn');
    button.disabled = true;
    const res = await chrome.runtime.sendMessage({ type: 'CERTIMENS_CREATE_FILE', documentId: doc.id, documentName: name, editorTitle: doc.name });
    if (!res.ok) {
        button.disabled = false;
        showMessage(errorText(res), false);
        return;
    }
    let file = null;
    if (assignmentId) file = await submitTo(res.engineId, assignmentId);
    button.disabled = false;
    if (assignmentId && !file) {
        render(); // file created but not submitted: the error message stays displayed
        return;
    }
    showMessage(t(res.existed ? 'create.existed' : (file ? 'create.createdAndSubmitted' : 'create.created')), true);
    await render();
    keepFocus(active, 'open', 'exportDocx', 'sendText', 'docxFile', 'pause');
});

$('assignment').addEventListener('change', () => updateSubmitButton(current));

$('submit').addEventListener('click', async () => {
    const button = $('submit');
    button.disabled = true;
    const file = await submitTo(current.engineId, $('assignment').value);
    button.disabled = false;
    if (!file) return;
    showMessage(t('submit.done'), true);
    await render();
    // Handed in: the button has nothing left to offer and goes. The picker beside it stays.
    keepFocus(button, 'assignment', 'open', 'pause');
});

async function upload(button, payload) {
    if (!current.doc) return;
    // The file picker is a label over an input: the label greys, and the input — the thing a
    // keyboard reaches — is what is really disabled.
    const busy = (on) => {
        button.disabled = on;
        button.classList.toggle('disabled', on);
        if (button === $('pickDocx')) $('docxFile').disabled = on;
    };
    busy(true);
    showMessage(t('upload.sending'), true);
    const res = await chrome.runtime.sendMessage({ type: 'CERTIMENS_UPLOAD_DOCX', documentId: current.doc.id, ...payload });
    busy(false);
    if (!res.ok) {
        // 403 is the deadline — or a timed exam's time — having gone by, worded by the agent: it
        // belongs with the refusals the student reads as a sentence, not with "engine unreachable".
        // A document closed meanwhile: the window redraws around it, its own line says so.
        if (res.code === 'document_closed') {
            clearMessage();
            await render();
            return;
        }
        showMessage(res.status === 0 || res.status === 403 || res.status === 413 || res.status === 404
            ? t('upload.failed', { message: res.message })
            : errorText(res), false);
        return;
    }
    showMessage(t('upload.done'), true);
    showUpload(res.file);
}

// The Google Docs export is redirected to googleusercontent.com: Firefox, or Chrome when site
// access is restricted, only allows it after consent. request() is called directly in the
// click (Firefox requires it) and answers yes immediately if access is already granted.
$('exportDocx').addEventListener('click', () => {
    chrome.permissions.request({ origins: GOOGLE_EXPORT_ORIGINS }).then((granted) => {
        if (granted) upload($('exportDocx'), {});
        else showMessage(t('upload.exportDenied'), false);
    }, (err) => showMessage(t('error.permissionFailed', { message: err.message }), false));
});

// The copy of a page the student added: it is in the page, not in a file. Asked for at the
// moment of the click and never before — this is the one thing a measured page ever hands over,
// and it is the same explicit deposit as the .docx elsewhere.
$('sendText').addEventListener('click', async () => {
    if (!current.doc) return;
    /** @type {string | null} */
    let text = null;
    try {
        const res = await chrome.tabs.sendMessage(current.doc.tabId, { type: 'CERTIMENS_PAGE_TEXT' });
        text = res?.text ?? null;
        // The page may have become another document since this window was drawn (a site that
        // navigates without reloading): its text is not this copy.
        if (res && res.id !== current.doc.id) {
            showMessage(t('upload.pageChanged'), false);
            render();
            return;
        }
    } catch (_) { /* the page no longer carries the sensor */ }
    if (!text || !text.trim()) {
        showMessage(t('upload.noText'), false);
        return;
    }
    // UTF-8 before base64: btoa alone refuses anything a French dissertation is full of.
    upload($('sendText'), { document: toBase64(new TextEncoder().encode(text)) });
});

$('docxFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    // A .docx is a zip archive: "PK" signature.
    if (!file.name.toLowerCase().endsWith('.docx') || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
        showMessage(t('upload.notDocx'), false);
        return;
    }
    upload($('pickDocx'), { document: toBase64(bytes) });
});

$('logout').addEventListener('click', () => signOut(render));

// "Send now": the worker runs the drain its alarm runs, at once, and answers the state as it is
// afterwards. Said only when the request itself failed — otherwise the line that redraws is the
// answer.
$('sendNow').addEventListener('click', async () => {
    const button = $('sendNow');
    button.disabled = true;
    const s = await chrome.runtime.sendMessage({ type: 'CERTIMENS_SEND_NOW' });
    button.disabled = false;
    if (!s?.ok) {
        showMessage(errorText(s || {}), false);
        return;
    }
    // A token the engine refused on this very attempt changes the whole window, not one line.
    if (s.status.state === 'auth_error') render();
    else drawStatus(s);
});

$('pause').addEventListener('click', async () => {
    const res = await chrome.runtime.sendMessage({ type: 'CERTIMENS_SET_PAUSED', paused: !current.paused });
    if (!res.ok) return showMessage(errorText(res), false);
    // Pausing already shows a permanent banner: confirming it on top put two red blocks one
    // under the other, saying the same thing in two wordings. Resuming leaves nothing on screen,
    // which is the one case where a confirmation tells the student something.
    if (res.paused) clearMessage();
    else showMessage(t('pause.resumed'), true);
    render();
});

$('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('report').addEventListener('click', () => void openReport());

render();
