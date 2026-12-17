// The statement of the assignment a file answers: what the student is asked to write, readable
// from the editor it is written in. This module is the part of it that knows nothing of VS Code —
// a description turned into text, the shape the extension is handed, the page it shows and the
// name a handout is written under — so that all of it is exercised without an editor.
//
// The description is **HTML a teacher wrote**, which the engine sanitises — and which is not
// rendered anywhere for all that: the engine's address is the student's to change, and a
// sanitiser somewhere else is no reason to trust markup in an editor. It becomes text, shown in a
// read-only document.
//
// The converter is the one the extension and the Word add-in share (their `rules.js`), carried
// here as CommonJS, and the LibreOffice and JetBrains agents hold it in their own language: the
// same cases are in the five test suites, and a change in one is a change to carry to the others.

const { t, dateLocale } = require('./i18n.js');

// An RFC 3339 instant: `Date.parse` alone reads far more than that.
const INSTANT = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;

function instantMs(value) {
    if (typeof value !== 'string' || !INSTANT.test(value)) return null;
    const at = Date.parse(value);
    return Number.isFinite(at) ? at : null;
}

// How much of a description is read. Far above what the engine accepts: a bound, not a rule.
const STATEMENT_MAX_HTML = 200000;
// The longest title or handout name shown, and how many handouts are listed.
const STATEMENT_MAX_NAME = 300;
const STATEMENT_MAX_ATTACHMENTS = 20;
// The largest handout an agent downloads. Above what the engine lets a teacher attach, so that
// only an answer that is not a handout meets it.
const STATEMENT_MAX_BYTES = 20 * 1024 * 1024;
// An identifier as it goes into a path of the engine's API (the shape of `ENGINE_ID`).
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
        // The writing tools the teacher allowed for an exam (`examTools`).
        examTools: examTools(a),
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

// --- WHAT THE EDITOR SHOWS ---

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

// --- WHERE AN EXAM IS WRITTEN ---
// A teacher chooses the writing tools an exam may be written with (`exam.agents` of the
// assignment, in the engine's words for them). An exam whose rules were never set is written in
// the Certimens editor alone — what the engine itself reads then. A copy written with a tool
// that is not on the list is flagged on its report, so the student is told before, not after.
const AGENT_KIND = 'vscode';
const EXAM_KINDS = ['webapp', 'browser', 'word', 'libreoffice', 'vscode', 'jetbrains'];
const EXAM_DEFAULT_TOOLS = ['webapp'];
// The names the Certimens space gives these tools.
const EXAM_TOOL_NAMES = {
    webapp: 'tool.webapp', browser: 'tool.browser', word: 'tool.word',
    libreoffice: 'tool.libreoffice', vscode: 'tool.vscode', jetbrains: 'tool.jetbrains',
};

/**
 * The tools an exam may be written with, in a fixed order, from whatever the engine answered:
 * the kinds this agent knows of the list, and the editor alone when there is no list to read.
 * @param {unknown} assignment
 * @returns {string[]}
 */
function examTools(assignment) {
    const exam = assignment && typeof assignment === 'object' ? /** @type {Record<string, unknown>} */ (assignment).exam : null;
    const agents = exam && typeof exam === 'object' ? /** @type {Record<string, unknown>} */ (exam).agents : null;
    const known = Array.isArray(agents) ? EXAM_KINDS.filter((kind) => agents.includes(kind)) : [];
    return known.length ? known : EXAM_DEFAULT_TOOLS;
}

/** Whether the teacher allowed this editor for the exam. @param {string[]} tools */
function examHere(tools) {
    return tools.includes(AGENT_KIND);
}

/**
 * What a student is told of an exam before writing it in this editor: that it can be written
 * here and what is measured of it, or where it must be written and that writing here will be
 * flagged.
 * @param {string[]} tools
 */
function examNotice(tools) {
    if (examHere(tools)) return t('exam.here');
    if (tools.length === 1 && tools[0] === 'webapp') return t('exam.elsewhere');
    return t('exam.elsewhereTools', { tools: tools.map((kind) => t(EXAM_TOOL_NAMES[kind])).join(', ') });
}

// One handout, as a line: its name, and its size when the engine gave one.
function attachmentLabel(attachment) {
    return attachment.size === null ? attachment.name
        : t('statement.attachment', { name: attachment.name, size: formatSize(attachment.size) });
}

/**
 * The statement as the read-only document shows it: the title, what kind of work it is and when
 * it is due, then the description, then the handouts by name and size. An exam the teacher has
 * not started says so, and so does an assignment with nothing written and nothing attached —
 * never an empty page.
 * @param {ReturnType<typeof statementOf>} statement
 */
function statementPage(statement) {
    const facts = [
        statement.examMinutes ? t('statement.exam', { minutes: statement.examMinutes }) : null,
        statement.deadline ? t('statement.deadline', { date: formatDue(statement.deadline) }) : null,
    ].filter(Boolean).join(' · ');
    const exam = statement.examMinutes ? examNotice(statement.examTools) : '';
    const notice = statement.waiting ? t('statement.waiting')
        : statement.text || statement.attachments.length ? '' : t('statement.empty');
    const attachments = statement.attachments.length
        ? [t('statement.attachments'), ...statement.attachments.map((attachment) => `- ${attachmentLabel(attachment)}`)].join('\n')
        : '';
    const heading = [statement.title || t('statement.title'), facts].filter(Boolean).join('\n');
    return [heading, exam, notice, statement.text, attachments].filter(Boolean).join('\n\n') + '\n';
}

// What a handout may be for the editor to hand it to the system's viewer: the types the engine
// lets a teacher attach, and nothing else. The name comes from a server whose address the
// student may change, and "open with the default application" is how a system runs a program:
// an extension that is not a document's is never opened from here.
const HANDOUT_EXTENSIONS = new Set(['pdf', 'doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'csv', 'xls', 'xlsx', 'ods',
    'ppt', 'pptx', 'odp', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'zip']);
const HANDOUT_NAME_MAX = 120;

/**
 * The name a handout is written under before it is opened, or '' when it is not of a type this
 * agent opens. A name and nothing of a path: separators, what a file system reserves and
 * leading dots are taken out of it, and its extension is the last thing it keeps.
 * @param {unknown} name
 */
function handoutFileName(name) {
    if (typeof name !== 'string') return '';
    const flat = name.replace(/[\p{Cc}\\/:*?"<>|]/gu, '_').replace(/^[.\s]+/, '').trim();
    const dot = flat.lastIndexOf('.');
    const extension = dot > 0 ? flat.slice(dot + 1).toLowerCase() : '';
    if (!HANDOUT_EXTENSIONS.has(extension)) return '';
    return `${flat.slice(0, dot).slice(0, HANDOUT_NAME_MAX)}.${extension}`;
}

module.exports = {
    STATEMENT_ID, STATEMENT_MAX_HTML, STATEMENT_MAX_BYTES, HANDOUT_EXTENSIONS,
    statementText, statementOf, statementPage, attachmentLabel, formatSize, handoutFileName,
    examTools, examHere, examNotice,
};
