// The rules the extension's service worker and the Word task pane apply to what the engine
// answers, written once. Pure: no storage, no network, no host API — a value in, a value out —
// which is what lets one file serve a worker and a page. word/src/rules.js is a symbolic link to
// this file (`make check` holds it), and each agent loads it before its own engine client.
//
// The three other agents hold the same rules in their own language (docs/moteur.md); a change
// here is a change to carry to them.

// How many days before its end the token's expiry is announced to the student.
const TOKEN_EXPIRY_WARN_DAYS = 14;
// The longest a `Retry-After` is obeyed, and the shortest: the value comes from the network, and
// a queue told to wait a year would be a queue that never leaves.
const RETRY_AFTER_MAX_MS = 15 * 60 * 1000;
const RETRY_AFTER_MIN_MS = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// An RFC 3339 instant as milliseconds, or null. `Date.parse` alone takes far more than that —
// V8 reads "1.5" and "2026" as dates.
const INSTANT = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;

function instantMs(value) {
    if (typeof value !== 'string' || !INSTANT.test(value)) return null;
    const at = Date.parse(value);
    return Number.isFinite(at) ? at : null;
}

// The delay a `Retry-After` header asks for, in milliseconds from `now`: whole seconds, or an
// HTTP date (RFC 9110's one current form). Clamped to [1 s, RETRY_AFTER_MAX_MS]; anything else —
// no header, a header this context may not read, a fraction, a sentence — is null, and the
// caller falls back to the delay it has always used.
const HTTP_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

function retryAfterMs(headerValue, now = Date.now()) {
    if (typeof headerValue !== 'string') return null;
    const value = headerValue.trim();
    let ms;
    if (/^\d+$/.test(value)) ms = Number(value) * 1000;
    else if (HTTP_DATE.test(value) && Number.isFinite(Date.parse(value))) ms = Date.parse(value) - now;
    else return null;
    return Math.min(Math.max(ms, RETRY_AFTER_MIN_MS), RETRY_AFTER_MAX_MS);
}

// Whether an instant the engine asked us to wait until is still ahead. One further away than
// the clamp allows was not written by `retryAfterMs` on this clock — the clock was set back, or
// the storage holds something else — and is not waited for.
function stillWaiting(retryAt, now = Date.now()) {
    return Number.isFinite(retryAt) && retryAt > now && retryAt - now <= RETRY_AFTER_MAX_MS;
}

// When this agent's own token expires, as an ISO string, or '' when it does not (or does not
// say). `tokens` is the answer of GET /api/auth/tokens: `expires_at` is absent for a token
// without an end. Not a credential: a date.
function tokenExpiry(tokens, tokenId) {
    const own = tokenId && Array.isArray(tokens) ? tokens.find((entry) => entry && entry.id === tokenId) : null;
    const at = own ? instantMs(own.expires_at) : null;
    return at === null ? '' : new Date(at).toISOString();
}

// How many days are left before the token expires, when that is worth a warning: a whole number
// from 0 (today) to TOKEN_EXPIRY_WARN_DAYS, null otherwise. **Calendar days on the wall clock**,
// not twenty-four-hour spans: an expiry is a date, and "tomorrow" means the next day on the
// student's own calendar. Past its date the token is refused, and that refusal is what speaks.
function tokenDaysLeft(expiresAt, now = Date.now()) {
    const expires = instantMs(expiresAt);
    if (expires === null) return null;
    // Local midnight of each, laid on UTC so a daylight-saving day is still one day.
    const day = (ms) => {
        const date = new Date(ms);
        return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    };
    const days = Math.round((day(expires) - day(now)) / DAY_MS);
    return days >= 0 && days <= TOKEN_EXPIRY_WARN_DAYS ? days : null;
}

// The address the engine says to open, kept only if it is one a browser should follow.
//
// It is a string from a server whose address the student is free to change, and it ends up in an
// `href`: a `javascript:` there would run in a page holding `chrome.*` and the token. The CSP of
// an extension page refuses it today, which is a second lock and not a reason to leave the first
// one open — the add-in's task pane has no such CSP, and the VS Code agent hands this to
// `openExternal`, which gives an unknown scheme to the operating system.
//
// A refusal falls back to the engine's own device page: the pairing is still valid, only the
// shortcut is lost.
//
// And only on the engine's own origin: the student is about to sign in on the page this opens,
// from a button of ours, and an answer that names another host — or the same one over `http:` —
// would send them to sign in somewhere nobody chose. The five agents hold this rule.
function verificationUri(value, engineUrl) {
    try {
        const url = new URL(value);
        if (url.origin === new URL(engineUrl).origin) return url.href;
    } catch (_) { /* not an absolute URL at all */ }
    return engineUrl + '/device';
}

// A stored frame, `function@file.js:line:column` or `file.js:line:column` (`faultOf`): what a
// fault is kept as, and the only form one is sent from. Positions are bounded: a number of
// twenty digits is not a line of ours.
const STORED_FRAME = /^(?:([^@]*)@)?([^@:]+):(\d{1,9}):(\d{1,9})$/;

// --- THE STATEMENT OF AN ASSIGNMENT ---
//
// What a student is asked to write: the assignment's title, its deadline, its description and the
// names of its handouts, read from the engine so the statement can be shown where the copy is
// being written. The description is **HTML a teacher wrote**, which the engine sanitises — and
// which is not injected anywhere for all that: an agent's window is a privileged surface (an
// extension page, a task pane holding the token), the engine's address is the student's to
// change, and a sanitiser somewhere else is not a reason to trust markup here. It becomes text.
//
// The three other agents hold the same converter in their own language, and the same cases in
// their tests: a change here is a change to carry to them.

// How much of a description is read. Far above what the engine accepts: a bound, not a rule.
const STATEMENT_MAX_HTML = 200000;
// The longest title or handout name shown, and how many handouts are listed.
const STATEMENT_MAX_NAME = 300;
const STATEMENT_MAX_ATTACHMENTS = 20;
// The largest handout an agent downloads. Above what the engine lets a teacher attach, so that
// only an answer that is not a handout meets it.
const STATEMENT_MAX_BYTES = 20 * 1024 * 1024;
// An identifier as it goes into a path of the engine's API (the shape of `ENGINE_ID`).
// An agent kind, as the engine writes one (`webapp`, `vscode`…).
const STATEMENT_KIND = /^[a-z]{1,24}$/;
const STATEMENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

// The tags that end a paragraph (a blank line), and those that only end a line.
const STATEMENT_PARAGRAPH = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'ul', 'ol',
    'table', 'hr', 'section', 'article', 'figure', 'dl']);
const STATEMENT_LINE = new Set(['div', 'tr', 'dt', 'dd', 'figcaption', 'header', 'footer']);
// What a browser never shows of a document: dropped with everything it holds.
const STATEMENT_HIDDEN = new Set(['script', 'style', 'head', 'title', 'template']);
const STATEMENT_TAG = /(\/?)([a-zA-Z][a-zA-Z0-9]*)/y;
const STATEMENT_HREF = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const STATEMENT_ENTITY = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos|nbsp));/g;
// The white space of HTML, which is not Unicode's: a no-break space is a character of the text.
const STATEMENT_SPACES = /[ \t\n\r\f\v]+/g;
const STATEMENT_BLANK = /^[ \t\n\r\f\v]*$/;
// Control characters, and the marks that reverse the direction of a line: they say nothing to a
// reader, and some rewrite what is read.
const STATEMENT_UNSEEN = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;
const STATEMENT_NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

// A description as text. Paragraphs, headings and lists are set apart by a blank line, `<br>` and
// the other blocks by a line break, a list item is a line that starts with a dash, a table cell
// ends with a tab; a link keeps its address in brackets when its label does not already say it;
// every other tag is dropped and its text kept; what a browser would not display (a script, a
// style) goes with its content. Entities are decoded last, and once: `&lt;b&gt;` reads `<b>`,
// as text.
//
// A block asks for line breaks and the next text writes them: two blocks that end and one that
// opens are still one blank line, and an item an editor wrapped in a paragraph is still one line.
//
// One pass, and no expression that could be made to rescan: the input is a server's.
function statementText(html) {
    if (typeof html !== 'string') return '';
    const source = html.slice(0, STATEMENT_MAX_HTML).replace(STATEMENT_SPACES, ' ');
    let out = '';
    // The line breaks owed before the next text, and whether that text opens a list item.
    let breaks = 0;
    let bullet = false;
    // How many list items are open: inside one, a paragraph is a line.
    let items = 0;
    let hidden = '';
    /** @type {{ href: string, at: number } | null} */
    let link = null;
    const text = (piece) => {
        if (hidden || !piece) return;
        if (STATEMENT_BLANK.test(piece)) {
            if (!breaks) out += piece;
            return;
        }
        if (out) out += '\n'.repeat(breaks);
        if (bullet) out += '- ';
        breaks = 0;
        bullet = false;
        out += piece;
    };
    let at = 0;
    let close = -1;
    for (;;) {
        const open = source.indexOf('<', at);
        if (open === -1) break;
        if (close < open) close = source.indexOf('>', open + 1);
        // Nothing can close a tag any more: what is left is text.
        if (close === -1) break;
        STATEMENT_TAG.lastIndex = open + 1;
        const tag = STATEMENT_TAG.exec(source);
        if (!tag && source[open + 1] !== '!') {
            // A `<` that opens nothing is a character.
            text(source.slice(at, open + 1));
            at = open + 1;
            continue;
        }
        text(source.slice(at, open));
        at = close + 1;
        if (!tag) continue; // a comment, a doctype
        const closing = tag[1] === '/';
        const name = tag[2].toLowerCase();
        if (hidden) {
            if (closing && name === hidden) hidden = '';
        } else if (STATEMENT_HIDDEN.has(name)) {
            if (!closing) hidden = name;
        } else if (name === 'br') {
            out += '\n';
        } else if (name === 'li') {
            items = Math.max(0, items + (closing ? -1 : 1));
            breaks = Math.max(breaks, 1);
            bullet = !closing;
        } else if (name === 'td' || name === 'th') {
            if (closing) out += '\t';
        } else if (STATEMENT_PARAGRAPH.has(name)) {
            breaks = Math.max(breaks, items > 0 ? 1 : 2);
        } else if (STATEMENT_LINE.has(name)) {
            breaks = Math.max(breaks, 1);
        } else if (name === 'a') {
            if (closing) {
                if (link && !out.slice(link.at).includes(link.href)) out += ` (${link.href})`;
                link = null;
            } else {
                const href = STATEMENT_HREF.exec(source.slice(open, close));
                const address = href ? (href[1] ?? href[2]).trim() : '';
                link = /^https?:\/\//i.test(address) ? { href: address, at: out.length } : null;
            }
        }
    }
    text(source.slice(at));
    return out
        .replace(STATEMENT_ENTITY, (whole, decimal, hex, named) => {
            if (named) return STATEMENT_NAMED[named];
            const point = decimal ? Number(decimal) : parseInt(hex, 16);
            const valid = point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff);
            return valid ? String.fromCodePoint(point) : whole;
        })
        .replace(STATEMENT_UNSEEN, (char) => (char === '\n' || char === '\t' ? char : ''))
        .split('\n').map((line) => line.replace(/^[ \t\u00a0]+|[ \t\u00a0]+$/g, '')).join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/^\n+|\n+$/g, '');
}

// A name the engine gave, as one line of bounded length.
function statementName(value) {
    if (typeof value !== 'string') return '';
    return value.replace(STATEMENT_UNSEEN, ' ').trim().slice(0, STATEMENT_MAX_NAME);
}

// What a window shows of an assignment, from `GET /api/assignments/:id` and the list of its
// handouts. Every field is checked for shape and none is passed on as it came: the page that
// draws this is handed text, a date, numbers and identifiers, and nothing else of the answer.
//
// `waiting`: a timed exam the teacher has not started — the engine then gives neither the
// description nor the handouts, and the window says so rather than showing an empty statement.
function statementOf(assignment, attachments) {
    const a = assignment && typeof assignment === 'object' ? assignment : {};
    const at = instantMs(a.deadline);
    return {
        title: statementName(a.title),
        deadline: at === null ? '' : new Date(at).toISOString(),
        examMinutes: Number.isInteger(a.exam_minutes) && a.exam_minutes > 0 ? a.exam_minutes : null,
        // The writing tools the teacher allowed for an exam, as the engine names them: words
        // only, for the window to read against its own list (`examTools`, ui.js). Null when the
        // answer carries none — an exam set before the rules existed.
        examAgents: a.exam && typeof a.exam === 'object' && Array.isArray(a.exam.agents)
            ? a.exam.agents.filter((kind) => typeof kind === 'string' && STATEMENT_KIND.test(kind)).slice(0, STATEMENT_MAX_ATTACHMENTS)
            : null,
        waiting: a.exam_waiting === true,
        text: statementText(a.description),
        attachments: (Array.isArray(attachments) ? attachments : [])
            .filter((entry) => entry && typeof entry === 'object' && STATEMENT_ID.test(String(entry.id || '')) && statementName(entry.name))
            .slice(0, STATEMENT_MAX_ATTACHMENTS)
            .map((entry) => ({
                id: String(entry.id),
                name: statementName(entry.name),
                size: Number.isFinite(entry.size) && entry.size >= 0 ? entry.size : null,
            })),
    };
}
