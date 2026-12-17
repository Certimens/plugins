// The window shared by the popup, the options page and the Word task pane: the same markup
// (ui.css), the same helpers, the same wording. Loaded after i18n.js, before the page's own
// script — and, in the add-in, by a symbolic link into this very file.
//
// **Nothing here may touch `chrome.*` or `Office.*`**: whatever one of the two hosts alone
// provides belongs to that host — pages.js for the extension, agent.js / taskpane.js for the
// pane. `DEFAULT_ENGINE_URL` comes from the host for the same reason (constants.js there,
// agent.js here) and is only ever read while a function below runs, never as this file loads.

// An element by its id. The return type is deliberately `any`: each page knows which element it
// asks for — an input, a link, a <details> — and getElementById cannot. Typing it HTMLElement
// would mean a cast at every call site, which would document nothing and hide the ones that
// matter.
/** @returns {any} */
const $ = (id) => document.getElementById(id);

// An SVG element does not implement the `hidden` property — it lives on HTMLElement — so setting
// it in JavaScript only creates a dead expando and the icon never swaps. The attribute has to be
// written by hand; the stylesheet acts on it.
function showIcon(svg, visible) {
    if (visible) svg.removeAttribute('hidden');
    else svg.setAttribute('hidden', '');
}

// The header's icon actions, shared by the popup and the Word task pane.
//
// An icon names nothing on its own: each button carries its action as an accessible name, and the
// sentence that says what pressing it does as a tooltip. The pause is a toggle, so it also
// carries aria-pressed — and its colour only ever seconds the banner, which keeps saying in plain
// words that the measurement is suspended.
//
// canPause is false when a session is held here but refused by the engine: the account block is
// not drawn then, so the banner the pause colour seconds is not on screen either, and the colour
// would be left alone to carry the state. The log out stays — it is the whole point of showing
// anything at all in that state.
function renderIconActions(paused, canPause = true) {
    $('actions').hidden = false;
    const pause = $('pause');
    pause.hidden = !canPause;
    pause.setAttribute('aria-pressed', String(!!paused));
    pause.setAttribute('aria-label', t(paused ? 'pause.resume' : 'pause.suspend'));
    pause.title = t(paused ? 'pause.resumeTip' : 'pause.suspendTip');
    showIcon($('iconPause'), !paused);
    showIcon($('iconPlay'), !!paused);
    const logout = $('logout');
    logout.setAttribute('aria-label', t('account.logout'));
    logout.title = t('account.logoutTip');
}

// Who is logged in. The engine always computes a display name and falls back to the e-mail
// itself when the account carries neither first nor last name, so the second line only shows
// when it adds something. An engine too old to send a name leaves it empty: the first line
// falls back to the e-mail on its own, and the second disappears.
function showAccount(displayName, email) {
    const name = displayName || email || '';
    $('who').textContent = name;
    const second = $('whoEmail');
    if (!second) return;
    second.textContent = email || '';
    second.hidden = !email || email === name;
}

// "Certimens has been updated", and what changed one click away.
//
// Four of the five agents are updated by their host — a browser updates its extensions, so do
// the two Marketplaces, and the task pane is served fresh at every opening — and all four do it
// **without a word**: the student finds a button moved and has nowhere to look. The fifth, the
// LibreOffice extension, is told by LibreOffice itself that a new .oxt exists (its
// description.xml says where to ask), and then says the same sentence once installed.
//
// Whether to call this is the host's business — it holds the version the student last saw, and
// the storage differs everywhere. This only draws the line, and `.alert:empty` makes it
// disappear as long as nothing does.
function showUpdateNotice(version) {
    const box = $('updated');
    if (!box) return;
    box.replaceChildren(
        document.createTextNode(t('update.installed', { version }) + ' '),
        Object.assign(document.createElement('a'), {
            href: RELEASE_NOTES_URL,
            target: '_blank',
            rel: 'noopener',
            textContent: t('update.notes'),
        }),
    );
}

// What just happened, in #message — a live region (`aria-live`, `aria-atomic` in the markup), so a
// screen reader says it without the student having to go and look for it. A success waits for
// the sentence being read to end (polite); a failure interrupts it (assertive, which with
// aria-atomic is what role="alert" means). The politeness is set **before** the text: it is read
// when the text changes, and the region itself is never replaced — one created along with its
// text is not announced.
function showMessage(text, ok) {
    const el = $('message');
    el.setAttribute('aria-live', ok ? 'polite' : 'assertive');
    el.textContent = text;
    el.classList.toggle('ok', ok);
    el.classList.toggle('error', !ok);
}

function clearMessage() {
    $('message').textContent = '';
}

// --- FOCUS AND FIELDS ---

// Puts the focus back on something when the control that held it has just been hidden. A browser
// drops it on <body> then: a keyboard user starts again from the top of the window, and a screen
// reader says nothing of the view that replaced the one they were in.
//
// `active` is what held the focus **before** the change (document.activeElement, read by the
// caller): afterwards a browser may already have moved it. `ids` are the candidates, in order of
// preference; the first one on screen takes it. Nothing moves when the focus was elsewhere, nor
// when this window does not hold the keyboard at all (`hasFocus`): a pane remembers its last
// focused control while the student types in the document, and must never pull the caret out
// of it.
function keepFocus(active, ...ids) {
    if (!active || typeof active.closest !== 'function' || !active.closest('[hidden]')) return;
    if (!document.hasFocus()) return;
    const next = ids.map($).find((el) => el && !el.closest('[hidden]'));
    if (next) next.focus();
}

// Marks a field as the one a refusal is about, or lifts the mark. The message itself is in
// #message, which the field then names as its description along with its standing help
// (`<id>Help`, when the page has one): a screen reader that comes back to the field reads why it
// was refused. The mark goes at the next keystroke — it described what was typed before.
function markInvalid(input, invalid = true) {
    const help = $(input.id + 'Help');
    const described = [help ? help.id : '', invalid ? 'message' : ''].filter(Boolean).join(' ');
    if (described) input.setAttribute('aria-describedby', described);
    else input.removeAttribute('aria-describedby');
    if (!invalid) {
        input.removeAttribute('aria-invalid');
        return;
    }
    input.setAttribute('aria-invalid', 'true');
    input.addEventListener('input', () => markInvalid(input, false), { once: true });
}

// The engine address was refused — not https, or not an address. The field is behind "advanced
// settings", which may be closed: it is opened, marked and given the focus, so the message that
// says what is wrong arrives with the field it is about.
function flagEngineUrl() {
    const box = $('advanced');
    if (box) box.open = true;
    markInvalid($('engineUrl'));
    $('engineUrl').focus();
}

// Error text for a { ok: false, status, code, message } response from the background.
function errorText(res) {
    // A pairing refused — an expired code, a code somebody said they had not asked for — is
    // already worded for the student, and says what to do next. Read as a 401 it would become
    // "wrong credentials", and send them looking for a password nobody ever asked them for.
    if ((res.code || '').startsWith('device_')) return res.message;
    // An address the agent refuses to call is not an engine that failed to answer: it is
    // already worded, and it says what to do about it.
    if (res.code === 'engine_url_refused') return res.message;
    // 401 otherwise: the token was revoked, from the Certimens space or from another agent.
    if (res.status === 401) return t('error.credentials');
    // No answer at all is the one case that is an engine out of reach. An engine that answered
    // said something — a name already taken, a deadline gone by, a quota — and "unreachable"
    // in front of it sent the student to check a connection that was working.
    if (!res.status) return t('error.engineUnreachable', { message: res.message || t('error.networkError') });
    const message = res.message || t('error.networkError');
    return message.charAt(0).toUpperCase() + message.slice(1) + (/[.!?…]$/.test(message) ? '' : '.');
}

// The engine address lives behind "advanced settings". The field is still filled in, so the
// section only opens by itself when it holds something other than the default engine — an
// institution hosting its own. A disclosure that never has anything to say would be noise.
function fillEngineUrl(engineUrl) {
    const url = engineUrl || DEFAULT_ENGINE_URL;
    $('engineUrl').value = url;
    const box = $('advanced');
    if (box) box.open = url !== DEFAULT_ENGINE_URL;
}

// What the form submits. An emptied field means the default engine, not a failed login: the
// input is no longer `required` precisely because a hidden required field would block the submit
// without the browser being able to show the student which field it is complaining about.
function engineUrlValue() {
    return $('engineUrl').value.trim() || DEFAULT_ENGINE_URL;
}

// --- THE ASSIGNMENT PICKER ---
//
// The same `<select>`, the same sentences and the same rules in the popup and in the task pane.
// Written twice, it drifted twice: both sides subtracted `Date` objects to sort, and both had
// to be fixed separately the day the type checker pointed at it.

function formatDeadline(iso) {
    return new Date(iso).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' });
}

// The student's assignments, sorted by deadline. One that can no longer be handed in stays listed
// and says so, but cannot be picked: the engine would refuse the hand-in, and an assignment
// that silently vanished from the list would read as a mistake rather than as a closed window.
//
// `state` is the page's view of the open document — `engineId`, `assignmentId`, `frozen` —
// which both hosts already hold under those names.
function renderAssignments(assignments, state) {
    const select = $('assignment');
    // A copy: the caller's list is the engine's answer, and sorting in place would reorder it
    // under whoever else reads it.
    // One without a deadline goes last: `new Date(null)` is the epoch, which sorted it first.
    const due = (a) => (a.deadline ? new Date(a.deadline).getTime() : Infinity);
    const sorted = [...assignments].sort((a, b) => {
        const [x, y] = [due(a), due(b)];
        return x === y ? 0 : x < y ? -1 : 1;
    });
    select.replaceChildren(
        Object.assign(document.createElement('option'), { value: '', textContent: t(state.engineId ? 'assignment.choose' : 'assignment.none') }),
        ...sorted.map((a) => Object.assign(document.createElement('option'), {
            value: a.id,
            disabled: !assignmentOpen(a) && a.id !== state.assignmentId,
            textContent: assignmentLabel(a),
        })),
    );
    select.value = state.assignmentId || '';
    $('assignmentBox').hidden = state.frozen || sorted.length === 0;
}

// Whether a new copy can still be handed in on this assignment. Two doors: the deadline, read
// locally, and `mine_can_hand_in`, which only the engine can answer — the student is never sent
// who the work was handed to, so an archived class or a name taken off the work shows nowhere
// else. Compared with `false` on purpose: an answer without the field closes nothing.
function assignmentOpen(a) {
    return !deadlinePassed(a.deadline) && a.mine_can_hand_in !== false;
}

// --- WHERE AN EXAM IS WRITTEN ---
// A teacher chooses the writing tools an exam may be written with (`exam.agents` of the
// assignment, in the engine's words for them). An exam whose rules were never set is written in
// the Certimens editor alone — what the engine itself reads then. A copy written with a tool
// that is not on the list is flagged on its report, so the student is told before, not after.
const EXAM_KINDS = ['webapp', 'browser', 'word', 'libreoffice', 'vscode', 'jetbrains'];
const EXAM_DEFAULT_TOOLS = ['webapp'];
// The names the Certimens space gives these tools.
const EXAM_TOOL_NAMES = {
    webapp: 'tool.webapp', browser: 'tool.browser', word: 'tool.word',
    libreoffice: 'tool.libreoffice', vscode: 'tool.vscode', jetbrains: 'tool.jetbrains',
};
// The agents that do not see the student leave the document: the Word add-in, which Office
// tells nothing of the focus. The others count exits; every agent counts pastes.
const EXAM_EXITS_UNSEEN = ['word'];

// Which agent this window belongs to: the popup says `browser`, the Word pane `word`.
let uiAgentKind = 'browser';

function setAgentKind(kind) {
    uiAgentKind = kind;
}

// The tools an exam may be written with, in a fixed order, from whatever the engine answered:
// the kinds this agent knows of the list, and the editor alone when there is no list to read.
function examTools(agents) {
    const known = Array.isArray(agents) ? EXAM_KINDS.filter((kind) => agents.includes(kind)) : [];
    return known.length ? known : EXAM_DEFAULT_TOOLS;
}

// What a student is told of an exam before writing it in this tool: that it can be written here
// and what is measured of it, or where it must be written and that writing here will be flagged.
function examNotice(agents) {
    const tools = examTools(agents);
    if (tools.includes(uiAgentKind)) return t(EXAM_EXITS_UNSEEN.includes(uiAgentKind) ? 'exam.hereNoExits' : 'exam.here');
    if (tools.length === 1 && tools[0] === 'webapp') return t('exam.elsewhere');
    return t('exam.elsewhereTools', { tools: tools.map((kind) => t(EXAM_TOOL_NAMES[kind])).join(', ') });
}

// One line of the picker. A passed deadline is said first — it is the door the teacher can
// reopen —, then a door the deadline does not explain. A timed exam says where it is written:
// here when the teacher allowed this tool, in the Certimens editor otherwise.
//
// An assignment without a deadline has no date to say — formatted, `null` read as the epoch,
// "1 janv." —: it is its title alone, or the exam's wording without the date.
function assignmentLabel(a) {
    const values = { title: a.title, date: a.deadline ? formatDeadline(a.deadline) : '', minutes: a.exam_minutes };
    if (deadlinePassed(a.deadline)) return t('assignment.overdue', values);
    if (a.mine_can_hand_in === false) return t('assignment.closed', values);
    if (typeof a.exam_minutes === 'number') {
        const here = examTools(a.exam && typeof a.exam === 'object' ? a.exam.agents : null).includes(uiAgentKind);
        if (here) return t(a.deadline ? 'assignment.examHere' : 'assignment.examHereNoDate', values);
        return t(a.deadline ? 'assignment.exam' : 'assignment.examNoDate', values);
    }
    return a.deadline ? t('assignment.due', values) : String(a.title);
}

// Hand in, or change the assignment already answered — offered only when it would be accepted:
// a copy, a picker on screen, a choice, and a choice that is not the one already recorded.
function updateSubmitButton(state) {
    const chosen = $('assignment').value;
    $('submit').hidden = state.frozen || !state.engineId || $('assignmentBox').hidden || !chosen || chosen === state.assignmentId;
    $('submit').textContent = t(state.assignmentId ? 'doc.changeAssignment' : 'doc.submit');
}

// Whether an assignment's deadline has gone by. The deadline is the door: the engine refuses a
// hand-in past it, and refuses to touch a copy already handed in — until a teacher pushes it,
// which reopens everything at once. Read locally rather than asked for, since the agents already
// hold the date, and since it can go by while a window is open.
function deadlinePassed(deadline) {
    return !!deadline && new Date(deadline).getTime() < Date.now();
}

// --- THE STATEMENT OF THE ASSIGNMENT ---
//
// What the document answers, readable without leaving the window the copy is written beside: the
// title, the deadline, the description and the handouts. A disclosure under the line that names
// the assignment, closed until the student opens it — and read from the engine at that moment,
// each time: a statement a teacher corrected, or an exam they have just started, is one click
// away rather than a window to close and reopen.
//
// The host gives what it alone has: `load(assignmentId)`, which answers `{ ok, statement }` (the
// shape `statementOf` builds, rules.js) or a refusal, and — where the host can hand a file to the
// student — `open(assignmentId, attachment)`; where it cannot, `where(assignmentId)`, the address
// of the assignment in the Certimens space. Everything drawn is text: the description was
// converted before it got here, and nothing of the engine's answer is ever parsed as markup.

// A size in the units the Certimens space uses, in the interface's language: "1,5 Mio".
function formatSize(bytes) {
    const number = (value, digits) => value.toLocaleString(dateLocale(), { maximumFractionDigits: digits });
    if (bytes < 1024) return t('size.b', { n: number(bytes, 0) });
    if (bytes < 1024 * 1024) return t('size.kib', { n: number(bytes / 1024, 0) });
    return t('size.mib', { n: number(bytes / (1024 * 1024), 1) });
}

// The day and the hour a deadline falls on.
function formatDue(iso) {
    return new Date(iso).toLocaleString(dateLocale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
}

// The line under the title: a timed exam says so, a deadline says when. '' when neither.
function statementFacts(statement) {
    return [
        statement.examMinutes ? t('statement.exam', { minutes: statement.examMinutes }) : null,
        statement.deadline ? t('statement.deadline', { date: formatDue(statement.deadline) }) : null,
    ].filter(Boolean).join(' · ');
}

// What there is to say when there is no statement to show, or '' when there is one: the exam has
// not started, the assignment is not readable (not started, gone, or an engine that does not
// open it to an agent), the call failed, or the teacher wrote nothing and attached nothing.
function statementNotice(res) {
    if (!res || !res.ok) {
        if (res && res.status === 404) return t('statement.unavailable');
        if (res && res.status === 403) return t('statement.refused');
        return t('statement.failed', { message: errorText(res || {}) });
    }
    const statement = res.statement;
    if (statement.waiting) return t('statement.waiting');
    return statement.text || statement.attachments.length ? '' : t('statement.empty');
}

// The assignment the disclosure stands for. A window that redraws around the same assignment
// (the pane does, every minute) leaves an open statement alone; another assignment closes it.
let statementShown = null;

function showStatementFor(assignmentId) {
    const box = $('statement');
    if (!box) return;
    const shown = assignmentId || null;
    box.hidden = !shown;
    if (shown === statementShown) return;
    statementShown = shown;
    box.open = false;
    $('statementBody').replaceChildren();
    setText($('statementNotice'), '');
}

function element(tag, properties, ...children) {
    const el = Object.assign(document.createElement(tag), properties);
    el.replaceChildren(...children);
    return el;
}

// Why a handout did not open, as a sentence: the exam has not started (the engine refuses its
// handouts until then), or whatever the call said.
function attachmentRefusal(res) {
    if (res && res.code === 'exam_not_started') return t('statement.waiting');
    return t('statement.attachmentFailed', { message: errorText(res || {}) });
}

// `open(attachment)`: hands a handout to the student, where the host can. `where`: the address of
// the assignment in the Certimens space, for a host that cannot — checked by the host, which is
// the one that knows what an engine address may be.
function drawStatement(res, open, where = '') {
    setText($('statementNotice'), statementNotice(res));
    const parts = [];
    if (res && res.ok) {
        const statement = res.statement;
        if (statement.title) parts.push(element('strong', { textContent: statement.title }));
        const facts = statementFacts(statement);
        if (facts) parts.push(element('div', { className: 'muted', textContent: facts }));
        // An exam says, before anything is written, whether it may be written in this tool.
        if (statement.examMinutes) parts.push(element('p', { className: 'statement-exam', textContent: examNotice(statement.examAgents) }));
        if (statement.text) {
            // Scrolls on its own, so it takes the keyboard: a region nobody can reach with the
            // arrow keys is a statement a keyboard user reads the first lines of.
            const text = element('div', { className: 'statement-text', tabIndex: 0, textContent: statement.text });
            text.setAttribute('role', 'group');
            text.setAttribute('aria-label', t('statement.title'));
            parts.push(text);
        }
        if (statement.attachments.length) {
            parts.push(element('div', { className: 'muted', textContent: t('statement.attachments') }));
            parts.push(element('ul', { className: 'statement-files' }, ...statement.attachments.map((attachment) => {
                const label = attachment.size === null ? attachment.name
                    : t('statement.attachment', { name: attachment.name, size: formatSize(attachment.size) });
                if (!open) return element('li', { textContent: label });
                const button = element('button', { type: 'button', className: 'link small', textContent: label });
                button.addEventListener('click', async () => {
                    button.disabled = true;
                    try {
                        await open(attachment);
                    } finally {
                        button.disabled = false;
                    }
                });
                return element('li', {}, button);
            })));
            // A host that cannot hand a file over says where the handouts are.
            if (!open) {
                parts.push(element('div', { className: 'muted', textContent: t('statement.attachmentsInApp') }));
                if (where) {
                    parts.push(element('a', { href: where, target: '_blank', rel: 'noopener', textContent: t('statement.openInApp') }));
                }
            }
        }
    }
    $('statementBody').replaceChildren(...parts);
}

// Wires the disclosure, once. An answer that lands after the student closed it, or after the
// window moved to another assignment, is not drawn.
function wireStatement(load, open, where) {
    const box = $('statement');
    if (!box) return;
    box.addEventListener('toggle', async () => {
        const asked = statementShown;
        if (!box.open || !asked) return;
        $('statementBody').replaceChildren();
        setText($('statementNotice'), t('statement.loading'));
        let res;
        try {
            res = await load(asked);
        } catch (err) {
            res = { ok: false, status: 0, message: err && err.message };
        }
        if (asked !== statementShown || !box.open) return;
        drawStatement(res, open ? (attachment) => open(asked, attachment) : null, where ? where(asked) : '');
    });
}

// --- WHAT THE ENGINE KNEW AND THE WINDOW DID NOT SAY ---
//
// Four things read from answers the agent already receives (docs/moteur.md): the token's end
// date, the account's exemption from measurement, a delay the engine asked for, and what it holds
// of the open document. All of it is **data from a server whose address the student may change**:
// checked for shape before it is read, shown through `textContent`, never followed.
//
// Each of these lines is a status message (`role="status"` in the markup), so a text is written
// only when it changes: a live region rewritten with the sentence it already holds is, to some
// screen readers, a sentence to read again — and the pane redraws its status every minute.
function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
}

// An RFC 3339 instant as milliseconds, or null. `Date.parse` alone takes far more than that —
// V8 reads "1.5" and "2026" as dates — and these strings come from the engine.
const RFC_3339 = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;

function instantOf(value) {
    if (typeof value !== 'string' || !RFC_3339.test(value)) return null;
    const at = Date.parse(value);
    return Number.isFinite(at) ? at : null;
}

// An hour and its minutes, in the interface's language.
function formatHour(at) {
    return new Date(at).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' });
}

// An hour of today, or a date and an hour: since when the oldest window waits.
function formatSince(at, now = Date.now()) {
    const then = new Date(at);
    const today = new Date(now);
    const sameDay = then.getFullYear() === today.getFullYear() && then.getMonth() === today.getMonth()
        && then.getDate() === today.getDate();
    return sameDay
        ? formatHour(at)
        : then.toLocaleString(dateLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

// The sentence that says the token is about to expire, '' when there is nothing to say. "In 0
// days" and "in 1 days" are not sentences: today and tomorrow have their own.
function tokenWarning(days) {
    if (!Number.isInteger(days) || days < 0) return '';
    return t(days <= 1 ? 'account.tokenExpiresSoon' : 'account.tokenExpires', { days });
}

// The account block's two standing lines. `tokenDays` is how many days are left before the
// token expires, already narrowed by the host to the days worth a warning (null otherwise);
// `exempt` says the engine discards this account's measurements, so the agent sends none.
// Both stay until what they say stops being true: pairing again, or the exemption being lifted.
function showAccountNotices(account) {
    setText($('tokenAlert'), tokenWarning(account ? account.tokenDays : null));
    setText($('exemptAlert'), account && account.exempt ? t('account.exempt') : '');
}

// What the sending line says, one sentence per entry, and whether "send now" is offered.
//
// `view` is the host's reading of its own queue, named field by field: `state` (the sending
// state), `queued` (how many windows wait), `since` (when the oldest of them began, wall clock
// milliseconds), `retryAt` (the instant the engine asked to be left alone until), `paused` and
// `exempt` — and, from a host that has them, `refused` and `storageFailed` (`troubleLines`).
//
// An exempt account never reads "up to date": nothing of it is sent, and the standing line
// above says so. "Send now" is offered whenever something waits, and only then.
function syncLines(view, now = Date.now()) {
    const count = view.queued > 0 ? view.queued : 0;
    const trouble = troubleLines(view);
    if (view.exempt) return { lines: [], canSend: false };
    // The suspension changes what every other line means, and has its banner: only what was
    // measured before it is mentioned.
    if (view.paused) return { lines: [...(count ? [t('pause.queued', { count })] : []), ...trouble], canSend: count > 0 };
    const since = count && Number.isFinite(view.since) && view.since > 0 ? formatSince(view.since, now) : '';
    const waiting = since ? t('sync.waitingSince', { count, since }) : '';
    const retrying = Number.isFinite(view.retryAt) && view.retryAt > now;
    let line = '';
    // Whether `line` already counts the queue: two sentences that each did would say it twice.
    let counted = false;
    if (view.state === 'synced') line = count || view.storageFailed ? '' : t('sync.synced');
    else if (view.state === 'offline' && retrying) {
        line = t('sync.retryAt', { time: formatHour(view.retryAt) });
    } else if (view.state === 'offline') {
        // With a "since" to give, the state is the sentence that carries no count.
        counted = !waiting;
        line = waiting ? t('status.offline') : t('sync.offline', { count });
    } else if (view.state === 'auth_error') line = t('sync.auth_error');
    else if (view.state === 'unconfigured') line = t('sync.unconfigured');
    const queue = waiting || (count && !counted ? t('sync.queued', { count }) : '');
    return { lines: [line, queue, ...trouble].filter(Boolean), canSend: count > 0 };
}

// What keeps measurements from arriving although the engine answers: documents it refuses to
// create (`refused`: how many, and its own word for the first), and a browser that could not
// keep the last measurement (`storageFailed`).
function troubleLines(view) {
    return [
        view.refused ? t('sync.documentsRefused', { count: view.refused.count, message: view.refused.message }) : '',
        view.storageFailed ? t('sync.storageFailed') : '',
    ].filter(Boolean);
}

// Draws them: the sentences in #sync, the control beside it.
let shownSync = '';
function showSync(view, now = Date.now()) {
    const { lines, canSend } = syncLines(view || {}, now);
    $('sendNow').hidden = !canSend;
    const text = lines.join('\n');
    if (text === shownSync) return;
    shownSync = text;
    $('sync').replaceChildren(...lines.map((line) => Object.assign(document.createElement('div'), { textContent: line })));
}

// When the engine last received a measurement of this document: the latest valid `end` among the
// points it returned. Null when the list is absent, empty or unreadable — the line is then left
// out, which is not the same as saying "none".
function lastReceivedAt(file) {
    const points = file ? file.recent_metrics : null;
    if (!Array.isArray(points)) return null;
    /** @type {number | null} */
    let last = null;
    for (const point of points) {
        const end = point && typeof point === 'object' ? instantOf(point.end) : null;
        if (end !== null && (last === null || end > last)) last = end;
    }
    return last;
}

// The two lines of the linked document that come from the engine's own record of it. No request
// is made for them: `file` is the answer the window already read to show the document.
function showReceived(file) {
    const last = lastReceivedAt(file);
    const line = $('lastReceived');
    setText(line, last === null ? '' : t('doc.lastReceived', {
        date: new Date(last).toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' }),
    }));
    line.hidden = last === null;
    setText($('archived'), file && instantOf(file.archived_at) !== null ? t('doc.archived') : '');
}

// Asked before a sign-out that would lose measurements: signing out clears the queue, and what
// the engine has not taken by then is gone. Resolves to whether to go on — at once, and without
// a word, when nothing waits.
//
// Drawn in the page rather than by `confirm()`: an Office task pane has none, and a browser
// popup is not a window every browser lets hold a native dialog. The two answers are real buttons; focus moves
// to the one that keeps everything (and Escape presses it), then back to where it came from.
/** @type {((answer: boolean) => void) | null} */
let closeLogoutConfirm = null;
function confirmLogout(count) {
    if (!(count > 0)) return Promise.resolve(true);
    // Asked again while the question is up: the first asking is answered "no".
    if (closeLogoutConfirm) closeLogoutConfirm(false);
    const box = $('logoutConfirm');
    return new Promise((resolve) => {
        closeLogoutConfirm = (answer) => {
            closeLogoutConfirm = null;
            box.hidden = true;
            $('logout').focus();
            resolve(answer);
        };
        $('logoutConfirmText').textContent = t('account.logoutPending', { count });
        $('logoutYes').onclick = () => closeLogoutConfirm && closeLogoutConfirm(true);
        $('logoutNo').onclick = () => closeLogoutConfirm && closeLogoutConfirm(false);
        box.onkeydown = (event) => {
            if (event.key === 'Escape' && closeLogoutConfirm) closeLogoutConfirm(false);
        };
        box.hidden = false;
        $('logoutNo').focus();
    });
}
