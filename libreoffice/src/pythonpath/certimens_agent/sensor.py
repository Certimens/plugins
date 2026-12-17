"""Writing sensor inside LibreOffice Writer (the equivalent of browser/content.js).

LibreOffice lets an extension listen to a document's keyboard and mouse
(XUserInputInterception): the definitions are therefore exactly those of the browser extension,
flight times included. Each key is translated into a category (erase, navigation…) for
measure.py, then forgotten — the character it writes and the text it is about to take out are
handed over with it, for the one count that compares them (measure.py, "Rewritten matter"), and
kept by nobody here. Pastes are seen whatever their origin (shortcut, menu,
right-click) by intercepting the .uno:Paste* commands, and copies the same way, so that a text
sent to a corrector and pasted back is recognised as the student's own. Leaving LibreOffice (another application)
counts as leaving the document; switching to a LibreOffice dialog does not.
"""

import os
import re
import threading
import time
import urllib.parse
import uuid

import uno
import unohelper
from com.sun.star.awt import XKeyHandler, XMouseClickHandler, XTopWindowListener
from com.sun.star.beans import StringPair
from com.sun.star.document import XDocumentEventListener
from com.sun.star.frame import XDispatch, XDispatchProviderInterceptor

from . import measure as m
from .engine import HttpError, valid_engine_id
from .i18n import t
from .log import warn

DOCUMENT_ID_PROPERTY = 'CertimensDocumentId'
# Where the file names the engine document it feeds. Written once that document exists, read
# when the file is opened: the same .odt or .docx opened in Word, or on another machine, goes
# on filling the record it already has instead of opening a second one beside it. It is the
# only thing about the engine that ever travels inside a student's file, and it is read back
# as what it is — a value anyone who held the file could have written (see `_resume_engine_document`).
ENGINE_DOCUMENT_PROPERTY = 'CertimensEngineDocument'
# The shape this agent mints, and the only shape it adopts back out of a file.
MINTED_ID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
VOLUME_REFRESH_S = 5
# How many keys are followed from press to release at once: ten fingers. Past that, the oldest
# is one whose release was missed.
HELD_KEYS_MAX = 10
AUTOREPEAT_MAX_S = 0.05     # X11 sends release/press during repeat: same key < 50 ms
HELD_STALE_S = 2.0          # a key believed held that long has had its release missed
PASTE_COMMANDS = {'.uno:Paste', '.uno:PasteUnformatted', '.uno:PasteSpecial', '.uno:ClipboardFormatItems'}
# What leaves the document for a corrector. Cut is both: the deletion is counted by the key
# handler (Ctrl+X), the text that leaves is remembered here.
COPY_COMMANDS = {'.uno:Copy', '.uno:Cut'}
# What changes the text without a key being typed, wherever it is asked from — the menu and the
# toolbar have no key for the handler to see: whatever follows replaces nothing by hand.
UNDO_COMMANDS = {'.uno:Undo', '.uno:Redo'}
OPEN_COMMAND = 'service:fr.certimens.Agent?open'
# How many paragraphs may follow the caret's own, blank, and the caret still be at the end of the
# text: a document ends on a paragraph of its own, and often on two or three left empty. This is
# also what bounds what is read to say so — a few paragraphs, never the document.
END_PARAGRAPHS = 3
INFOBAR_ID = 'certimens'


def _key(name):
    return uno.getConstantByName('com.sun.star.awt.Key.' + name)


ERASE_KEYS = {_key('BACKSPACE'), _key('DELETE')}
DELETE_KEY = _key('DELETE')     # takes out what follows the caret, where Backspace takes what precedes it
CUT_KEY = _key('X')
RETURN_KEY = _key('RETURN')
NAV_KEYS = {_key(n) for n in ('LEFT', 'RIGHT', 'UP', 'DOWN', 'HOME', 'END', 'PAGEUP', 'PAGEDOWN')}
# The navigation keys that cross a line or a page in one press, where an arrow nudges by one.
JUMP_KEYS = {_key(n) for n in ('HOME', 'END', 'PAGEUP', 'PAGEDOWN')}
# 'a' is Ctrl+A (select all), which the measure needs to know a selection now spans the document.
SHORTCUT_LETTERS = {_key(c.upper()): c for c in 'asxz'}
# What pastes from the keyboard. MOD1 **is** Cmd on macOS, so a student on a Mac is covered by
# the same test — naming the shortcut on one side only would make them a student who never
# pastes. Shift is deliberately not excluded: Ctrl/Cmd+Shift+V is "paste without formatting",
# which is a paste. Shift+Insert is the third one, which Windows and Linux still honour and which
# Mac keyboards do not have. All of them are dispatched as `.uno:Paste`, so `on_paste` below sees
# them and weighs what they posted; the key itself is therefore not a keystroke of its own
# (`measure.PASTE`).
PASTE_KEY = _key('V')
INSERT_KEY = _key('INSERT')
MOD1 = uno.getConstantByName('com.sun.star.awt.KeyModifier.MOD1')  # Ctrl, or Cmd on macOS
# Alt, or Option on macOS: with an arrow it crosses a word, which makes the move a jump. It is
# read for navigation only — Writer's word erase is Ctrl/Cmd+Backspace, so Alt says nothing there.
MOD2 = uno.getConstantByName('com.sun.star.awt.KeyModifier.MOD2')
# Shift, needed to tell a selection being extended from a plain cursor move.
SHIFT = uno.getConstantByName('com.sun.star.awt.KeyModifier.SHIFT')


def key_char(event):
    """The character a key event carries, '' when it carries none.

    PyUNO surfaces a UNO char as a uno.Char (a .value attribute), not as a str, so reading it
    directly would raise AttributeError and lose the keystroke.
    """
    raw = getattr(event.KeyChar, 'value', event.KeyChar)
    return raw if isinstance(raw, str) else ''


def typed_char(event):
    """The character a key writes into the text, '' when it writes none that is counted: a
    control character — Escape, Enter, whose paragraph break no count here includes — or no
    character at all."""
    char = key_char(event)
    return char if char == '\t' or (char >= ' ' and char != '\x7f') else ''


def is_writer(component):
    try:
        return component.supportsService('com.sun.star.text.TextDocument')
    except Exception:
        return False


def minted_here(value):
    """Whether a stored identity has the shape this agent itself produces.

    The property travels inside the document, so whatever it holds was put there by whoever
    produced or last held the file — an attacker who sent it, a tool that wrote it, or nobody at
    all. A value this agent could not have minted is a value this agent did not write, and
    adopting it has only ever caused harm: a string of another shape resolves to somebody else's
    engine document, and one that is empty, false or not a string at all becomes an identity
    that can never be used and can never be replaced, so every window for that document is
    discarded in silence for the life of the file.
    """
    return isinstance(value, str) and MINTED_ID.fullmatch(value) is not None


def read_property(doc, name):
    """A custom property of the document, None when it carries none by that name."""
    props = doc.getDocumentProperties().getUserDefinedProperties()
    if props.getPropertySetInfo().hasPropertyByName(name):
        return props.getPropertyValue(name)
    return None


def write_property(doc, name, value):
    """Writes a custom property, over whatever it held — including a value of another type,
    which cannot be assigned and has to be removed first."""
    props = doc.getDocumentProperties().getUserDefinedProperties()
    if props.getPropertySetInfo().hasPropertyByName(name):
        try:
            props.setPropertyValue(name, value)
            return
        except Exception:  # the stored property has another value type
            props.removeProperty(name)
    props.addProperty(name, 0, value)


def mint_document_id(doc):
    """Writes a fresh identity into the document, over whatever the property held."""
    value = str(uuid.uuid4())
    write_property(doc, DOCUMENT_ID_PROPERTY, value)
    return value


def document_id(doc, create):
    """Stable identifier of the document, stored in its custom properties (it follows the
    file, .odt as well as .docx). Created on the first keystroke, or when the engine document is
    created. A stored value this agent could not have minted is not ours, and is replaced."""
    stored = read_property(doc, DOCUMENT_ID_PROPERTY)
    if minted_here(stored):
        return stored
    if not create:
        return None
    return mint_document_id(doc)


def engine_document(doc):
    """The engine document this file names, '' when it names none this agent could use.

    The value is checked for shape here, at the one place it enters the agent, rather than
    where it is about to be interpolated into a path: it is read out of a file, and a file is
    the one input nobody else has checked.
    """
    stored = read_property(doc, ENGINE_DOCUMENT_PROPERTY)
    return stored if valid_engine_id(stored) else ''


def write_engine_document(doc, engine_id):
    write_property(doc, ENGINE_DOCUMENT_PROPERTY, engine_id)


def document_source(doc):
    """The file the document was read from, or an empty string while it has never been saved."""
    try:
        return doc.getURL() or ''
    except Exception:  # a document the bridge no longer answers for
        return ''


def document_name(doc):
    """File name without extension, or the window title ("Sans nom 1") if it has not been
    saved yet."""
    url = doc.getURL()
    if url:
        name = os.path.splitext(urllib.parse.unquote(url.rstrip('/').rsplit('/', 1)[-1]))[0]
        if name:
            return name
    try:
        return doc.getTitle() or 'Document LibreOffice'
    except Exception:
        return 'Document LibreOffice'


def clipboard_text(ctx):
    """Clipboard text (for the size of a paste), '' if there is none."""
    try:
        clip = ctx.ServiceManager.createInstanceWithContext('com.sun.star.datatransfer.clipboard.SystemClipboard', ctx)
        contents = clip.getContents()
        for flavor in contents.getTransferDataFlavors():
            if flavor.MimeType.startswith('text/plain') and 'utf-16' in flavor.MimeType.lower():
                data = contents.getTransferData(flavor)
                return data if isinstance(data, str) else ''
    except Exception:
        pass
    return ''


def document_text(doc):
    """The body text of the document without its paragraph and line breaks, None when it cannot
    be read. It is read for one thing — to say where it differs from the reading before it, in
    three lengths — and is never kept longer than that, nor written or sent anywhere."""
    try:
        return doc.getText().getString().replace('\r', '').replace('\n', '')
    except Exception:  # a document the bridge no longer answers for
        return None


def caret_at_end(doc, controller):
    """Whether the caret of this view is at the end of the text: collapsed, in the body of the
    document, with nothing but blank space after it — trailing spaces, and up to END_PARAGRAPHS
    empty paragraphs, which is how a document ends more often than not.

    Asked once per move, at the event after it (see DocumentSensor._settle_move), and cheap: the
    exact end is one comparison of two ranges; short of it, what is read is the rest of the
    caret's paragraph and at most END_PARAGRAPHS paragraphs after it, never the document.

    The view cursor is not always in the body: a table cell, a footnote, a frame, a header each
    have a text of their own, and the answer there is "not at the end" — as it is for a table
    after the caret, which is content however blank its cells, and for anything UNO refuses to
    answer. Never an exception: this runs inside a key handler.
    """
    try:
        caret = controller.getViewCursor()
        if not caret.isCollapsed():
            return False            # a selection, made by Shift or by dragging the mouse
        body = doc.getText()
        if caret.getText() != body:
            return False            # a table cell, a footnote, a frame, a header
        end = body.getEnd()
        # 1: the caret ends before the end of the text, 0: at it. Writer raises for a range
        # that is not in the body, which the test above has already turned away.
        order = body.compareRegionEnds(caret, end)
        if order <= 0:
            return order == 0
        cursor = body.createTextCursorByRange(caret)
        cursor.gotoEndOfParagraph(True)
        if cursor.getString().strip():
            return False
        cursor.collapseToEnd()
        if body.compareRegionEnds(cursor, end) == 0:
            return True
        # What follows the caret's paragraph, paragraph by paragraph — a table is an element of
        # its own here, where moving a cursor from paragraph to paragraph would step over it.
        # The range starts at the end of the caret's own paragraph, which comes first.
        cursor.gotoEnd(True)
        elements = cursor.createEnumeration()
        elements.nextElement()
        for _ in range(END_PARAGRAPHS):
            if not elements.hasMoreElements():
                return True
            element = elements.nextElement()
            if not element.supportsService('com.sun.star.text.Paragraph') or element.getString().strip():
                return False
        return not elements.hasMoreElements()
    except Exception:  # a view being closed, a bridge that no longer answers
        return False


def selected_text(controller):
    """The text the selection of this view holds, read as a key is about to replace or delete
    it: '' when the caret is collapsed, None when it cannot be read, measure.TOO_LONG when it is
    longer than what a pending erasure may hold.

    Bounded like everything read in a key handler: the length is settled by walking a cursor
    REWRITE_MAX_CHARS characters from where the selection starts and comparing where the two
    end, and the string is only asked for when it is that short. A selection of the whole
    dissertation typed over costs that walk, never its text.
    """
    try:
        caret = controller.getViewCursor()
        if caret.isCollapsed():
            return ''
        text = caret.getText()
        probe = text.createTextCursorByRange(caret.getStart())
        probe.goRight(m.REWRITE_MAX_CHARS + 1, True)
        # 1: the probe ends before the selection does.
        if text.compareRegionEnds(probe, caret.getEnd()) > 0:
            return m.TOO_LONG
        return caret.getString()
    except Exception:  # a selection that is not text, a view being closed
        return None


def in_text(controller):
    """Whether a key this view hands over is typed where the document has text: its body, a
    table, a frame, a note. False for the two places Writer gives the same view's keyboard to
    something that is not its text — a comment in the margin, and an object edited in place (a
    chart, a formula): `make test-host` shows both reach the key handler like any letter, and
    neither writes a character Writer counts.

    Read from what the view says is selected, which is the one thing that tells them apart
    (measured in Writer 7.4): text ranges wherever a caret is in text, an embedded object while
    one is selected or edited, and nothing at all while a comment has the keyboard. The font
    size of the toolbar, Find and Replace, an object's alternative text and a chart's data table
    need no such test: Writer never hands their keys over.

    True when it cannot be read — a view being closed, a double in a test: a reading nobody
    could take never removes a measurement.
    """
    if controller is None:
        return True
    try:
        selection = controller.getSelection()
        if selection is None:
            return False
        return not selection.supportsService('com.sun.star.text.TextEmbeddedObject')
    except Exception:
        return True


def erased_text(controller, forward):
    """The character Backspace (or Delete, `forward`) is about to take out at the caret of this
    view — '' when there is nothing there to take, None when it cannot be read. Writer hands the
    key over before acting on it, so the character is still there; it is all that is read.
    """
    try:
        caret = controller.getViewCursor()
        cursor = caret.getText().createTextCursorByRange(caret)
        moved = cursor.goRight(1, True) if forward else cursor.goLeft(1, True)
        return cursor.getString() if moved else ''
    except Exception:  # a caret that is not in a text, a view being closed
        return None


def paragraph_side(controller, forward):
    """The text between the caret of this view and the start of its paragraph — or its end,
    `forward` — None when it cannot be read.

    This is how a word erased at once is read. Where Ctrl/Cmd+Backspace stops is Writer's own
    rule — a word, or only the punctuation after it — and no cursor of the API follows it
    (make test-host shows them disagree). So the side of the paragraph the key eats into is read
    before the key and again at the next event: what is missing is what went. A paragraph, twice,
    for a by-word erase; never for an ordinary key, and never the document.
    """
    try:
        caret = controller.getViewCursor()
        cursor = caret.getText().createTextCursorByRange(caret)
        if forward:
            cursor.gotoEndOfParagraph(True)
        else:
            cursor.gotoStartOfParagraph(True)
        return cursor.getString()
    except Exception:  # a caret that is not in a text, a view being closed
        return None


def selection_text(doc):
    """The text of the current selection, '' when there is none or when it is not text (an image,
    a table border). Read before the command is forwarded: a cut leaves nothing behind."""
    try:
        selection = doc.getCurrentSelection()
        parts = []
        for index in range(selection.getCount()):
            parts.append(selection.getByIndex(index).getString())
        return '\n'.join(part for part in parts if part)
    except Exception:
        return ''


class IdleTimer:
    """Calls `work` once, `delay` seconds after the last `arm()` — unless `cancel()` came first.

    One thread for the life of a document, parked between two deadlines. A `threading.Timer`
    per gesture was a thread created and thrown away at every key, on the UI thread, to move a
    deadline by a few milliseconds; here a key writes a number. The thread starts at the first
    `arm()` and ends at `close()`; armed again afterwards, it starts again.
    """

    def __init__(self, delay, work):
        self.delay = delay
        self.work = work
        self.changed = threading.Condition()
        self.deadline = None
        self.thread = None

    def arm(self):
        with self.changed:
            parked = self.deadline is None
            self.deadline = time.monotonic() + self.delay
            if self.thread is None:
                self.thread = threading.Thread(target=self._run, name='certimens-idle', daemon=True)
                self.thread.start()
            elif parked:
                # A thread waiting for a deadline wakes at the old one and reads the new one;
                # only one waiting for none has to be told.
                self.changed.notify_all()

    def cancel(self):
        with self.changed:
            self.deadline = None

    def close(self):
        """The document is gone: nothing is due any more, and the thread ends."""
        with self.changed:
            self.deadline = None
            self.thread = None
            self.changed.notify_all()

    def _due(self):
        """Waits for the deadline to pass. False when this thread is no longer the timer's."""
        with self.changed:
            while True:
                if self.thread is not threading.current_thread():
                    return False
                if self.deadline is None:
                    self.changed.wait()
                    continue
                remaining = self.deadline - time.monotonic()
                if remaining <= 0:
                    self.deadline = None
                    return True
                self.changed.wait(remaining)

    def _run(self):
        # The work runs outside the condition: it seals a window, and a key that arms the
        # timer meanwhile must not wait for it.
        while self._due():
            self.work()


class DocumentSensor:
    """Measurement of a Writer document; one or more views (windows) are attached to it."""

    def __init__(self, ctx, engine, doc):
        self.ctx = ctx
        self.engine = engine
        self.doc = doc
        self.lock = threading.RLock()
        self.measure = m.Measure()
        # Seals the open window once the idle delay has passed with no gesture (see _arm_idle).
        self.idle_timer = IdleTimer(m.IDLE_FLUSH_S, lambda: self.guarded('idle flush', self.flush, 'idle'))
        self.pressed = {}
        # The keys counted as typing that are still down, by key code: [the window the press
        # was counted in, when it went down, whether another one was down at that moment]. And
        # those that have come back up, waiting for the next key to say the release was real
        # (see on_key_released). Both live under self.lock, and neither outlives a keystroke by
        # more than the window it belongs to.
        self.downs = {}
        self.ups = []
        # The view the pending move was made in (measure.pending_move): where its caret is read.
        self.move_view = None
        # Whether the last thing that happened in the document was a key that wrote or erased:
        # the caret is then collapsed, and the next key replaces no selection. After anything
        # else — a move, a click, a shortcut, a paste, the window coming back — the next key
        # looks (see _about_to_go).
        self.caret_plain = False
        # A by-word erase whose text is not read yet: (the view, whether it was Delete, the side
        # of the paragraph it was about to eat into). Settled at the next event (see
        # _settle_word_erase).
        self.word_erase = None
        self.volume = None
        self.volume_at = None
        # The text `volume` was counted on, while no sealed window has carried it yet: None once
        # one has, or when the text and the count disagree (see _read_volume).
        self.reading = None
        # What the engine's own count of sessions was when this sensor last looked: a suspension
        # lifted or a new pairing moves it, and what is measured afterwards is a new session.
        self.epoch = engine.epoch
        # The account measured for (see _follow_account).
        self.account = engine.account
        if engine.measuring():
            self.measure.start_session()
        self.source = document_source(doc)
        # Set by _adopt_id when the identity this file carries is already another file's: this
        # file is a duplicate, and nothing it names may be taken back (see _resume).
        self.duplicate = False
        self.doc_id = self._adopt_id()
        self.name = document_name(doc)
        self.views = []
        self.prompted = False
        # The engine document already written into the file, so that writing it again is not
        # attempted at every window close.
        self.stamped_id = ''
        # The info bar to show on a view that attaches later than the answer that produced it.
        self.infobar_text = ''
        self.events = DocumentEvents(self)
        doc.addDocumentEventListener(self.events)
        if self.doc_id:
            engine.note_title(self.doc_id, self.name)
        self._resume_engine_document()

    # --- views ---
    def attach_view(self, controller):
        if any(v[0] == controller for v in self.views):
            return
        keys, mouse = KeyHandler(self, controller), MouseHandler(self, controller)
        controller.addKeyHandler(keys)
        controller.addMouseClickHandler(mouse)
        frame = controller.getFrame()
        interceptor = PasteInterceptor(self)
        frame.registerDispatchProviderInterceptor(interceptor)
        window = frame.getContainerWindow()
        focus = FocusListener(self)
        window.addTopWindowListener(focus)
        self.views.append((controller, keys, mouse, frame, interceptor, window, focus))
        if self.infobar_text:
            self._append_infobar(controller, self.infobar_text)
        else:
            self.prompt_unlinked(controller)

    def detach(self):
        try:
            self.flush('pagehide')
        finally:
            # Whatever the last window met — a profile that takes no write — the listeners
            # come off and the idle thread ends: the document is closing either way.
            self._unhook()

    def _unhook(self):
        self.idle_timer.close()
        for controller, keys, mouse, frame, interceptor, window, focus in self.views:
            # Called within this same iteration, so the loop variables they read are this
            # view's (hence the noqa: nothing is deferred to the next one).
            for undo in (lambda: controller.removeKeyHandler(keys),  # noqa: B023
                         lambda: controller.removeMouseClickHandler(mouse),  # noqa: B023
                         lambda: frame.releaseDispatchProviderInterceptor(interceptor),  # noqa: B023
                         lambda: window.removeTopWindowListener(focus)):  # noqa: B023
                try:
                    undo()
                except Exception:
                    pass  # view already destroyed
        self.views = []
        try:
            self.doc.removeDocumentEventListener(self.events)
        except Exception:
            pass

    def _append_infobar(self, controller, text):
        try:
            info = uno.getConstantByName('com.sun.star.frame.InfobarType.INFO')
            controller.appendInfobar(INFOBAR_ID, 'Certimens', text,
                                     info, (StringPair(t('infobar.link'), OPEN_COMMAND),), True)
        except Exception:
            pass  # LibreOffice too old, or an info bar already there

    def prompt_unlinked(self, controller):
        """Document with no Certimens document: an info bar offers to link it (once
        per document and per session, LibreOffice 7.0+)."""
        if self.prompted or not self.engine.logged_in() or (self.doc_id and self.engine.engine_id(self.doc_id)):
            return
        self.prompted = True
        self._append_infobar(controller, t('infobar.unlinked'))

    def _resume_engine_document(self):
        """Takes back the engine document this file names, rather than opening a second one.

        This is the whole point of writing that id into the file: a dissertation begun in Word
        and carried on in Writer, or the same file opened on the machine at home, is one piece
        of work and must stay one record. Everything that decides whether it may be taken back
        is in the client — the shape of the id, the account the document belongs to, the role
        of whoever is typing — and it is asked off the UI thread, because it is a network call
        and LibreOffice would stand still for it.

        A duplicate is the one case that is refused here rather than there. `_adopt_id` has
        already seen that this file carries an identity bound to another file on this machine:
        the engine cannot tell the two apart — both are this student's own documents — so the
        second file gets its own record, and the student is offered the link bar as usual.
        """
        if self.duplicate or not self.doc_id or self.engine.engine_id(self.doc_id):
            return
        carried = engine_document(self.doc)
        if not carried:
            return
        # Told to the client whether or not it can be asked now: nobody signed in yet, an
        # engine out of reach. The client asks again before it creates a document for this file
        # (Engine._ensure_document), which is the one moment that cannot be missed.
        self.engine.carry(self.doc_id, carried, self.name)
        if not self.engine.logged_in():
            return

        def work():
            try:
                file = self.engine.resume_engine_document(self.doc_id, carried, self.name, self.source)
            except HttpError as err:
                # Unreachable engine, revoked token: the document stays unlinked, which is
                # exactly what it was a second ago. It is asked again before a document is
                # created in its place. The engine client has already counted the failure.
                warn('document not resumed', err)
                return
            except Exception as err:  # a thread of ours: nothing above it would catch this
                self.engine.runtime_error('document not resumed', err)
                return
            if not file:
                return
            self.stamped_id = carried
            # The link bar may already be up — a view attaches long before this answer comes
            # back — and an info bar is not replaced by appending another under the same id.
            self.clear_infobar()
            self.prompted = True  # it has nothing left to offer
            self.infobar_text = t('infobar.resumed', name=file.get('name') or self.name)
            for view in list(self.views):
                self._append_infobar(view[0], self.infobar_text)

        threading.Thread(target=work, name='certimens-resume', daemon=True).start()

    def stamp_engine_document(self):
        """Writes into the file the engine document it feeds, so another editor finds it.

        Called once the document exists, never before: an id written for a document that was
        never created would send the next editor looking for nothing.
        """
        if not self.doc_id:
            return
        engine_id = self.engine.engine_id(self.doc_id)
        if not engine_id or engine_id == self.stamped_id:
            return
        try:
            write_engine_document(self.doc, engine_id)
            self.stamped_id = engine_id
        except Exception as err:
            warn('engine document not written into the file', err)

    def clear_infobar(self):
        """Removes the info bar once the document has its Certimens document (the window calls this
        right after creating it)."""
        self.infobar_text = ''
        for view in self.views:
            try:
                view[0].removeInfobar(INFOBAR_ID)
            except Exception:
                pass  # no info bar, or LibreOffice too old

    def refresh_name(self):
        self.name = document_name(self.doc)
        if self.doc_id:
            self.engine.note_title(self.doc_id, self.name)

    def on_saved_as(self):
        """*Save As* is done: the document open here now lives in another file, and goes on
        there. Its identity follows it — the file it was read from is the version left behind
        (Engine.rebind) — and so does its name. Read from the document, which Writer has
        already moved: OnSaveAsDone comes after OnStorageChanged (make test-host)."""
        source = document_source(self.doc)
        if source and source != self.source:
            self.source = source
            if self.doc_id:
                self.engine.rebind(self.doc_id, source)
        self.refresh_name()

    def _adopt_id(self):
        """The identity this sensor measures under.

        An identity read out of a file is adopted only when the agent can tell it is one it
        minted for that same file. The property travels inside the document, so an ordinary
        duplicate of the student's own file already carries it — a copy kept beside the
        original, a dated version saved under another name, a draft a corrector edited and sent
        back — and so does a file a third party prepared. Adopting it regardless merged one
        file's keystrokes into another file's record, renamed that record after whichever file
        was touched last, and let the deposit button replace its content with the wrong file.

        The refusal belongs here rather than in the client: the metrics push reaches the client
        with no file to check against, and the content upload resolves through the bare map
        without passing the creation path at all. Minting a fresh identity is also what gets the
        student the link prompt this path otherwise skips.
        """
        stored = document_id(self.doc, create=False)
        if stored and not self.engine.binds(stored, self.source):
            warn('document identity already bound to another file: a new one is minted here')
            self.duplicate = True
            # What the file names is the other one's record too. Left there, it would be offered
            # again at the next opening, under an identity nothing says is a duplicate's.
            if read_property(self.doc, ENGINE_DOCUMENT_PROPERTY):
                write_engine_document(self.doc, '')
            return mint_document_id(self.doc)
        return stored

    def ensure_id(self):
        if not self.doc_id:
            self.doc_id = document_id(self.doc, create=True)
            self.engine.note_title(self.doc_id, self.name)
        return self.doc_id

    # --- measurement (UI thread) ---
    def _measured(self):
        """Whether anything is measured in this file: not once its author closed it."""
        return self.engine.measuring() and not self.engine.closed(self.doc_id)

    def _measuring(self):
        """Whether this event may be counted, asked by every handler before anything else.

        It is also where a session is seen to end. A handler that finds the measure suspended,
        the account signed out or the document closed by its author, seals what is still open
        and lets the session go with the previous reading of the text; one that finds the engine
        has started over since — a suspension lifted, a new pairing — does the same, and what it
        counts next opens a new session. One that finds another account signed in seals nothing:
        see _follow_account.
        """
        self._follow_account()
        if not self._measured():
            if self.measure.session is not None:
                self.flush('pause')
            return False
        if self.epoch != self.engine.epoch:
            self.epoch = self.engine.epoch
            if self.measure.session is not None:
                self.flush('pause')
            # A pairing may have just happened: the file is asked about under the account that
            # arrived, and its info bar says so. No call is made when it names nothing.
            self._resume_engine_document()
        return True

    def _follow_account(self):
        """Whether the account this sensor measured for has ended since it last looked — in which
        case everything held is dropped, **not sealed**: the open window was measured for an
        account that is no longer here to send it, and queued now it would leave under the next
        one's token. The session goes with it, and the fingerprints of what was copied."""
        with self.lock:
            if self.account == self.engine.account:
                return False
            self.account = self.engine.account
            self.measure.end_session()
            self.measure.own_text = []
            self.reading = None
            self.word_erase = None
            self.move_view = None
        return True

    def _read_volume(self, force=False):
        """Characters of the document, spaces included, without paragraph breaks (Writer's
        statistics). Re-read at most every 5 s while typing.

        The text is read with it, on the same clock and never more often: the span of what
        changed since the previous reading is computed from it when the window is sealed
        (measure.take). Writer's count and the body text do not always agree — the count also
        takes in what the body does not hold, a footnote or a frame — and a span is only said
        of a reading that is exactly the size sent, so the comparison is left to the measure:
        a reading that disagrees sends the count alone, with no span. A count that cannot be
        read at all leaves the last one known in place, and none ever read sends no text block.
        """
        now = time.monotonic()
        if not force and self.volume_at is not None and now - self.volume_at < VOLUME_REFRESH_S:
            return
        try:
            self.volume = self.doc.getPropertyValue('CharacterCount')
            self.volume_at = now
        except Exception:
            return
        # Not while nothing is measured: a save during a suspension reads the count as before,
        # and no text.
        self.reading = document_text(self.doc) if self._measured() else None

    def _arm_idle(self):
        self.idle_timer.arm()

    def on_key(self, event, view=None):
        if not self._measuring():
            # Nothing is followed while nothing is measured: the first key afterwards looks.
            self.caret_plain = False
            return
        # What the by-word erase before this key took out can be read now, and has to be before
        # anything else changes the text.
        self._settle_word_erase()
        # A comment or a chart has the keyboard: this key writes nothing in the text, and is
        # not a keystroke of the document — not typed, not timed, not a move (see in_text).
        # Outside self.lock, like every reading of the view.
        if not in_text(view):
            self.caret_plain = False
            return
        # Every instant handed to the measure is read on the monotonic clock: what is sent is
        # made of durations, and a wall clock set back in the middle of a sentence would turn
        # one into a silence, or a held key into none.
        now = time.monotonic()
        code = event.KeyCode
        # Auto-repeat: the key is held (no release seen yet) and keeps firing, or it comes
        # back within AUTOREPEAT_MAX_S. A release can be swallowed by a dialog opening on
        # key-down (Ctrl+S) or by switching apps while held, so a "held" state older than
        # HELD_STALE_S is treated as stale rather than muting the key for the whole session.
        #
        # The keys that arrive without a code — the accented letters of a French keyboard among
        # them — all share the code 0, so nothing can be said of them: « é » then « ç » typed
        # in a roll, as in « déçu », read as one key held, and the second letter was not counted.
        previous = self.pressed.get(code) if code else None
        if code:
            self.pressed[code] = [now, True]
        ctrl = bool(event.Modifiers & MOD1)
        shift = bool(event.Modifiers & SHIFT)
        # Ctrl+Alt is AltGr on Windows: a character, not a shortcut (Cmd+Option on macOS is a
        # shortcut, and a rare one: it is read as typing rather than risk the opposite).
        altgr = ctrl and bool(event.Modifiers & MOD2)
        if code == 0 and not key_char(event).strip('\x00'):
            category = m.MODIFIER
        elif code in ERASE_KEYS:
            category = m.ERASE
        elif code in NAV_KEYS:
            category = m.NAVIGATION
        elif (ctrl and code == PASTE_KEY) or (shift and code == INSERT_KEY):
            category = m.PASTE
        else:
            category = m.OTHER
        # What the key writes, when it writes: a key that is neither a shortcut nor an erase.
        char = typed_char(event) if category == m.OTHER and (altgr or not ctrl) else ''
        forward = code == DELETE_KEY
        if previous and now - previous[0] < (HELD_STALE_S if previous[1] else AUTOREPEAT_MAX_S):
            # A repeat is not a keystroke, but a held Backspace keeps taking characters out, and
            # the run they make is what says whether a phrase went with them. Each repeat is
            # handed over like a press, before Writer acts on it: what it takes out is read
            # here, and what a held letter writes is known from the key.
            removed = None
            if category == m.ERASE and ctrl:
                self._watch_word_erase(view, forward, held=True)
            elif category == m.ERASE and view is not None:
                removed = erased_text(view, forward)
            with self.lock:
                # The release seen since the last press was the repeat's own: the key never
                # came up, and what it is held for is still running.
                for index, (released, down, _) in enumerate(self.ups):
                    if released == code:
                        del self.ups[index]
                        self.downs[code] = down
                        break
                if category == m.ERASE and not ctrl:
                    self.measure.on_held_erase(removed, forward)
                elif char:
                    self.measure.on_held_char(char)
            return
        jump = code in JUMP_KEYS or (code in NAV_KEYS and bool(event.Modifiers & (MOD1 | MOD2)))
        self.ensure_id()
        self._read_volume()
        # The caret has not moved for this key yet: it is where the previous move left it.
        self._settle_move()
        # Nor has the text changed for it: what the key is about to take out is still there.
        removed, selected = self._about_to_go(view, code, category, ctrl and not altgr, bool(char))
        with self.lock:
            # A new key: the releases still waiting were real ones.
            self._settle()
            # AltGr reaches us as Ctrl+Alt on Windows, and AltGr+A writes a letter on more than
            # one layout: no shortcut is read from it.
            letter = None if altgr else SHORTCUT_LETTERS.get(code)
            reason = self.measure.on_key(now, category, ctrl, letter, shift, jump, altgr,
                                         removed=removed, selected=selected, forward=forward, char=char)
            if self.measure.pending_move is not None:
                self.move_view = view
            # Only a key counted as typing is timed, and only one with a key code: the keys
            # without one share the code 0, so a release could not be matched to its press.
            self.downs.pop(code, None)
            if code and self.measure.last_typed:
                rolled = any(now - down[1] < HELD_STALE_S for down in self.downs.values())
                if len(self.downs) >= HELD_KEYS_MAX:
                    del self.downs[min(self.downs, key=lambda held: self.downs[held][1])]
                self.downs[code] = (self.measure.last_typed, now, rolled)
        self._seal_or_wait(reason)

    def _about_to_go(self, view, code, category, shortcut, writes):
        """What this key is about to take out of the document: (text, whether it is a
        selection). The text is '' when the key removes nothing, None when it could not be
        read, measure.TOO_LONG for a selection too long to be held.

        Read for rewritten matter (measure.py), and only by the keys that can remove text: an
        erase key, a key that writes — over a selection, if there is one — and Cut. Reading is a
        few UNO calls, so it is not done on every key: after a key that wrote or erased, the
        caret is collapsed and the next one finds no selection to look for. A run of typing
        therefore reads nothing, and Backspace reads the one character it removes.

        Outside self.lock, like every reading of the view (see _settle_move).
        """
        plain = self.caret_plain
        if category == m.MODIFIER:
            return '', False        # a Shift or a dead key changes nothing
        erasing = category == m.ERASE
        typing = category == m.OTHER and not shortcut
        cutting = category == m.OTHER and shortcut and code == CUT_KEY
        self.caret_plain = erasing or (typing and (writes or code == RETURN_KEY))
        if not (erasing or typing or cutting):
            return '', False
        if view is None:
            return None, False
        if not plain:
            selection = selected_text(view)
            if selection is None or selection is m.TOO_LONG or selection:
                return selection, selection is not None
        if not erasing:
            return '', False
        forward = code == DELETE_KEY
        if shortcut:
            return self._watch_word_erase(view, forward), False
        return erased_text(view, forward), False

    def _watch_word_erase(self, view, forward, held=False):
        """Ctrl/Cmd+Backspace or Delete is about to take a word out: what it takes is read once
        it is gone (see paragraph_side). Returns what the measure is told meanwhile: LATER, ''
        when the key can only join two paragraphs, None when nothing can be read.

        held: a repeat under a held key, which the measure is not handed — it is told the
        outcome directly when it is one already.
        """
        side = paragraph_side(view, forward) if view is not None else None
        if side:
            self.word_erase = (view, forward, side)
            return m.LATER
        # Nothing on that side of the caret: Backspace joins the paragraph to the one before,
        # which removes no character counted here. Delete eats into the next paragraph, which
        # was not read.
        outcome = '' if side == '' and not forward else None
        if held:
            with self.lock:
                self.measure.on_word_erased(outcome, forward)
        return outcome

    def _settle_word_erase(self):
        """Reads what the last by-word erase took out, now that it is gone, and tells the
        measure. Called by every handler before it looks at the document or changes the pending
        erasure: the caret is still where the erase left it.

        The view is read outside self.lock, like the caret of a move (see _settle_move).
        """
        with self.lock:
            pending, self.word_erase = self.word_erase, None
        if pending is None:
            return
        view, forward, before = pending
        after = paragraph_side(view, forward)
        removed = None
        if after is not None and forward and before.endswith(after):
            removed = before[:len(before) - len(after)]
        elif after is not None and not forward and before.startswith(after):
            removed = before[len(after):]
        with self.lock:
            self.measure.on_word_erased(removed, forward)

    def on_key_released(self, event):
        """The key came back up: it is no longer held, and if it was typing, how long it was
        held is now known. That duration is not counted yet — during auto-repeat X11 sends a
        release before each repeated press, and only the next key event says which this was
        (on_key puts it back, _settle counts it)."""
        code = event.KeyCode
        state = self.pressed.get(code)
        if state:
            state[1] = False
        with self.lock:
            down = self.downs.pop(code, None)
            if down:
                self.ups.append((code, down, time.monotonic()))

    def _settle(self):
        """Counts the releases that were waiting. Called with self.lock held."""
        for _, (opened, pressed_at, rolled), released_at in self.ups:
            self.measure.on_release(opened, (released_at - pressed_at) * 1000, rolled)
        self.ups = []

    def _settle_move(self):
        """Says where the last move left the caret, now that it has stopped there.

        Writer hands a key and a click to their handlers **before** the caret moves — what the
        handler would read is where it was, not where it goes (make test-host shows it in a real
        Writer). So a move is settled at the event after it: the next key, click, copy, paste or
        sealing, which all find the caret where the move left it. A move that turns out to have
        left it at the end of the text is no jump (measure.settle_move).

        The caret is read **outside** self.lock: a sealing on a timer thread waits for
        LibreOffice's own lock to read it, which the UI thread holds while it waits for this
        one. The reading is handed back with the move it was made for, so a reading overtaken
        by another move settles nothing.
        """
        move = self.measure.pending_move
        if move is None:
            return
        view = self.move_view
        at_end = view is not None and caret_at_end(self.doc, view)
        with self.lock:
            self.measure.settle_move(at_end, move)

    def _seal_or_wait(self, reason):
        """What follows every counted gesture: the window is sealed now when the measure says
        it must be, and otherwise once the idle delay has passed."""
        if reason:
            self.flush(reason)
        else:
            self._arm_idle()

    def on_click(self, view=None):
        if not self._measuring():
            return
        self._settle_word_erase()
        self._settle_move()
        self.caret_plain = False
        with self.lock:
            reason = self.measure.on_click(time.monotonic())
            if self.measure.pending_move is not None:
                self.move_view = view
        if reason:
            # A window of clicks about to be sealed for its size: it needs a document to go to.
            self.ensure_id()
        self._seal_or_wait(reason)

    def on_copy(self):
        """Copy or cut: what leaves the document is remembered, hashed, in case it comes back
        corrected. No window is opened by a copy — the Ctrl+C is already a keystroke.

        The selection is read here, on the UI thread and before the command runs — a cut leaves
        nothing behind — and the copy's run is written at once. Its fingerprints are not: a
        hash per word of the selection is a few hundred milliseconds for Ctrl+A, Ctrl+C on a
        dissertation, and LibreOffice would stand still for them. They are computed on a thread
        of their own and stored under self.lock; a paste that arrives first computes them
        itself rather than miss the copy (measure.hash_copy)."""
        if not self._measuring():
            return
        text = selection_text(self.doc)
        if not text:
            return
        self._settle_move()
        with self.lock:
            reason, copy = self.measure.take_copy(time.monotonic(), text)
        if copy is not None:
            threading.Thread(target=self.guarded, args=('copy hashing', self._hash_copy, copy, text),
                             name='certimens-hash', daemon=True).start()
        # A copy arms no idle delay — it opens no window — but it adds a run, and a timeline
        # about to reach its ceiling is sealed whatever filled it.
        if reason:
            self.ensure_id()
            self.flush(reason)

    def _hash_copy(self, copy, text):
        """The fingerprints of a copy, off the UI thread: computed without the lock, which the
        UI thread takes at every keystroke, and stored under it."""
        marks = m.shingles(text)
        with self.lock:
            self.measure.hash_copy(copy, marks)

    def on_paste(self):
        if not self._measuring():
            return
        text = clipboard_text(self.ctx)
        self.ensure_id()
        self._settle_word_erase()
        self._settle_move()
        self.caret_plain = False
        with self.lock:
            reason = self.measure.on_paste(time.monotonic(), text)
        self._seal_or_wait(reason)

    def on_untyped(self):
        """Undo or redo, from the menu, the toolbar or the keyboard: the text is about to change
        without a key being typed, so an erasure waiting for its replacement is dropped."""
        self._settle_word_erase()
        self.caret_plain = False
        with self.lock:
            self.measure.drop_rewrite()

    def on_activated(self):
        """Back in the document. Nothing is counted: the return only dates what follows it."""
        # Whatever happened while the window was not the active one, the caret is to be looked
        # at again.
        self.caret_plain = False
        if not self._measuring():
            return
        with self.lock:
            self.measure.on_focus_gained(time.monotonic())

    def on_deactivated(self):
        # The caret has not moved yet: what a by-word erase took out is read while it can be.
        self._settle_word_erase()
        # Keys held while the focus leaves never deliver their release here.
        self.pressed.clear()
        with self.lock:
            self._settle()
            self.downs.clear()
        if not self._measuring():
            return
        # Just after deactivation, the active window is known: a LibreOffice dialog
        # does not count, another application (null active window) does.
        def check():
            try:
                toolkit = self.ctx.ServiceManager.createInstanceWithContext('com.sun.star.awt.Toolkit', self.ctx)
                if toolkit.getActiveTopWindow() is not None:
                    # A dialog of LibreOffice's — Find & Replace, the spelling checker — can
                    # change the text with no key typed in the document: what was pending is
                    # dropped rather than credited with whatever comes next.
                    with self.lock:
                        self.measure.drop_rewrite()
                    return
            except Exception:
                pass
            with self.lock:
                self.measure.on_focus_lost()
            self.flush('blur')
        timer = threading.Timer(0.1, self.guarded, ('focus lost', check))
        timer.daemon = True
        timer.start()

    def guarded(self, where, work, *args):
        """Runs one of this extension's entry points — a timer, a UNO listener — so that nothing
        it raises reaches LibreOffice or dies unseen in a thread, and counts what it raised.

        This, and not `sys.excepthook` or `threading.excepthook`, is how an uncaught exception
        of this agent is counted (error.runtime): LibreOffice runs every Python extension in one
        interpreter, and the hooks belong to all of them.
        """
        try:
            return work(*args)
        except Exception as err:
            self.engine.runtime_error(where, err)
            return None

    # --- flush to the queue ---
    def flush(self, reason):
        self.idle_timer.cancel()
        if self._follow_account():
            return
        self._settle_word_erase()
        self._settle_move()
        if reason in ('save', 'pagehide'):
            self._read_volume(force=True)
        with self.lock:
            self._settle()
            done = self.measure.take(reason, self.volume, self.reading)
            if done:
                # The window carries the reading: the measure keeps it for the next span, and
                # the next window has no new one unless the document is read again.
                self.reading = None
            if m.WIRE_FLUSH_REASONS[reason] == 'end':
                # Measuring stops here — suspended, signed out, or the document closing: the
                # session ends with the window just sealed, and no reading of the text is kept
                # past it.
                self.measure.end_session()
                self.reading = None
        if done and self.doc_id:
            self.engine.enqueue(self.doc_id, self.name, done[0], done[1], self.source, self.account)
        # The engine document is created on the first send, which happens on the engine's own
        # thread with no document in hand: the file is stamped here instead, at the next window
        # close, from the sensor that owns it. A dictionary lookup when there is nothing to do.
        self.stamp_engine_document()


# --- UNO listeners ---
class KeyHandler(unohelper.Base, XKeyHandler):
    def __init__(self, sensor, controller=None):
        self.sensor = sensor
        # The view this handler listens to, whose caret says where a move landed.
        self.controller = controller

    def keyPressed(self, event):
        self.sensor.guarded('touche', self.sensor.on_key, event, self.controller)
        return False  # the key continues on to the document

    def keyReleased(self, event):
        self.sensor.guarded('touche', self.sensor.on_key_released, event)
        return False

    def disposing(self, source):
        pass


class MouseHandler(unohelper.Base, XMouseClickHandler):
    """Clicks in the document view only (not in the menus or the toolbars)."""

    def __init__(self, sensor, controller=None):
        self.sensor = sensor
        self.controller = controller

    def mousePressed(self, event):
        self.sensor.guarded('clic', self.sensor.on_click, self.controller)
        return False

    def mouseReleased(self, event):
        return False

    def disposing(self, source):
        pass


class PasteDispatch(unohelper.Base, XDispatch):
    """Paste, copy or undo command: counts it, then forwards it as-is. The measurement happens
    before the command runs — a cut would otherwise leave no selection to read."""

    def __init__(self, sensor, slave, copying=False, undoing=False):
        self.sensor = sensor
        self.slave = slave
        self.copying = copying
        self.undoing = undoing

    def dispatch(self, url, args):
        if self.undoing:
            self.sensor.guarded('annulation', self.sensor.on_untyped)
        elif self.copying:
            self.sensor.guarded('copie', self.sensor.on_copy)
        else:
            self.sensor.guarded('collage', self.sensor.on_paste)
        self.slave.dispatch(url, args)

    def addStatusListener(self, listener, url):
        self.slave.addStatusListener(listener, url)

    def removeStatusListener(self, listener, url):
        self.slave.removeStatusListener(listener, url)


class PasteInterceptor(unohelper.Base, XDispatchProviderInterceptor):
    def __init__(self, sensor):
        self.sensor = sensor
        self.slave = None
        self.master = None

    def getSlaveDispatchProvider(self):
        return self.slave

    def setSlaveDispatchProvider(self, provider):
        self.slave = provider

    def getMasterDispatchProvider(self):
        return self.master

    def setMasterDispatchProvider(self, provider):
        self.master = provider

    def queryDispatch(self, url, target, flags):
        dispatch = self.slave.queryDispatch(url, target, flags) if self.slave else None
        if dispatch is None:
            return dispatch
        command = url.Complete.split('?')[0]
        if command in PASTE_COMMANDS:
            return PasteDispatch(self.sensor, dispatch)
        if command in COPY_COMMANDS:
            return PasteDispatch(self.sensor, dispatch, copying=True)
        if command in UNDO_COMMANDS:
            return PasteDispatch(self.sensor, dispatch, undoing=True)
        return dispatch

    def queryDispatches(self, requests):
        return tuple(self.queryDispatch(r.FeatureURL, r.FrameName, r.SearchFlags) for r in requests)


class FocusListener(unohelper.Base, XTopWindowListener):
    def __init__(self, sensor):
        self.sensor = sensor

    def windowDeactivated(self, event):
        self.sensor.guarded('focus', self.sensor.on_deactivated)

    def windowOpened(self, event):
        pass

    def windowClosing(self, event):
        pass

    def windowClosed(self, event):
        pass

    def windowMinimized(self, event):
        pass

    def windowNormalized(self, event):
        pass

    def windowActivated(self, event):
        self.sensor.guarded('focus', self.sensor.on_activated)

    def disposing(self, event):
        pass


class DocumentEvents(unohelper.Base, XDocumentEventListener):
    """Saving (flush, and the new file and name after "Save As") and closing."""

    def __init__(self, sensor):
        self.sensor = sensor

    def documentEventOccured(self, event):
        name = event.EventName
        if name in ('OnSave', 'OnSaveAs'):
            self.sensor.guarded('document event', self.sensor.flush, 'save')
        elif name == 'OnSaveAsDone':
            self.sensor.guarded('document event', self.sensor.on_saved_as)
        elif name == 'OnTitleChanged':
            self.sensor.guarded('document event', self.sensor.refresh_name)
        elif name == 'OnPrepareUnload':
            self.sensor.guarded('document event', self.sensor.flush, 'pagehide')

    def disposing(self, source):
        pass
