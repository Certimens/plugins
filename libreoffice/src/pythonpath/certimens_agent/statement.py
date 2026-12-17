"""The statement of the assignment a document answers: what the student is asked to write,
readable from Writer.

This module knows nothing of UNO nor of the network — a description turned into text, the shape
the window is handed, the page it shows and the name a handout is written under — so that all of
it is exercised without LibreOffice.

The description is **HTML a teacher wrote**, which the engine sanitises — and which is not
rendered anywhere for all that: the engine's address is the student's to change, and a sanitiser
somewhere else is no reason to trust markup here. It becomes text, shown in a read-only field.

The converter is the one the four other agents hold in their own language (`rules.js` for the
extension and the Word add-in, `statement.js` for VS Code, `Statement.kt` for JetBrains), and the
same cases are in the five test suites: a change here is a change to carry to them.
"""

import re

from .i18n import language, t

# How much of a description is read. Far above what the engine accepts: a bound, not a rule.
STATEMENT_MAX_HTML = 200000
# The longest title or handout name shown, and how many handouts are listed.
STATEMENT_MAX_NAME = 300
STATEMENT_MAX_ATTACHMENTS = 20
# The largest handout an agent downloads. Above what the engine lets a teacher attach, so that
# only an answer that is not a handout meets it.
STATEMENT_MAX_BYTES = 20 * 1024 * 1024
# An identifier as it goes into a path of the engine's API (the shape of `ENGINE_ID`).
STATEMENT_ID = re.compile(r'^[A-Za-z0-9_-]{1,64}$')

# The tags that end a paragraph (a blank line), and those that only end a line.
PARAGRAPH = frozenset(('p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'ul', 'ol',
                       'table', 'hr', 'section', 'article', 'figure', 'dl'))
LINE = frozenset(('div', 'tr', 'dt', 'dd', 'figcaption', 'header', 'footer'))
# What a browser never shows of a document: dropped with everything it holds.
HIDDEN = frozenset(('script', 'style', 'head', 'title', 'template'))
TAG = re.compile(r'(/?)([a-zA-Z][a-zA-Z0-9]*)')
HREF = re.compile(r'''\shref\s*=\s*(?:"([^"]*)"|'([^']*)')''', re.IGNORECASE)
HTTP = re.compile(r'^https?://', re.IGNORECASE)
ENTITY = re.compile(r'&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos|nbsp));')
NAMED = {'amp': '&', 'lt': '<', 'gt': '>', 'quot': '"', 'apos': "'", 'nbsp': '\u00a0'}
# The white space of HTML, which is not Unicode's: a no-break space is a character of the text.
SPACES = re.compile(r'[ \t\n\r\f\v]+')
BLANK = re.compile(r'^[ \t\n\r\f\v]*$')
# Control characters, and the marks that reverse the direction of a line: they say nothing to a
# reader, and some rewrite what is read.
UNSEEN = re.compile('[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]')
LINE_EDGES = ' \t\u00a0'


def _entity(found):
    decimal, hexadecimal, named = found.groups()
    if named:
        return NAMED[named]
    point = int(decimal) if decimal else int(hexadecimal, 16)
    if 0 < point <= 0x10ffff and not 0xd800 <= point <= 0xdfff:
        return chr(point)
    return found.group(0)


def statement_text(html):
    """A description as text.

    Paragraphs, headings and lists are set apart by a blank line, `<br>` and the other blocks by
    a line break, a list item is a line that starts with a dash, a table cell ends with a tab; a
    link keeps its address in brackets when its label does not already say it; every other tag
    is dropped and its text kept; what a browser would not display (a script, a style) goes with
    its content. Entities are decoded last, and once: `&lt;b&gt;` reads `<b>`, as text.

    A block asks for line breaks and the next text writes them: two blocks that end and one that
    opens are still one blank line, and an item an editor wrapped in a paragraph is still one
    line.

    One pass, and no expression that could be made to rescan: the input is a server's.
    """
    if not isinstance(html, str):
        return ''
    source = SPACES.sub(' ', html[:STATEMENT_MAX_HTML])
    out = []
    # The line breaks owed before the next text, whether that text opens a list item, how many
    # list items are open (inside one, a paragraph is a line), the tag whose content is being
    # dropped, and the link being read: its address, and the piece of `out` its label starts at.
    state = {'breaks': 0, 'bullet': False, 'items': 0, 'hidden': '', 'link': None, 'length': 0}

    def write(piece):
        out.append(piece)
        state['length'] += len(piece)

    def text(piece):
        if state['hidden'] or not piece:
            return
        if BLANK.match(piece):
            if not state['breaks']:
                write(piece)
            return
        if state['length']:
            write('\n' * state['breaks'])
        if state['bullet']:
            write('- ')
        state['breaks'] = 0
        state['bullet'] = False
        write(piece)

    at = 0
    close = -1
    while True:
        opening = source.find('<', at)
        if opening == -1:
            break
        if close < opening:
            close = source.find('>', opening + 1)
        # Nothing can close a tag any more: what is left is text.
        if close == -1:
            break
        tag = TAG.match(source, opening + 1)
        if not tag and source[opening + 1] != '!':
            # A `<` that opens nothing is a character.
            text(source[at:opening + 1])
            at = opening + 1
            continue
        text(source[at:opening])
        at = close + 1
        if not tag:
            continue  # a comment, a doctype
        closing = tag.group(1) == '/'
        name = tag.group(2).lower()
        if state['hidden']:
            if closing and name == state['hidden']:
                state['hidden'] = ''
        elif name in HIDDEN:
            if not closing:
                state['hidden'] = name
        elif name == 'br':
            write('\n')
        elif name == 'li':
            state['items'] = max(0, state['items'] + (-1 if closing else 1))
            state['breaks'] = max(state['breaks'], 1)
            state['bullet'] = not closing
        elif name in ('td', 'th'):
            if closing:
                write('\t')
        elif name in PARAGRAPH:
            state['breaks'] = max(state['breaks'], 1 if state['items'] > 0 else 2)
        elif name in LINE:
            state['breaks'] = max(state['breaks'], 1)
        elif name == 'a':
            if closing:
                link = state['link']
                if link and link[0] not in ''.join(out[link[1]:]):
                    write(' (%s)' % link[0])
                state['link'] = None
            else:
                href = HREF.search(source, opening, close)
                address = (href.group(1) if href.group(1) is not None else href.group(2)).strip() if href else ''
                state['link'] = (address, len(out)) if HTTP.match(address) else None
    text(source[at:])
    decoded = ENTITY.sub(_entity, ''.join(out))
    decoded = UNSEEN.sub(lambda found: found.group(0) if found.group(0) in '\n\t' else '', decoded)
    lines = [line.strip(LINE_EDGES) for line in decoded.split('\n')]
    return re.sub(r'\n{3,}', '\n\n', '\n'.join(lines)).strip('\n')


def statement_name(value):
    """A name the engine gave, as one line of bounded length."""
    if not isinstance(value, str):
        return ''
    return UNSEEN.sub(' ', value).strip()[:STATEMENT_MAX_NAME]


def valid_statement_id(value):
    return isinstance(value, str) and STATEMENT_ID.match(value) is not None


def statement_of(assignment, attachments, read_instant):
    """What the window shows of an assignment, from `GET /api/assignments/:id` and the list of
    its handouts. Every field is checked for shape and none is passed on as it came.

    `waiting`: a timed exam the teacher has not started — the engine then gives neither the
    description nor the handouts, and the window says so rather than showing an empty statement.
    `read_instant` is the engine client's reader of an RFC 3339 instant: `deadline` is an aware
    datetime, or None.
    """
    a = assignment if isinstance(assignment, dict) else {}
    minutes = a.get('exam_minutes')
    listed = []
    for entry in attachments if isinstance(attachments, list) else []:
        if not isinstance(entry, dict) or not valid_statement_id(entry.get('id')):
            continue
        name = statement_name(entry.get('name'))
        if not name:
            continue
        size = entry.get('size')
        sized = isinstance(size, (int, float)) and not isinstance(size, bool) and size >= 0
        listed.append({'id': entry['id'], 'name': name, 'size': int(size) if sized else None})
    return {
        'title': statement_name(a.get('title')),
        'deadline': read_instant(a.get('deadline')),
        'examMinutes': minutes if isinstance(minutes, int) and not isinstance(minutes, bool) and minutes > 0 else None,
        # The writing tools the teacher allowed for an exam (`exam_tools`).
        'examTools': exam_tools(a),
        'waiting': a.get('exam_waiting') is True,
        'text': statement_text(a.get('description')),
        'attachments': listed[:STATEMENT_MAX_ATTACHMENTS],
    }


# --- WHERE AN EXAM IS WRITTEN ---
# A teacher chooses the writing tools an exam may be written with (`exam.agents` of the
# assignment, in the engine's words for them). An exam whose rules were never set is written in
# the Certimens editor alone — what the engine itself reads then. A copy written with a tool
# that is not on the list is flagged on its report, so the student is told before, not after.
EXAM_AGENT_KIND = 'libreoffice'
EXAM_KINDS = ('webapp', 'browser', 'word', 'libreoffice', 'vscode', 'jetbrains')
EXAM_DEFAULT_TOOLS = ['webapp']


def exam_tools(assignment):
    """The tools an exam may be written with, in a fixed order, from whatever the engine
    answered: the kinds this agent knows of the list, and the editor alone when there is no
    list to read."""
    exam = assignment.get('exam') if isinstance(assignment, dict) else None
    agents = exam.get('agents') if isinstance(exam, dict) else None
    known = [kind for kind in EXAM_KINDS if kind in agents] if isinstance(agents, list) else []
    return known or list(EXAM_DEFAULT_TOOLS)


def exam_here(tools):
    """Whether the teacher allowed Writer for the exam."""
    return EXAM_AGENT_KIND in tools


def tool_name(kind):
    """The name the Certimens space gives a writing tool. Each key written out in full: the
    dictionary's test looks for them."""
    return {'webapp': t('tool.webapp'), 'browser': t('tool.browser'), 'word': t('tool.word'),
            'libreoffice': t('tool.libreoffice'), 'vscode': t('tool.vscode'), 'jetbrains': t('tool.jetbrains')}[kind]


def exam_notice(tools):
    """What a student is told of an exam before writing it in Writer: that it can be written
    here and what is measured of it, or where it must be written and that writing here will be
    flagged."""
    if exam_here(tools):
        return t('exam.here')
    if tools == ['webapp']:
        return t('exam.elsewhere')
    return t('exam.elsewhereTools', tools=', '.join(tool_name(kind) for kind in tools))


def _number(value, digits):
    """A number as the interface's language writes it: "1,5" in French, "1.5" in English."""
    # Halves go up, as the other agents' formatters have it: Python's own go to the even digit.
    scale = 10 ** digits
    rounded = int(value * scale + 0.5) / scale
    text = ('%.*f' % (digits, rounded)).rstrip('0').rstrip('.') if digits else '%d' % rounded
    return text.replace('.', ',') if language() == 'fr' else text


def format_size(size):
    """A size in the units the Certimens space uses: "1,5 Mio"."""
    if size < 1024:
        return t('size.b', n=_number(size, 0))
    if size < 1024 * 1024:
        return t('size.kib', n=_number(size / 1024, 0))
    return t('size.mib', n=_number(size / (1024 * 1024), 1))


def attachment_label(attachment):
    """One handout, as a line: its name, and its size when the engine gave one."""
    if attachment['size'] is None:
        return attachment['name']
    return t('statement.attachment', name=attachment['name'], size=format_size(attachment['size']))


def statement_notice(statement):
    """What there is to say when there is nothing to read, or '': the exam has not started, or
    the teacher wrote nothing and attached nothing."""
    if statement['waiting']:
        return t('statement.waiting')
    return '' if statement['text'] or statement['attachments'] else t('statement.empty')


def statement_page(statement):
    """The statement as the read-only field shows it: the title, what kind of work it is and
    when it is due, then the description — never an empty page. The handouts have a list of
    their own in the window."""
    facts = []
    if statement['examMinutes']:
        facts.append(t('statement.exam', minutes=statement['examMinutes']))
    if statement['deadline']:
        due = statement['deadline'].astimezone().strftime(t('statement.dateFormat'))
        facts.append(t('statement.deadline', date=due))
    heading = [statement['title'] or t('statement.title')]
    if facts:
        heading.append(' · '.join(facts))
    exam = exam_notice(statement['examTools']) if statement['examMinutes'] else ''
    parts = ['\n'.join(heading), exam, statement_notice(statement), statement['text']]
    return '\n\n'.join(part for part in parts if part)


# What a handout may be for Writer to hand it to the system's viewer: the types the engine lets a
# teacher attach, and nothing else. The name comes from a server whose address the student may
# change, and "open with the default application" is how a system runs a program: an extension
# that is not a document's is never opened from here.
HANDOUT_EXTENSIONS = frozenset(('pdf', 'doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'csv', 'xls', 'xlsx', 'ods',
                                'ppt', 'pptx', 'odp', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'zip'))
HANDOUT_NAME_MAX = 120
UNSAFE_IN_A_NAME = re.compile('[\x00-\x1f\x7f-\x9f\\\\/:*?"<>|]')


def handout_file_name(name):
    """The name a handout is written under before it is opened, or '' when it is not of a type
    this agent opens. A name and nothing of a path: separators, what a file system reserves and
    leading dots are taken out of it, and its extension is the last thing it keeps."""
    if not isinstance(name, str):
        return ''
    flat = UNSAFE_IN_A_NAME.sub('_', name).lstrip('. \t\u00a0').strip()
    stem, dot, extension = flat.rpartition('.')
    if not dot or not stem or extension.lower() not in HANDOUT_EXTENSIONS:
        return ''
    return '%s.%s' % (stem[:HANDOUT_NAME_MAX], extension.lower())
