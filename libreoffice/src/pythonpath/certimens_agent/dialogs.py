"""Certimens windows for Writer (the counterpart of browser/popup.js): student login, the
document's engine document, the assignment it is submitted to, and sending the .docx.

LibreOffice has no HTML popup: the windows are built control by control
(com.sun.star.awt.UnoControlDialogModel), laid out in appfont units from top to bottom. Two of
them follow one another, as the popup's two states do — login, then the document window.

The document is sent in one click: Writer exports the open document through its Word filter,
without the student having to save a copy first. Where that export is refused (a filter missing
from the installation, a read-only temporary folder), the window falls back to what the popup
does on Word Online: a button to choose a .docx by hand.

Network calls never run on the UI thread — LibreOffice would freeze for as long as the engine
takes to answer. They go to a worker thread, which updates the controls when it is done.
"""

import os
import shutil
import tempfile
import threading
import time
from datetime import datetime, timezone

import uno
import unohelper
from com.sun.star.awt import XActionListener, XItemListener, XTopWindowListener

from .engine import (
    DEFAULT_ENGINE_URL,
    MAX_UPLOAD_BASE64,
    RELEASE_NOTES_URL,
    STATE_UNWRITTEN,
    HttpError,
    document_notes,
    engine_url_allowed,
    installed_version,
    read_instant,
    valid_engine_id,
)
from .i18n import t
from .log import warn
from .statement import (
    attachment_label,
    exam_here,
    exam_tools,
    handout_file_name,
    statement_page,
    valid_statement_id,
)

# Writer's Word filter — what "Enregistrer sous… .docx" uses.
DOCX_FILTER = 'MS Word 2007 XML'
BOLD = uno.getConstantByName('com.sun.star.awt.FontWeight.BOLD')
POS = uno.getConstantByName('com.sun.star.awt.PosSize.POS')
URIS_ONLY = uno.getConstantByName('com.sun.star.system.SystemShellExecuteFlags.URIS_ONLY')
# A question with Yes and No, No being what Enter gives: the one this agent asks is whether to
# lose something.
YES_NO_DEFAULT_NO = (uno.getConstantByName('com.sun.star.awt.MessageBoxButtons.BUTTONS_YES_NO')
                     | uno.getConstantByName('com.sun.star.awt.MessageBoxButtons.DEFAULT_BUTTON_NO'))
YES = uno.getConstantByName('com.sun.star.awt.MessageBoxResults.YES')


def prop(name, value):
    value_pair = uno.createUnoStruct('com.sun.star.beans.PropertyValue')
    value_pair.Name, value_pair.Value = name, value
    return value_pair


# The code of a failure that is this agent's own, with no engine behind it (see error_text).
LOCAL = 'local'


def error_text(err):
    """What a failed call says, in the wording of the browser extension."""
    # A pairing refused — an expired code, a code somebody said they had not asked for — is
    # already worded for the student, and says what to do next. Read as a 401 it would become
    # "wrong credentials", and send them looking for a password nobody ever asked them for.
    if err.code.startswith('device_'):
        return err.message
    # An address the agent refuses to call is not an engine that failed to answer: it is already
    # worded, and it says what to do about it.
    if err.code == 'engine_url_refused':
        return err.message
    # Something this agent says of its own work — a file that is not a .docx, a profile that
    # cannot be written, a fault of ours — and no call failed: "engine unreachable" in front of
    # it sent the student to check a connection that had nothing to do with it.
    if err.code in (LOCAL, STATE_UNWRITTEN):
        return err.message[:1].upper() + err.message[1:] + ('' if err.message[-1:] in '.!?…' else '.')
    if err.status == 401:
        return t('error.credentials')
    if err.status == 0:
        return t('error.engineUnreachable', message=err.message or t('error.networkError'))
    message = err.message or t('error.unknown')
    return message[:1].upper() + message[1:] + '.'


def deadline_passed(raw, now=None):
    """Whether an assignment's deadline has gone by.

    The deadline is the door: the engine refuses a hand-in past it, and refuses to touch a copy
    already handed in — until a teacher pushes it, which reopens everything at once. Read here
    rather than asked for, since the window already holds the date. Read by `read_instant`, as
    every instant the engine sends: `datetime.fromisoformat` in the Python LibreOffice bundles
    refuses nine digits of fraction, and an unreadable deadline let an overdue assignment be
    picked.
    """
    deadline = read_instant(raw)
    return deadline is not None and deadline < (now or datetime.now(timezone.utc))


def assignment_refusal(assignment, now=None):
    """Why this assignment cannot take a new copy, as the sentence of the refusal — or '' when
    it can.

    Two doors, the same as the other agents': the deadline, read locally, and
    `mine_can_hand_in`, which only the engine can answer — the student is never sent who the
    work was handed to, so an archived class or a name taken off the work shows nowhere else.
    Compared with `False` on purpose: an answer without the field closes nothing. A UNO list box
    has no disabled item, where the browser greys the line out: the window refuses here, on the
    way out, with this sentence.
    """
    if deadline_passed(assignment.get('deadline'), now):
        return t('error.deadlinePassed')
    if assignment.get('mine_can_hand_in') is False:
        return t('error.notEnrolled')
    return ''


def assignment_label(assignment, now=None):
    """One line of the picker: "Mémoire (avant le 12/05)".

    A passed deadline is said first — it is the door the teacher can reopen —, then a door the
    deadline does not explain, then a timed exam, which says where it is written: here when the
    teacher allowed Writer, in Certimens' own editor otherwise — the teacher is told of a copy
    measured with a tool that was not allowed. The exam stays
    selectable: a student may have been told to write elsewhere.
    """
    title = assignment.get('title') or t('assignment.fallbackTitle')
    deadline = read_instant(assignment.get('deadline'))
    date = deadline.astimezone().strftime(t('assignment.dateFormat')) if deadline else '—'
    minutes = assignment.get('exam_minutes')
    if deadline_passed(assignment.get('deadline'), now):
        return t('assignment.overdue', title=title, date=date)
    if assignment.get('mine_can_hand_in') is False:
        return t('assignment.closed', title=title)
    if isinstance(minutes, (int, float)) and not isinstance(minutes, bool):
        # Where it is written: here when the teacher allowed Writer, in the Certimens editor
        # otherwise (statement.exam_tools).
        here = exam_here(exam_tools(assignment))
        if deadline is None:
            return t('assignment.examHereNoDate' if here else 'assignment.examNoDate',
                     title=title, minutes=whole_minutes(minutes))
        return t('assignment.examHere' if here else 'assignment.exam',
                 title=title, minutes=whole_minutes(minutes), date=date)
    return t('assignment.due', title=title, date=date) if deadline else title


def whole_minutes(minutes):
    """`90`, never `90.0`: the engine writes a number, and JSON does not say which kind."""
    return int(minutes) if float(minutes).is_integer() else minutes


def office_product(ctx):
    """The office suite's name and version as its configuration states them,
    /org.openoffice.Setup/Product — ("LibreOffice", "7.4.7.2"), or ("Collabora Office", …) in a
    build of another vendor. The version is the About box's ("7.4.7.2"), the short one ("7.4")
    when the long one is missing; either is '' when it cannot be read.

    Read the way i18n reads ooLocale. Never raises: an unreadable configuration is an unknown
    product, never a failed button or a failed start.
    """
    name = version = ''
    try:
        provider = ctx.ServiceManager.createInstanceWithContext(
            'com.sun.star.configuration.ConfigurationProvider', ctx)
        node = provider.createInstanceWithArguments(
            'com.sun.star.configuration.ConfigurationAccess', (prop('nodepath', '/org.openoffice.Setup/Product'),))
        if node.hasByName('ooName') and node.getByName('ooName'):
            name = str(node.getByName('ooName'))
        for key in ('ooSetupVersionAboutBox', 'ooSetupVersion'):
            if node.hasByName(key) and node.getByName(key):
                version = str(node.getByName(key))
                break
    except Exception:
        pass  # an unreadable configuration is an unknown product
    return name, version


def office_version(ctx):
    """LibreOffice's version as its About box says it ("7.4.7.2"), its short one ("7.4") when the
    long one is missing, or '' when neither can be read — the report then says `unknown`."""
    return office_product(ctx)[1]


def query_box(ctx, parent, title, text):
    """A LibreOffice message box asking a yes/no question, No by default — built, not shown:
    the caller executes and disposes it. `parent` is the peer of the window it belongs to.

    MessageBoxType is a UNO enum, not a constant group: it is made here rather than at import,
    where the other names of this module are read.
    """
    toolkit = ctx.ServiceManager.createInstanceWithContext('com.sun.star.awt.Toolkit', ctx)
    kind = uno.Enum('com.sun.star.awt.MessageBoxType', 'QUERYBOX')
    return toolkit.createMessageBox(parent, kind, YES_NO_DEFAULT_NO, title, text)


def export_docx(doc):
    """The open document exported as .docx bytes.

    storeToURL writes a copy: the document keeps its own URL, its format and its modified flag,
    and the sensor sees no save.
    """
    directory = tempfile.mkdtemp(prefix='certimens-')
    path = os.path.join(directory, 'document.docx')
    try:
        doc.storeToURL(uno.systemPathToFileUrl(path), (prop('FilterName', DOCX_FILTER), prop('Overwrite', True)))
        with open(path, 'rb') as f:
            return f.read()
    finally:
        shutil.rmtree(directory, ignore_errors=True)


def pick_docx(ctx):
    """Bytes of a .docx chosen by the student, or None if the file window was cancelled."""
    picker = ctx.ServiceManager.createInstanceWithContext('com.sun.star.ui.dialogs.FilePicker', ctx)
    picker.setTitle(t('upload.pickTitle'))
    picker.appendFilter(t('upload.pickFilter'), '*.docx')
    try:
        if not picker.execute():
            return None
        files = picker.getSelectedFiles()
    finally:
        try:
            picker.dispose()
        except Exception:
            pass
    if not files:
        return None
    path = uno.fileUrlToSystemPath(files[0])
    # Refused before it is read: a file past what the engine takes would otherwise be held in
    # memory whole, then grown by a third in base64, only to be refused by upload_docx.
    if os.path.getsize(path) * 4 > MAX_UPLOAD_BASE64 * 3:
        raise HttpError(413, t('error.tooLarge'))
    with open(path, 'rb') as f:
        data = f.read()
    # A .docx is a zip archive: "PK" signature, as the popup checks it.
    if not path.lower().endswith('.docx') or data[:2] != b'PK':
        raise HttpError(0, t('upload.notDocxReason'), LOCAL)
    return data


class Window(unohelper.Base, XActionListener, XItemListener):
    """A window built control by control. Controls are added from top to bottom (self.y is the
    layout cursor) and buttons are wired to a method by name."""

    WIDTH = 240
    MARGIN = 8

    def __init__(self, ctx, parent, title):
        self.ctx = ctx
        self.parent = parent
        self.closed = False
        self.result = None
        # Set by each window: the client its buttons call, and where its failures are counted.
        self.engine = None
        self.actions = {}
        self.toggles = {}
        self.busy = []
        self.y = self.MARGIN
        smgr = ctx.ServiceManager
        self.model = smgr.createInstanceWithContext('com.sun.star.awt.UnoControlDialogModel', ctx)
        self.model.setPropertyValue('Title', title)
        self.model.setPropertyValue('Width', self.WIDTH)
        self.dialog = smgr.createInstanceWithContext('com.sun.star.awt.UnoControlDialog', ctx)
        self.dialog.setModel(self.model)

    # --- controls ---
    def _add(self, kind, name, height, **props):
        model = self.model.createInstance('com.sun.star.awt.UnoControl%sModel' % kind)
        model.setPropertyValue('PositionX', self.MARGIN)
        model.setPropertyValue('PositionY', self.y)
        model.setPropertyValue('Width', self.WIDTH - 2 * self.MARGIN)
        model.setPropertyValue('Height', height)
        for key, value in props.items():
            model.setPropertyValue(key, value)
        self.model.insertByName(name, model)
        self.y += height
        return model

    def gap(self, height=4):
        self.y += height

    def text(self, name, label, height=10, bold=False, lines=1):
        model = self._add('FixedText', name, height * lines, Label=label, MultiLine=lines > 1)
        if bold:
            model.setPropertyValue('FontWeight', BOLD)
        return model

    def field(self, name, label, value=''):
        self.text(name + 'Label', label, height=9)
        return self._add('Edit', name, 13, Text=value)

    def choice(self, name, label):
        self.text(name + 'Label', label, height=9)
        return self._add('ListBox', name, 13, Dropdown=True)

    def check(self, name, label, toggle, hint=''):
        """A checkbox that reveals the controls below it — where the other agents open a
        <details>. UNO lays out by absolute position, so what it hides leaves its room behind:
        the revealed controls go right after it, and the gap reads as the spacing of a form."""
        model = self._add('CheckBox', name, 12, Label=label)
        if hint:
            model.setPropertyValue('HelpText', hint)
        self.toggles[name] = toggle
        return model

    def checked(self, name, state):
        self.model.getByName(name).setPropertyValue('State', 1 if state else 0)

    def button(self, name, label, action, default=False, blocking=True, hint=''):
        """A button. `hint` is what LibreOffice shows on hover (HelpText), where the other
        agents put a tooltip on their icon: a UNO dialog has no icon buttons, but it has the
        same room for saying what pressing this does."""
        model = self._add('Button', name, 14, Label=label)
        if hint:
            model.setPropertyValue('HelpText', hint)
        if default:
            model.setPropertyValue('DefaultButton', True)
        self.actions[name] = action
        if blocking:  # a button that only closes the window stays usable during a call
            self.busy.append(name)
        return model

    def line(self):
        self._add('FixedLine', 'line%d' % self.y, 6)

    # --- state of the controls ---
    def control(self, name):
        return self.dialog.getControl(name)

    def value(self, name):
        return self.model.getByName(name).getPropertyValue('Text').strip()

    def label(self, name, text):
        self.model.getByName(name).setPropertyValue('Label', text)

    def fill(self, name, text):
        """Writes the text of a field (an Edit), where `label` writes a FixedText or a button."""
        self.model.getByName(name).setPropertyValue('Text', text)

    def focus(self, name):
        """Gives a control the keyboard focus. A UNO dialog has no live region: a text that
        changes is said by no screen reader, and what one reads out is the control the focus
        lands on. Moving it is therefore how this window says "look here" to someone who does
        not see it — the code that has just arrived, the field a refusal is about."""
        try:
            self.control(name).setFocus()
        except Exception:
            pass  # control gone with the window, or a toolkit that refuses: nothing is lost

    def show(self, name, visible):
        self.control(name).setVisible(visible)

    def enable(self, name, enabled):
        self.model.getByName(name).setPropertyValue('Enabled', enabled)

    def message(self, text):
        self.label('message', text)

    def set_busy(self, busy):
        for name in self.busy:
            try:
                self.enable(name, not busy)
            except Exception:
                pass  # control removed with the window

    # --- running ---
    def run(self):
        """Shows the window and waits for it to close: modal, as the login and document windows
        are — each is a question the student answers before going back to the text."""
        self._build()
        self.dialog.execute()
        self.closed = True
        self.dialog.dispose()
        return self.result

    def _build(self):
        """Puts the window on a peer, wired and loaded, short of showing it."""
        self.text('message', '', lines=2)
        # Right under the message, in both windows: what failed is said there, and the way to
        # report it is the next thing on the window, whatever was built above. Not blocking — it
        # opens a browser and calls nothing, and a call that never ends is a problem to report.
        self.button('report', t('report.problem'), self.report_problem, blocking=False,
                    hint=t('report.problemTipWriter'))
        self.model.setPropertyValue('Height', self.y + self.MARGIN)
        toolkit = self.ctx.ServiceManager.createInstanceWithContext('com.sun.star.awt.Toolkit', self.ctx)
        self.dialog.createPeer(toolkit, self.parent)
        for name in self.actions:
            self.control(name).addActionListener(self)
        for name in self.toggles:
            self.control(name).addItemListener(self)
        self._center()
        self.ready()

    def _center(self):
        try:
            parent = self.parent.getPosSize()
            here = self.dialog.getPosSize()
            self.dialog.setPosSize(parent.X + (parent.Width - here.Width) // 2,
                                   parent.Y + (parent.Height - here.Height) // 3, 0, 0, POS)
        except Exception:
            pass  # no parent window: LibreOffice places the window itself

    def close(self, result=None):
        self.result = result
        self.dialog.endExecute()

    def ready(self):
        """Called once the window is on screen (loading of what comes from the engine)."""

    def actionPerformed(self, event):
        action = self.actions.get(event.Source.getModel().Name)
        if not action:
            return
        try:
            action()
        except HttpError as err:
            self.message(error_text(err))
        except Exception as err:
            self.crashed('Certimens dialog', err)
            self.message(t('error.unexpected', message=err))

    def itemStateChanged(self, event):
        toggle = self.toggles.get(event.Source.getModel().Name)
        if not toggle:
            return
        try:
            toggle(bool(event.Selected))
        except Exception as err:
            self.crashed('Certimens dialog', err)
            self.message(t('error.unexpected', message=err))

    def disposing(self, event):
        """XItemListener inherits XEventListener: the window is torn down by close()."""

    def report_engine_url(self):
        """The engine address the report goes to, when it is not the stored one: None."""

    def report_problem(self):
        """Opens the engine's help form on a problem, prefilled with what the agent knows of
        itself (Engine.report_url). Nothing is sent from here: the student reads the block in the
        browser, and sends it or not."""
        self.open_url(self.engine.report_url(office_version(self.ctx), self.report_engine_url()))

    def open_url(self, url):
        # URIS_ONLY: the system opens an address, never a program or a file it would run.
        shell = self.ctx.ServiceManager.createInstanceWithContext('com.sun.star.system.SystemShellExecute', self.ctx)
        shell.execute(url, '', URIS_ONLY)

    def confirm(self, text):
        """Asks a yes/no question over this window, and says whether the answer was yes. Modal,
        on the UI thread, and it calls nothing: closing the box, or Enter, is a no."""
        box = query_box(self.ctx, self.dialog.getPeer(), self.model.getPropertyValue('Title'), text)
        try:
            return box.execute() == YES
        finally:
            box.dispose()

    def crashed(self, where, err):
        """An exception of this window's own code, caught where it would otherwise have reached
        LibreOffice or ended a thread unseen: counted in the agent's report (error.runtime). An
        HttpError is not one — the engine client has counted it already."""
        if self.engine is not None:
            self.engine.runtime_error(where, err)
        else:
            warn(where, err)

    def call(self, work, done, busy=None):
        """Runs an engine call off the UI thread, then hands the result to done(result, error)."""
        if busy:
            self.message(busy)
        self.set_busy(True)

        def task():
            error = None
            result = None
            try:
                result = work()
            except HttpError as err:
                error = err
            except Exception as err:  # unexpected: shown rather than swallowed
                self.crashed('Certimens dialog', err)
                error = HttpError(0, str(err) or t('error.unknown'), LOCAL)
            if self.closed:
                return
            try:
                self.set_busy(False)
                done(result, error)
            except Exception as err:
                self.crashed('Certimens dialog', err)

        threading.Thread(target=task, name='certimens-window', daemon=True).start()


class LoginWindow(Window):
    """Connecting this agent to a Certimens account, without ever asking for a password.

    The engine hands out a short code; the student types it into their Certimens space, where
    they sign in however they usually do — password, Google, or a launch from their Moodle. This
    window shows the code and waits. An account created through an external provider has no
    password at all, so there was nothing to type here; and a password box inside an office
    extension is the exact shape a counterfeit agent would take.
    """

    def __init__(self, ctx, parent, engine, note=''):
        super().__init__(ctx, parent, t('window.login'))
        self.engine = engine
        self.pairing = None
        self.polling = False
        # What the window that closed had to say — today, a sign-out whose revocation never
        # reached the engine, which leaves a token that lives for 180 days alive.
        self.note = note
        config = engine.config()
        self.text('intro', t('pair.intro'), lines=2)
        self.gap()
        # The code, hidden until one has been asked for; it is the one thing on this window that
        # has to be read off the screen and typed elsewhere. A read-only **field** under a label
        # rather than a bold text: a screen reader reads a field when the focus lands on it and
        # says nothing of a text that changed, and a field is what the code can be selected and
        # copied from. `ready` hides it; `pair` shows it and gives it the focus.
        code = self.field('code', t('pair.codeLabel'))
        code.setPropertyValue('ReadOnly', True)
        code.setPropertyValue('FontWeight', BOLD)
        self.text('waiting', '', lines=2)
        self.check('advanced', t('login.advanced'), self.show_advanced, hint=t('login.engineUrlHelp'))
        self.field('engineUrl', t('login.engineUrl'), config.get('engineUrl') or DEFAULT_ENGINE_URL)
        self.gap()
        self.button('login', t('pair.submit'), self.pair, default=True)
        self.button('cancel', t('common.close'), self.close, blocking=False)

    def ready(self):
        if self.note:
            self.message(self.note)
        self.show_code('')
        # The address stays filled in, hidden behind the checkbox: it only shows from the start
        # when it is not the default engine — an institution running its own.
        custom = (self.engine.config().get('engineUrl') or DEFAULT_ENGINE_URL) != DEFAULT_ENGINE_URL
        self.checked('advanced', custom)
        self.show_advanced(custom)
        # The window opens on the button it exists for, not on the "advanced" checkbox that
        # happens to be the first control able to take the focus.
        self.focus('login')

    def show_code(self, code):
        """The pairing code and its label, on screen only while there is a code to read."""
        self.fill('code', code)
        self.show('codeLabel', bool(code))
        self.show('code', bool(code))

    def report_engine_url(self):
        # The address typed in the window, not yet stored: a pairing that fails against an
        # institution's own engine is reported to that engine. Refused, it falls back to the
        # default one (engine.report_origin).
        return self.value('engineUrl') or None

    def show_advanced(self, shown):
        self.show('engineUrlLabel', shown)
        self.show('engineUrl', shown)

    def pair(self):
        """Asks the engine for a code, shows it, and starts waiting for it to be confirmed."""
        engine_url = self.value('engineUrl') or DEFAULT_ENGINE_URL
        # Refused here rather than on the sending thread: the student is in front of the
        # window, typing, and this is an address they can fix. The client refuses it too
        # (`engine.py`), which is what covers an address stored before this rule existed.
        if not engine_url_allowed(engine_url):
            self.message(t('error.engineUrlInsecure'))
            # The refusal is about a field that may be folded away: it is shown, and focused.
            self.checked('advanced', True)
            self.show_advanced(True)
            self.focus('engineUrl')
            return

        def done(pairing, error):
            if error:
                self.message(error_text(error))
                return
            self.pairing = pairing
            self.show_code(pairing['userCode'])
            self.label('waiting', t('pair.waitingAt', url=pairing['verificationUri']))
            self.message(t('pair.showCode'))
            # On the code: it is what has to be read now, and a screen reader says the field
            # the focus arrives on — its label, then the code.
            self.focus('code')
            self.poll()

        self.call(lambda: self.engine.start_pairing(engine_url), done, busy=t('pair.asking'))

    def poll(self):
        """Asks once whether the code has been confirmed, and keeps asking until it is.

        The waiting runs off the UI thread like every other engine call, and stops the moment the
        window closes — `call` drops a result whose window is gone, so nothing outlives it.
        """
        if self.closed or not self.pairing:
            return
        # A code that ran out no longer matters once its token is held: only adoption is left.
        if not self.pairing.get('token') and time.time() >= self.pairing['expiresAt']:
            self.pairing = None
            self.show_code('')
            self.message(t('pair.expired'))
            self.focus('login')
            return

        def done(me, error):
            if error:
                self.pairing = None
                self.show_code('')
                self.message(error_text(error))
                self.focus('login')
                return
            if me:
                self.close('logged-in')
                return
            self.poll()

        pairing = self.pairing

        def wanted():
            return not self.closed and self.pairing is pairing

        def work():
            # Kept on the pairing once handed out: the engine gives a token once, and the two
            # calls that adopt it can fail for a reason that has nothing to do with it. Dropped
            # there, it stayed alive at the engine with nobody left to revoke it.
            token = pairing.get('token') or self.engine.poll_pairing(pairing)
            if not token:
                # Nobody has confirmed yet: wait out the interval here rather than spinning the
                # UI thread on a timer the window would have to cancel — or what a 429 asked
                # for in its Retry-After, when it said (Engine.pairing_wait).
                time.sleep(self.engine.pairing_wait(pairing))
                return None
            pairing['token'] = token
            try:
                me = self.engine.adopt_token(pairing['engineUrl'], token, wanted,
                                             pairing.get('tokenId', ''), pairing.get('userId', ''))
            except HttpError as err:
                # The profile took no write: nobody is signed in, and asking again would not
                # change that. The token was handed out all the same, and only this window
                # holds it: it is revoked before the student is told.
                if err.code == STATE_UNWRITTEN:
                    self.engine.revoke(pairing, just_given=True)
                    raise
                # Only the engine saying this token is not one ends it. A 429 or a 5xx on the
                # two adoption calls says nothing of the token, and letting go of it there left
                # it alive for 180 days with nobody able to revoke it.
                if err.by_engine and err.status in (401, 403):
                    raise
                # Asked again at the next turn, for as long as the window stays open.
                time.sleep(pairing['interval'] if err.retry_after is None else err.retry_after)
                me = None
            if not me and not wanted():
                # The window was closed meanwhile: nobody is signed in by a window they left,
                # and nobody else holds this token.
                self.engine.revoke(pairing, just_given=True)
            return me

        self.call(work, done)


class DocumentWindow(Window):
    """The open document: its Certimens document, its assignment and sending the .docx.

    The layout is decided from what is known locally (does the document already have a file?);
    what comes from the engine — the file, the assignments — fills in afterwards.
    """

    def __init__(self, ctx, parent, agent, doc, note=''):
        super().__init__(ctx, parent, 'Certimens')
        self.note = note
        self.engine = agent.engine
        self.doc = doc
        self.sensor = agent.sensor(doc)
        self.doc_id = self.sensor.doc_id
        self.engine_id = self.engine.engine_id(self.doc_id) if self.doc_id else None
        self.file = None
        self.assignments = []

        # The name the engine computes; the e-mail when the account has none, or when the
        # engine is too old to send one.
        account = self.engine.config()
        who = account.get('displayName') or account.get('email') or ''
        self.text('who', t('account.connectedAs', name=who), height=9)
        # What stays true of the account for as long as the window is open, each on a line of
        # its own: the message line below is for what just happened, and is written over by the
        # next thing that does. A UNO dialog lays out by absolute position, so a line is built
        # only when it holds; `load` reopens the window when the engine's answer changes that.
        self.notes = self.engine.account_notes()
        expiry, exempt = self.notes
        if expiry:
            self.text('tokenExpires', expiry, lines=3)
        if exempt:
            self.text('exempt', exempt, lines=2)
        self.line()
        # Said once, right after LibreOffice has installed a new version. The extension manager
        # showed the release notes while updating and never shows them again; this is where the
        # student finds them afterwards, and the one line the other agents also say.
        updated = self.engine.updated_version(installed_version())
        if updated:
            self.text('updated', t('update.installed', version=updated), lines=2)
            self.button('releaseNotes', t('update.notes'), self.open_release_notes, blocking=False)
            self.line()
        if self.engine_id:
            self._linked_controls()
        else:
            self._create_controls()
        self.line()
        # The queue: empty while nothing waits, its room reserved all the same. The button is
        # hidden then (see refresh_sync), like `pick`.
        # Room for what waits and for why a document is refused, one under the other.
        self.text('sync', '', height=9, lines=4)
        self.button('sendNow', t('sync.sendNow'), self.send_now, hint=t('sync.sendNowTipWriter'))
        self.button('pause', self._pause_label(), self.toggle_pause, hint=self._pause_help())
        self.button('logout', t('account.logout'), self.logout, hint=t('account.logoutTip'))
        self.button('close', t('common.close'), self.close, default=True, blocking=False)

    def _create_controls(self):
        self.text('docLabel', t('doc.unlinked'), lines=1)
        self.gap()
        self.field('name', t('doc.name'), self.sensor.name)
        self.choice('assignment', t('assignment.fallbackTitle'))
        self.gap()
        self.button('create', t('doc.create'), self.create)

    def _linked_controls(self):
        self.text('name', self.sensor.name, bold=True)
        self.text('linked', t('doc.linked'), lines=1)
        # What the engine's read of the document says, filled by show_file: when it last
        # received a measurement, and whether the document is archived.
        self.text('received', '', height=9)
        self.text('archived', '', height=9)
        self.text('submitted', '', height=9)
        # Empty while the deadline is ahead, like uploadHint below: a UNO dialog lays out by
        # absolute position, so the room is reserved at build time or never.
        self.text('deadline', '', height=9, lines=2)
        self.gap()
        self.choice('assignment', t('assignment.fallbackTitle'))
        self.button('submit', t('doc.submit'), self.submit)
        self.gap()
        self.button('upload', t('upload.send'), self.upload)
        # Shown only where Writer's export is refused: the student picks the .docx himself.
        self.button('pick', t('upload.pick'), self.pick)
        self.text('uploadHint', '', height=9, lines=2)
        self.gap()
        self.button('open', t('doc.openInCertimens'), self.open_in_browser)
        # Shown only once the engine has said the document answers an assignment (show_file):
        # a document that answers none has no statement to offer.
        self.button('statement', t('statement.view'), self.open_statement, blocking=False)

    def ready(self):
        if self.engine_id:
            self.show('pick', False)
            self.show('statement', False)
        if self.note:
            self.message(self.note)
        elif self.engine.paused():
            self.message(t('pause.paused'))
        self.refresh_sync()
        self.load()

    # --- the queue ---
    def refresh_sync(self):
        """Says what waits and since when, and offers to send it now only when something
        does. Reads the state, calls nothing."""
        self.label('sync', self.engine.sync_text())
        self.show('sendNow', self.engine.waiting()[0] > 0)

    def send_now(self):
        """The drain of the minute loop, asked for by hand — off the UI thread like every
        engine call."""
        def done(status, error):
            self.refresh_sync()
            if error:
                self.message(error_text(error))
                return
            state = (status or {}).get('state')
            if state == 'auth_error':
                self.message(t('error.credentials'))
            elif state == 'offline' and not self.engine.retry_at():
                self.message(t('error.engineUnreachable', message=t('error.networkError')))
            else:
                # Sent, or held by a wait the line above already states.
                self.message('')

        self.call(self.engine.send_now, done)

    # --- suspending the measurement ---
    # The pause covers every document open in this LibreOffice, because it is the student who
    # pauses, not one document: the engine holds it, and every sensor reads it.
    def _pause_label(self):
        return t('pause.resume' if self.engine.paused() else 'pause.suspend')

    def _pause_help(self):
        return t('pause.resumeTip' if self.engine.paused() else 'pause.suspendTip')

    def toggle_pause(self):
        paused = not self.engine.paused()
        # The window in progress is closed before the pause: nothing measured is lost, and
        # nothing keeps accumulating behind a suspended sensor.
        if paused:
            self.sensor.flush('pause')
        self.engine.set_paused(paused)
        self.label('pause', self._pause_label())
        self.model.getByName('pause').setPropertyValue('HelpText', self._pause_help())
        self.message(t('pause.paused' if paused else 'pause.resumed'))

    # --- loading ---
    def load(self):
        def work():
            # An installation paired before the agent kept its token's expiry asks for it
            # here, once. Not having it is not a reason to show nothing else.
            try:
                self.engine.read_token_expiry()
            except HttpError:
                pass
            file = self.engine.doc_info(self.doc_id) if self.doc_id else None
            return file, self.engine.assignments()

        def done(result, error):
            self.refresh_sync()
            if error:
                self.message(error_text(error))
                return
            # These calls read the account (/api/auth/me) and, once, the token's expiry: when
            # what they say adds or removes a permanent line, the window is rebuilt with it.
            if self.engine.account_notes() != self.notes:
                self.close('reopen')
                return
            file, assignments = result
            self.assignments = assignments
            self.fill_assignments()
            if file:
                self.show_file(file)
            elif self.engine_id:
                # The file was deleted on the engine side: the window reopens on creation, and
                # it is that window that says why — a message written on this one closes with it.
                self.close(('reopen', t('doc.gone')))

        self.call(work, done, busy=t('common.loading'))

    def fill_assignments(self):
        control = self.control('assignment')
        control.removeItems(0, control.getItemCount())
        first = t('assignment.choose' if self.assignments else 'assignment.none')
        control.addItems(tuple([first] + [assignment_label(a) for a in self.assignments]), 0)
        current = (self.file or {}).get('assignment_id')
        position = next((i + 1 for i, a in enumerate(self.assignments) if a['id'] == current), 0)
        control.selectItemPos(position, True)

    def show_file(self, file):
        self.file = file
        # It goes into the path of the next call and into the address the browser is sent to:
        # taken from an answer only in the shape of an id, and the one already held otherwise.
        if valid_engine_id(file.get('id')):
            self.engine_id = file['id']
        # A copy handed in to an assignment whose deadline has gone by is finished work: the
        # engine refuses its name, its assignment and its content. The window says so and takes
        # those controls away, rather than offering a button whose refusal the student cannot
        # act on. Pushing the deadline reopens all three, and the next opening says so.
        # A document its author closed is over for good: same controls, and its own sentence.
        closed = self.engine.closed(self.doc_id)
        frozen = closed or deadline_passed(file.get('assignment_deadline'))
        self.label('name', file.get('name') or self.sensor.name)
        received, archived = document_notes(file)
        self.label('received', received)
        self.label('archived', archived)
        self.label('submitted', t('doc.submittedTo', title=file['assignment_title'])
                   if file.get('assignment_title') else t('doc.notSubmitted'))
        self.label('linked', '' if closed else t('doc.linked'))
        self.label('deadline', t('doc.closed') if closed else t('doc.deadlinePassed') if frozen else '')
        self.label('uploadHint', t('doc.alreadyUploaded') if file.get('content_type') and not frozen else '')
        self.label('submit', t('doc.changeAssignment' if file.get('assignment_id') else 'doc.submit'))
        for name in ('assignment', 'submit', 'upload', 'pick'):
            self.enable(name, not frozen)
        # The statement stays readable of a copy that is over: it is what was asked.
        self.show('statement', valid_statement_id(file.get('assignment_id')))

    def chosen_assignment(self):
        position = self.control('assignment').getSelectedItemPos()
        return self.assignments[position - 1] if position > 0 else None

    # --- actions ---
    def create(self):
        name = self.value('name') or self.sensor.name
        assignment = self.chosen_assignment()
        # A UNO list box has no disabled item: an assignment that can no longer take a copy is
        # listed and says so, and is turned down here (assignment_refusal).
        refusal = assignment_refusal(assignment) if assignment else ''
        if refusal:
            self.message(t('submit.refused', message=refusal))
            return
        assignment_id = assignment['id'] if assignment else None
        document_id = self.sensor.ensure_id()

        def work():
            engine_id, existed = self.engine.create_file(document_id, name, self.sensor.name,
                                                         self.sensor.source)
            if assignment_id:
                return self.engine.submit(engine_id, assignment_id), existed
            return self.engine.doc_info(document_id), existed

        def done(result, error):
            if error:
                self.message(error_text(error))
                return
            file, existed = result
            self.sensor.clear_infobar()
            # The document now exists: the file says which one it is, without waiting for the
            # next window to close.
            self.sensor.stamp_engine_document()
            if file and valid_engine_id(file.get('id')):
                self.engine_id = file['id']
            self.close(('reopen', t('create.existed' if existed else 'create.created')))

        self.call(work, done, busy=t('doc.creating'))

    def submit(self):
        assignment = self.chosen_assignment()
        if not assignment:
            self.message(t('assignment.required'))
            return
        refusal = assignment_refusal(assignment)
        if refusal:
            self.message(t('submit.refused', message=refusal))
            return
        assignment_id = assignment['id']

        def done(file, error):
            if error:
                self.message(t('submit.refused', message=error.message) if error.status == 403
                             else error_text(error))
                return
            self.show_file({**(self.file or {}), **file})
            self.message(t('submit.done'))

        self.call(lambda: self.engine.submit(self.engine_id, assignment_id), done, busy=t('submit.busy'))

    def upload(self):
        """One click: Writer exports the open document, and it goes to the engine."""
        try:
            document = export_docx(self.doc)
        except Exception as err:
            # Export refused: the student sends a .docx saved by hand instead.
            self.show('pick', True)
            self.message(t('upload.exportFailed', message=err))
            return
        self.send(document)

    def pick(self):
        document = pick_docx(self.ctx)
        if document:
            self.send(document)

    def send(self, document):
        def done(file, error):
            if error:
                self.message(error_text(error))
                if error.code == 'document_closed':
                    self.show_file({'id': self.engine_id, **(self.file or {})})
                return
            self.show_file({**(self.file or {}), **file})
            self.message(t('upload.doneWithSize', size=len(document) // 1024))

        self.call(lambda: self.engine.upload_docx(self.doc_id, document), done, busy=t('upload.busy'))

    def open_statement(self):
        """Asks for the statement of the assignment this document answers. This window is
        modal and the statement's is not: shown over this one, it could be neither read while
        writing nor even clicked. So this window closes, and `open_window` opens the statement
        beside the document. The identifier comes from the engine's read of the document and
        goes into a path: taken only in the shape of one."""
        assignment_id = (self.file or {}).get('assignment_id')
        if valid_statement_id(assignment_id):
            self.close(('statement', assignment_id))

    def open_release_notes(self):
        self.open_url(RELEASE_NOTES_URL)

    def open_in_browser(self):
        # /document/:id, the address the popup and the Word task pane open too.
        self.open_url('%s/document/%s' % (self.engine.config()['engineUrl'].rstrip('/'), self.engine_id))

    def logout(self):
        # The error argument is the window's own failure path; `result` is what the engine did
        # with the token. A revocation that did not land leaves a token that lives for 180 days
        # alive, and only the student can go and kill it, so it is said rather than swallowed.
        # The same goes for a profile nothing can be written to, where the session comes back.
        def done(result, error):
            revoked, written = result or (False, True)
            notes = [] if revoked else [t('account.loggedOutLocal')]
            if not written:
                notes.append(t('account.loggedOutUnwritten'))
            self.close(('logged-out', ' '.join(notes)))

        # Signing out seals and tries to send what is left, then clears the queue for good. With
        # windows already waiting — an engine out of reach — that may be measurements lost:
        # asked first, with the number as it is at this click. No is the default.
        waiting = self.engine.waiting()[0]
        if waiting and not self.confirm(t('account.logoutPending', count=waiting)):
            return
        self.call(self.engine.logout, done, busy=t('account.loggingOut'))


class StatementWindow(Window, XTopWindowListener):
    """The statement of the assignment a document answers: its title, when it is due, what the
    teacher wrote, and its handouts.

    The description is HTML a teacher wrote; it is shown as **text** (statement.py), in a
    read-only field — a UNO dialog renders no markup, and nothing from the engine is given the
    chance to be any. A field rather than a label so that it scrolls, can be selected and
    copied, and is read out by a screen reader when the focus lands on it: every answer of the
    load — the statement, "the exam has not started", "not available" — is written there.

    A handout is downloaded under the token, written to a folder of this user's own, and handed
    to the system's viewer as an address (URIS_ONLY) — and only for the types a teacher may
    attach (`handout_file_name`): opening a file is how a system runs a program.

    **Not modal**, alone among this agent's windows (`open`, where the others `run`): the point
    of a statement is to be read while writing, and a modal dialog takes the keyboard from
    Writer for as long as it is open. It stays beside the document until the student closes it,
    the document closes or the account signs out (`open_statement`, `Agent`). Nobody waits on
    it, so nothing disposes of it but `close` — which the window's own close button reaches
    through `windowClosing`: a dialog that is not executed does not close itself.
    """

    WIDTH = 300

    def __init__(self, ctx, parent, engine, assignment_id, on_close=None):
        super().__init__(ctx, parent, t('statement.title'))
        self.engine = engine
        self.assignment_id = assignment_id
        self.on_close = on_close
        self.attachments = []
        self.text('statementLabel', t('statement.title'), height=9)
        self._add('Edit', 'statement', 130, Text=t('statement.loading'), MultiLine=True, ReadOnly=True,
                  VScroll=True)
        self.gap()
        self.choice('attachment', t('statement.attachments'))
        self.button('openAttachment', t('statement.openSelected'), self.open_attachment)
        self.gap()
        self.button('close', t('common.close'), self.close, default=True, blocking=False)

    def ready(self):
        self.show_attachments([])
        self.load()

    def open(self):
        """Shows the window and returns at once: Writer keeps the keyboard."""
        self._build()
        self.dialog.addTopWindowListener(self)
        self.dialog.setVisible(True)

    def close(self, result=None):
        """Takes the window down, once: by its button, its title bar, the document that
        closes or the account that signs out. An answer of the engine that comes back
        afterwards finds `closed` and touches nothing (`Window.call`)."""
        if self.closed:
            return
        self.closed = True
        try:
            self.dialog.dispose()
        except Exception:
            pass  # gone with its document already
        if self.on_close:
            self.on_close(self)

    # XTopWindowListener: only the request to close is acted on.
    def windowClosing(self, event):
        self.close()

    def windowOpened(self, event):
        pass

    def windowClosed(self, event):
        pass

    def windowMinimized(self, event):
        pass

    def windowNormalized(self, event):
        pass

    def windowActivated(self, event):
        pass

    def windowDeactivated(self, event):
        pass

    def show_attachments(self, attachments):
        """The list of handouts and its button, there only when there is something to open."""
        self.attachments = attachments
        control = self.control('attachment')
        control.removeItems(0, control.getItemCount())
        control.addItems(tuple(attachment_label(a) for a in attachments), 0)
        if attachments:
            control.selectItemPos(0, True)
        for name in ('attachmentLabel', 'attachment', 'openAttachment'):
            self.show(name, bool(attachments))

    def load(self):
        def done(statement, error):
            self.message('')
            if error:
                # Not started yet, or gone; an engine that does not let an agent read it; and
                # everything else, which is a failure and says which.
                self.fill('statement', t('statement.unavailable') if error.status == 404
                          else t('statement.refused') if error.status == 403
                          else t('statement.failed', message=error_text(error)))
            else:
                self.fill('statement', statement_page(statement))
                self.show_attachments(statement['attachments'])
            self.focus('statement')

        self.call(lambda: self.engine.read_statement(self.assignment_id), done)

    def open_attachment(self):
        position = self.control('attachment').getSelectedItemPos()
        if not 0 <= position < len(self.attachments):
            return
        attachment = self.attachments[position]
        name = handout_file_name(attachment['name'])
        if not name:
            # Not a type this agent hands to the system: nothing is downloaded.
            self.message(t('statement.attachmentType', name=attachment['name']))
            return

        def done(content, error):
            if error:
                # The engine refuses the handouts of an exam until the teacher starts it.
                self.message(t('statement.waiting') if error.code == 'exam_not_started'
                             else t('statement.attachmentFailed', message=error_text(error)))
                return
            try:
                self.open_url(uno.systemPathToFileUrl(write_handout(name, content)))
                self.message('')
            except Exception as err:  # a folder that cannot be written, a system with no viewer
                self.message(t('statement.attachmentFailed', message=err))

        self.call(lambda: self.engine.read_attachment(self.assignment_id, attachment['id']), done,
                  busy=t('common.loading'))


def write_handout(name, content, folder=None):
    """Writes a handout where the system's viewer can read it, and returns its path: a folder
    made for it, that only this user enters, and a file nobody else reads and nothing can run.
    Created, never opened over something that was there. Left behind for the system to clear
    with its temporary files — the viewer may still hold it long after the window has closed."""
    path = os.path.join(tempfile.mkdtemp(prefix='certimens-', dir=folder), name)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as handle:
        handle.write(content)
    return path


def open_statement(ctx, agent, doc, parent, assignment_id):
    """Opens the statement window of a document, beside it and without waiting for it.

    One per document, kept by the agent (`Agent.statements`, by the document's RuntimeUID) so
    that it can be closed with the document or with the account: asking again replaces the one
    that was open, which is also how a statement is read again.
    """
    key = doc.getPropertyValue('RuntimeUID')
    previous = agent.statements.pop(key, None)
    if previous:
        previous.close()

    def closed(window):
        if agent.statements.get(key) is window:
            del agent.statements[key]

    window = StatementWindow(ctx, parent, agent.engine, assignment_id, closed)
    agent.statements[key] = window
    window.open()


def open_window(ctx, agent, doc):
    """The Certimens menu and the info bar of an unlinked document both land here."""
    try:
        parent = doc.getCurrentController().getFrame().getContainerWindow()
    except Exception:
        parent = None
    # What the window that just closed has to say on the one that opens after it: a note is
    # shown once, by whichever window comes next, and forgotten only once a window has had it.
    note = ''
    while True:
        if not agent.engine.logged_in():
            if LoginWindow(ctx, parent, agent.engine, note).run() != 'logged-in':
                return
            note = ''
        # The window is rebuilt when the document gains its file (the layout changes) and when
        # the student logs out (the login window comes back).
        result = DocumentWindow(ctx, parent, agent, doc, note).run()
        note = ''
        if isinstance(result, tuple):
            result, note = result
        if result == 'statement':
            # « Voir l’énoncé »: the note is the assignment's identifier.
            open_statement(ctx, agent, doc, parent, note)
            return
        if result not in ('reopen', 'logged-out'):
            return
