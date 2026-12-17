"""What dialogs.py wires to the Certimens windows, without LibreOffice.

dialogs.py is UNO glue: its windows only mean something on a screen, and what they look like is
TESTING.md's to check by hand. Three things in it are rules all the same, held here against
doubles of `uno`: where the report button sits (right under the message, in both windows,
since both are built by `Window.run`), what it opens and how (SystemShellExecute, URIS_ONLY),
and how LibreOffice's version is read. The block itself is engine.py's, tested in
test_engine.py.
"""

import os
import shutil
import stat
import sys
import tempfile
import threading
import time
import types
import unittest
import urllib.parse
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src', 'pythonpath'))

URIS_ONLY = 1
BUTTONS_YES_NO = 3
DEFAULT_BUTTON_NO = 0x40000
YES = 2
NO = 3


def _import_dialogs():
    """dialogs.py imported against doubles of `uno` of its own, and whatever stood in their place
    put back afterwards: test_sensor.py installs other doubles, and keeps those it finds."""
    names = ('uno', 'unohelper', 'com', 'com.sun', 'com.sun.star', 'com.sun.star.awt')
    saved = {name: sys.modules.get(name) for name in names}
    doubles = {name: types.ModuleType(name) for name in names}
    constants = {'com.sun.star.system.SystemShellExecuteFlags.URIS_ONLY': URIS_ONLY,
                 'com.sun.star.awt.MessageBoxButtons.BUTTONS_YES_NO': BUTTONS_YES_NO,
                 'com.sun.star.awt.MessageBoxButtons.DEFAULT_BUTTON_NO': DEFAULT_BUTTON_NO,
                 'com.sun.star.awt.MessageBoxResults.YES': YES}
    doubles['uno'].getConstantByName = lambda name: constants.get(name, 1000)
    doubles['uno'].Enum = lambda type_name, value: (type_name, value)
    doubles['uno'].createUnoStruct = lambda name: types.SimpleNamespace()
    doubles['uno'].systemPathToFileUrl = lambda path: 'file://' + path
    doubles['unohelper'].Base = type('Base', (), {})
    for name in ('XActionListener', 'XItemListener', 'XTopWindowListener'):
        setattr(doubles['com.sun.star.awt'], name, type(name, (), {}))
    sys.modules.update(doubles)
    try:
        from certimens_agent import dialogs
    finally:
        for name, previous in saved.items():
            if previous is None:
                del sys.modules[name]
            else:
                sys.modules[name] = previous
    return dialogs


dialogs = _import_dialogs()
from certimens_agent import i18n  # noqa: E402 — imported by dialogs, after its doubles


class ControlModel:
    def __init__(self, kind):
        self.kind = kind
        self.props = {}

    def setPropertyValue(self, name, value):
        self.props[name] = value

    def getPropertyValue(self, name):
        return self.props[name]


class DialogModel(ControlModel):
    def __init__(self):
        super().__init__('Dialog')
        self.order = []
        self.controls = {}

    def createInstance(self, service):
        return ControlModel(service.rsplit('.', 1)[1])

    def insertByName(self, name, model):
        model.props['Name'] = name
        self.order.append(name)
        self.controls[name] = model

    def getByName(self, name):
        return self.controls[name]


class Control:
    def __init__(self):
        self.listeners = []
        self.visible = True
        self.focused = 0
        self.items = []
        self.selected = 0

    def setFocus(self):
        self.focused += 1

    def addActionListener(self, listener):
        self.listeners.append(listener)

    addItemListener = addActionListener

    def setVisible(self, visible):
        self.visible = visible

    def getItemCount(self):
        return len(self.items)

    def removeItems(self, position, count):
        del self.items[position:position + count]

    def addItems(self, items, position):
        self.items[position:position] = list(items)

    def selectItemPos(self, position, selected):
        self.selected = position

    def getSelectedItemPos(self):
        return self.selected


class Dialog:
    def __init__(self):
        self.controls = {}
        # What was asked of the window itself: whether it was executed (modal) or only shown,
        # who listens for its title bar, and how many times it was disposed of.
        self.executed = 0
        self.visible = False
        self.top_listeners = []
        self.disposed = 0

    def setVisible(self, visible):
        self.visible = visible

    def addTopWindowListener(self, listener):
        self.top_listeners.append(listener)

    def setModel(self, model):
        self.model = model

    def createPeer(self, toolkit, parent):
        pass

    def getControl(self, name):
        return self.controls.setdefault(name, Control())

    def getPeer(self):
        return 'peer'

    def endExecute(self):
        pass

    def execute(self):
        self.executed += 1

    def dispose(self):
        self.disposed += 1
        self.visible = False


class MessageBox:
    def __init__(self, toolkit, *built):
        self.toolkit = toolkit
        self.built = built
        self.disposed = False

    def execute(self):
        return self.toolkit.answer

    def dispose(self):
        self.disposed = True


class Toolkit:
    """The message boxes the windows ask for, and what the student answers to them."""

    def __init__(self):
        self.boxes = []
        self.answer = NO

    def createMessageBox(self, *built):
        self.boxes.append(MessageBox(self, *built))
        return self.boxes[-1]


class Shell:
    def __init__(self):
        self.opened = []

    def execute(self, url, arguments, flags):
        self.opened.append((url, arguments, flags))


class Context:
    """createInstanceWithContext for the services the windows ask for, and nothing else."""

    def __init__(self, product=None, broken=False):
        self.shell = Shell()
        self.toolkit = Toolkit()
        self.product = {'ooSetupVersionAboutBox': '7.4.7.2', 'ooSetupVersion': '7.4'} if product is None else product
        self.broken = broken
        self.ServiceManager = self

    def createInstanceWithContext(self, service, ctx):
        if service == 'com.sun.star.awt.UnoControlDialogModel':
            return DialogModel()
        if service == 'com.sun.star.awt.UnoControlDialog':
            return Dialog()
        if service == 'com.sun.star.system.SystemShellExecute':
            return self.shell
        if service == 'com.sun.star.awt.Toolkit':
            return self.toolkit
        if service == 'com.sun.star.configuration.ConfigurationProvider':
            if self.broken:
                raise RuntimeError('no configuration')
            return self
        return types.SimpleNamespace()

    def createInstanceWithArguments(self, service, arguments):
        # The product's node, and no other: an absent one would read as an unknown version.
        product = self.product if arguments[0].Value == '/org.openoffice.Setup/Product' else {}
        return types.SimpleNamespace(hasByName=lambda name: name in product, getByName=product.__getitem__)


class Engine:
    def __init__(self):
        self.asked = []

    def report_url(self, office_version='', engine_url=None):
        self.asked.append((office_version, engine_url))
        return 'https://monespace.certimens.fr/#report?kind=problem&details=' + urllib.parse.quote(
            'host: LibreOffice %s' % office_version, safe='')


class ReportButtonTest(unittest.TestCase):
    def window(self, ctx=None, cls=None):
        window = (cls or dialogs.Window)(ctx or Context(), None, 'Certimens')
        window.engine = Engine()
        return window

    def test_right_under_the_message_in_every_window(self):
        window = self.window()
        window.button('close', 'Fermer', window.close, blocking=False)
        window.run()
        self.assertEqual(window.model.order[-2:], ['message', 'report'])
        report = window.model.getByName('report')
        self.assertEqual(report.kind, 'UnoControlButtonModel')
        self.assertEqual(report.props['Label'], dialogs.t('report.problem'))
        self.assertEqual(report.props['HelpText'], dialogs.t('report.problemTipWriter'))
        # Wired like every button, and usable while a call is on its way.
        self.assertIn(window, window.dialog.getControl('report').listeners)
        self.assertNotIn('report', window.busy)

    def test_opens_the_report_through_the_system_shell_and_only_as_an_address(self):
        ctx = Context()
        window = self.window(ctx)
        window.run()
        window.actionPerformed(types.SimpleNamespace(Source=types.SimpleNamespace(
            getModel=lambda: types.SimpleNamespace(Name='report'))))
        self.assertEqual(window.engine.asked, [('7.4.7.2', None)])
        self.assertEqual(ctx.shell.opened, [(
            'https://monespace.certimens.fr/#report?kind=problem&details=host%3A%20LibreOffice%207.4.7.2',
            '', URIS_ONLY)])

    def test_the_login_window_reports_to_the_address_typed_in_it(self):
        window = dialogs.LoginWindow.__new__(dialogs.LoginWindow)
        window.ctx, window.engine = Context(), Engine()
        window.value = lambda name: {'engineUrl': 'https://moteur.univ.fr'}[name]
        window.report_problem()
        self.assertEqual(window.engine.asked, [('7.4.7.2', 'https://moteur.univ.fr')])
        window.value = lambda name: ''
        window.report_problem()
        self.assertEqual(window.engine.asked[-1], ('7.4.7.2', None))


class LoginEngine:
    """The engine client as the login window reads it: a stored address, and a code to hand out."""

    def __init__(self, engine_url=''):
        self.engine_url = engine_url

    def config(self):
        return {'engineUrl': self.engine_url}

    @staticmethod
    def start_pairing(engine_url):
        return {'engineUrl': engine_url, 'userCode': 'CDFH-JKMN', 'interval': 0,
                'verificationUri': 'https://monespace.certimens.fr/pair', 'expiresAt': time.time() + 600}


class LoginWindowAccessTest(unittest.TestCase):
    """What the login window owes someone who does not see it. A UNO dialog has no live region:
    a text that changes is said by no screen reader, and the one thing that is read out is the
    control the focus lands on. What a real screen reader then says is TESTING.md's to hear."""

    def window(self, engine_url=''):
        window = dialogs.LoginWindow(Context(), None, LoginEngine(engine_url))
        window.turns = []
        window.call = lambda work, done, busy=None: window.turns.append((work, done))
        window.poll = lambda: None
        window.run()
        return window

    def test_the_code_is_a_labelled_read_only_field_hidden_until_there_is_one(self):
        window = self.window()
        order = window.model.order
        # The label right before its field: that order is what ties the two for a screen reader.
        self.assertEqual(order.index('code'), order.index('codeLabel') + 1)
        code = window.model.getByName('code')
        self.assertEqual(code.kind, 'UnoControlEditModel')
        self.assertIs(code.props['ReadOnly'], True)
        self.assertEqual(window.model.getByName('codeLabel').props['Label'], dialogs.t('pair.codeLabel'))
        self.assertFalse(window.dialog.getControl('code').visible)
        self.assertFalse(window.dialog.getControl('codeLabel').visible)

    def test_the_window_opens_on_its_button_and_the_code_takes_the_focus_when_it_arrives(self):
        window = self.window()
        self.assertEqual(window.dialog.getControl('login').focused, 1)
        window.pair()
        work, done = window.turns.pop(0)
        done(work(), None)
        self.assertEqual(code_of(window), 'CDFH-JKMN')
        self.assertTrue(window.dialog.getControl('code').visible)
        self.assertTrue(window.dialog.getControl('codeLabel').visible)
        self.assertEqual(window.dialog.getControl('code').focused, 1)

    def test_a_code_that_ran_out_goes_and_the_focus_returns_to_the_button(self):
        window = self.window()
        window.pair()
        work, done = window.turns.pop(0)
        done(work(), None)
        window.pairing['expiresAt'] = time.time() - 1
        # The double's `execute` returns at once, and `run` then marks the window closed: it is
        # reopened here, as it is for the whole time a student looks at it.
        window.closed = False
        dialogs.LoginWindow.poll(window)
        self.assertEqual(code_of(window), '')
        self.assertFalse(window.dialog.getControl('code').visible)
        self.assertEqual(window.dialog.getControl('login').focused, 2)

    def test_a_refused_address_is_shown_and_focused_even_when_it_was_folded_away(self):
        window = self.window()
        self.assertFalse(window.dialog.getControl('engineUrl').visible, 'the default engine: folded')
        window.model.getByName('engineUrl').setPropertyValue('Text', 'http://moteur.univ.fr')
        window.pair()
        self.assertEqual(window.turns, [], 'no call is made to an address the agent refuses')
        self.assertEqual(window.model.getByName('message').props['Label'], dialogs.t('error.engineUrlInsecure'))
        self.assertEqual(window.model.getByName('advanced').props['State'], 1)
        self.assertTrue(window.dialog.getControl('engineUrl').visible)
        self.assertEqual(window.dialog.getControl('engineUrl').focused, 1)

    def test_every_field_and_list_has_its_label_right_before_it(self):
        engine = WindowEngine()
        engine.linked = None
        sensor = types.SimpleNamespace(doc_id='doc1', name='Mémoire', source='')
        agent = types.SimpleNamespace(engine=engine, sensor=lambda doc: sensor)
        for window in (self.window(), dialogs.DocumentWindow(Context(), None, agent, object())):
            order = window.model.order
            for name in order:
                if window.model.getByName(name).kind in ('UnoControlEditModel', 'UnoControlListBoxModel'):
                    with self.subTest(window=type(window).__name__, control=name):
                        label = window.model.getByName(order[order.index(name) - 1])
                        self.assertEqual(label.kind, 'UnoControlFixedTextModel')
                        self.assertTrue(label.props['Label'].strip())
            self.assertTrue(window.model.props['Title'].strip())


def code_of(window):
    return window.model.getByName('code').props['Text']


def refused(status):
    """A refusal the engine wrote itself, as opposed to a proxy's."""
    err = dialogs.HttpError(status, 'refused')
    err.by_engine = True
    return err


class PairingEngine:
    """The engine of a pairing: a token handed out once, then what each adoption answers."""

    def __init__(self, adoptions):
        self.adoptions = list(adoptions)
        # What the next polls answer; once spent, the token.
        self.tokens = []
        self.polled = 0
        self.adopted = []
        self.revoked = []

    def poll_pairing(self, pairing):
        self.polled += 1
        return self.tokens.pop(0) if self.tokens else 'api1'

    def revoke(self, config, just_given=False):
        self.revoked.append((config['engineUrl'], config['token'], just_given))
        return True

    @staticmethod
    def pairing_wait(pairing):
        asked = pairing.pop('retryAfter', None)
        return asked if asked is not None else pairing['interval']

    def adopt_token(self, engine_url, token, wanted, token_id, user_id):
        self.adopted.append((engine_url, token))
        answer = self.adoptions.pop(0)
        if callable(answer):
            answer = answer()
        if not wanted():
            return None
        if isinstance(answer, Exception):
            raise answer
        return answer


class PairingPollTest(unittest.TestCase):
    """The token the engine gave is given once, and it lives for months: the window lets go of
    it only when the engine says it is not one."""

    def window(self, adoptions):
        """A login window waiting on a code, its engine calls kept as turns to play by hand."""
        window = dialogs.LoginWindow.__new__(dialogs.LoginWindow)
        window.engine = PairingEngine(adoptions)
        window.closed = False
        window.result = None
        window.pairing = {'engineUrl': 'https://moteur.univ.fr', 'userCode': 'CDFH-JKMN', 'interval': 0,
                          'expiresAt': time.time() + 600}
        window.said = []
        window.turns = []
        window.label = lambda name, text: None
        # What the window shows of the code and where it puts the focus, kept to be read.
        window.codes = []
        window.focused = []
        window.show_code = window.codes.append
        window.focus = window.focused.append
        window.message = window.said.append
        window.close = lambda result=None: setattr(window, 'result', result)
        window.call = lambda work, done, busy=None: window.turns.append((work, done))
        return window

    def turn(self, window):
        """One engine call and its result, as Window.call hands them over."""
        work, done = window.turns.pop(0)
        try:
            done(work(), None)
        except dialogs.HttpError as err:
            done(None, err)

    def test_only_a_token_the_engine_refuses_ends_the_pairing(self):
        me = {'email': 'a@b.fr'}
        window = self.window([dialogs.HttpError(503, 'unavailable'), dialogs.HttpError(429, 'too many'), me])
        window.poll()
        for status in (503, 429):
            with self.subTest(status=status):
                self.turn(window)
                # Kept, with its token, and asked again.
                self.assertIsNotNone(window.pairing)
                self.assertEqual(window.pairing['token'], 'api1')
                self.assertEqual(len(window.turns), 1)
                self.assertEqual(window.said, [])
        # The code runs out while the token is held: nothing of it is left to expire, only
        # the adoption is.
        window.pairing['expiresAt'] = time.time() - 1
        window.poll()
        self.assertIsNotNone(window.pairing)
        self.assertEqual(window.said, [])
        self.turn(window)
        self.assertEqual(window.result, 'logged-in')
        # The engine gives a token once: it was asked for once, and adopted until it took.
        self.assertEqual(window.engine.polled, 1)
        self.assertEqual(window.engine.adopted, [('https://moteur.univ.fr', 'api1')] * 3)

        # A code that ran out with no token held is still an expired code.
        window = self.window([])
        window.pairing['expiresAt'] = time.time() - 1
        window.poll()
        self.assertIsNone(window.pairing)
        self.assertEqual(window.said, [dialogs.t('pair.expired')])

        # And the engine saying the token is not one ends it, with what it said.
        window = self.window([refused(401)])
        window.poll()
        self.turn(window)
        self.assertIsNone(window.pairing)
        self.assertEqual(window.turns, [])
        self.assertEqual(len(window.said), 1)
        self.assertIsNone(window.result)

    def test_a_proxy_that_refuses_does_not_end_the_pairing(self):
        window = self.window([dialogs.HttpError(403, 'blocked'), {'email': 'a@b.fr'}])
        window.poll()
        self.turn(window)
        self.assertEqual(window.pairing['token'], 'api1')
        self.turn(window)
        self.assertEqual(window.result, 'logged-in')

    def test_a_window_closed_meanwhile_signs_nobody_in_and_leaves_no_token_alive(self):
        """The engine hands the token to this window alone: left there, it lived for 180 days
        with nobody able to revoke it — or signed in a student who had given up."""
        def closing(answer):
            def adoption():
                window.closed = True
                if isinstance(answer, Exception):
                    raise answer
                return answer
            return adoption

        for name, answer in (('adopted', {'email': 'a@b.fr'}), ('not yet', dialogs.HttpError(503, 'down'))):
            with self.subTest(adoption=name):
                window = self.window([closing(answer)])
                window.poll()
                work, _ = window.turns.pop(0)
                self.assertIsNone(work())
                self.assertEqual(window.engine.revoked, [('https://moteur.univ.fr', 'api1', True)])

    def test_a_poll_waits_what_the_limiter_asked_for_then_its_interval_again(self):
        """The waiting is Engine.pairing_wait's to decide (test_engine.py): the window sleeps
        what it says, on the worker, and nothing else."""
        window = self.window([{'email': 'a@b.fr'}])
        window.engine.tokens = [None, None]
        window.pairing['interval'] = 5
        window.pairing['retryAfter'] = 42
        slept = []
        sleep, dialogs.time.sleep = dialogs.time.sleep, slept.append
        try:
            window.poll()
            self.turn(window)
            self.turn(window)
            self.turn(window)
        finally:
            dialogs.time.sleep = sleep
        self.assertEqual(slept, [42, 5])
        self.assertEqual(window.result, 'logged-in')


class PairingTheProfileCannotKeepTest(unittest.TestCase):
    """A token adopted into a profile that takes no write signs nobody in: the window revokes
    it — nobody else holds it — and says why, in a sentence that is not about the network."""

    window = PairingPollTest.window
    turn = PairingPollTest.turn

    def test_the_token_is_revoked_and_the_student_told(self):
        unwritten = dialogs.HttpError(0, dialogs.t('error.stateUnwritten'), dialogs.STATE_UNWRITTEN)
        window = self.window([unwritten])
        window.poll()
        self.turn(window)
        self.assertEqual(window.engine.revoked, [('https://moteur.univ.fr', 'api1', True)])
        self.assertIsNone(window.pairing)
        self.assertEqual(window.turns, [])
        said = dialogs.t('error.stateUnwritten')
        self.assertEqual(window.said, [said[:1].upper() + said[1:] + '.'])
        self.assertIsNone(window.result)


class WindowEngine:
    """The engine client as the document window reads it: states, and calls it records."""

    def __init__(self):
        self.asked = []
        self.notes = ('', '')
        self.queue = (0, None)
        self.line = ''
        self.retry = None
        self.status = {'state': 'synced'}
        self.file = {'id': 'f1', 'name': 'Mémoire'}
        self.linked = 'f1'
        self.over = False
        # What a sign-out returns: the token is dead, this machine's file says so.
        self.ended = (True, True)

    def config(self):
        return {'engineUrl': 'https://monespace.certimens.fr', 'email': 'a@b.fr', 'displayName': 'A B'}

    def engine_id(self, document_id):
        return self.linked

    def closed(self, document_id):
        return self.over

    def updated_version(self, version):
        return ''

    def paused(self):
        return False

    def account_notes(self):
        return self.notes

    def sync_text(self):
        return self.line

    def waiting(self):
        return self.queue

    def retry_at(self):
        return self.retry

    def read_token_expiry(self):
        self.asked.append('read_token_expiry')

    def doc_info(self, document_id):
        self.asked.append('doc_info')
        return self.file

    def assignments(self):
        self.asked.append('assignments')
        return []

    def send_now(self):
        self.asked.append('send_now')
        return self.status

    def logout(self):
        self.asked.append('logout')
        return self.ended


class AssignmentPickerTest(unittest.TestCase):
    """One line per assignment, and the refusal a UNO list box makes on the way out, since it
    has no disabled item. The order is the other agents': a passed deadline first, then a
    door the deadline does not explain (`mine_can_hand_in`), then a timed exam."""

    NOW = datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc)
    PAST = '2026-12-01T12:00:00Z'
    AHEAD = '2026-12-20T12:00:00.123456789Z'

    def setUp(self):
        i18n.set_language('fr')
        self.addCleanup(i18n.set_language, 'fr')

    def label(self, **assignment):
        return dialogs.assignment_label({'id': 'a1', 'title': 'Mémoire', **assignment}, self.NOW)

    def refusal(self, **assignment):
        return dialogs.assignment_refusal({'id': 'a1', 'title': 'Mémoire', **assignment}, self.NOW)

    def date(self, raw):
        return dialogs.read_instant(raw).astimezone().strftime(dialogs.t('assignment.dateFormat'))

    def test_each_door_has_its_line_in_order(self):
        t = dialogs.t
        ahead, past = self.date(self.AHEAD), self.date(self.PAST)
        self.assertEqual(self.label(deadline=self.AHEAD), t('assignment.due', title='Mémoire', date=ahead))
        self.assertEqual(self.label(deadline=None), 'Mémoire')
        self.assertEqual(self.label(deadline=self.PAST, mine_can_hand_in=False, exam_minutes=90),
                         t('assignment.overdue', title='Mémoire', date=past))
        self.assertEqual(self.label(deadline=self.AHEAD, mine_can_hand_in=False, exam_minutes=90),
                         t('assignment.closed', title='Mémoire'))
        self.assertEqual(self.label(deadline=self.AHEAD, mine_can_hand_in=True, exam_minutes=90.0),
                         t('assignment.exam', title='Mémoire', minutes=90, date=ahead))
        # Absent, null or anything but a number is not an exam.
        for minutes in (None, '90', True):
            with self.subTest(minutes=minutes):
                self.assertEqual(self.label(deadline=self.AHEAD, exam_minutes=minutes),
                                 t('assignment.due', title='Mémoire', date=ahead))
        # An exam without a deadline has no date to show, rather than a dash standing for one.
        self.assertEqual(self.label(deadline=None, exam_minutes=45),
                         t('assignment.examNoDate', title='Mémoire', minutes=45))

    def test_an_exam_says_where_it_is_written(self):
        t = dialogs.t
        ahead = self.date(self.AHEAD)
        # Writer is on the teacher's list: the exam can be written here.
        self.assertEqual(self.label(deadline=None, exam_minutes=45, exam={'agents': ['webapp', 'libreoffice']}),
                         'Mémoire — examen de 45 min, peut s’écrire ici')
        self.assertEqual(self.label(deadline=self.AHEAD, exam_minutes=90, exam={'agents': ['libreoffice']}),
                         t('assignment.examHere', title='Mémoire', minutes=90, date=ahead))
        # Not on the list, no list, or rules of another shape: the Certimens editor.
        for exam in ({'agents': ['webapp', 'word']}, {'agents': ['webapp']}, None, {}, {'agents': 'libreoffice'},
                     'libreoffice', {'agents': []}):
            with self.subTest(exam=exam):
                self.assertEqual(self.label(deadline=None, exam_minutes=45, exam=exam),
                                 t('assignment.examNoDate', title='Mémoire', minutes=45))
        # A closed door is said before anything of the exam.
        self.assertEqual(self.label(deadline=self.AHEAD, exam_minutes=90, mine_can_hand_in=False,
                                    exam={'agents': ['libreoffice']}), t('assignment.closed', title='Mémoire'))
        # Work that is not an exam is not worded as one, whatever it carries.
        self.assertEqual(self.label(deadline=None, exam={'agents': ['libreoffice']}), 'Mémoire')

    def test_only_a_passed_deadline_or_an_explicit_false_refuses(self):
        t = dialogs.t
        self.assertEqual(self.refusal(deadline=self.AHEAD), '')
        # An answer without the field closes nothing; an exam stays selectable.
        self.assertEqual(self.refusal(deadline=self.AHEAD, mine_can_hand_in=None, exam_minutes=60), '')
        self.assertEqual(self.refusal(deadline=self.AHEAD, mine_can_hand_in=False), t('error.notEnrolled'))
        self.assertEqual(self.refusal(deadline=self.PAST, mine_can_hand_in=False), t('error.deadlinePassed'))

    def test_a_deadline_with_nine_digits_of_fraction_is_read(self):
        """`datetime.fromisoformat` refuses it before Python 3.11 — the Python LibreOffice
        bundles —, and an unreadable deadline let an overdue assignment be picked."""
        self.assertTrue(dialogs.deadline_passed('2026-12-01T12:00:00.123456789Z', self.NOW))
        self.assertFalse(dialogs.deadline_passed('2026-12-20T12:00:00.123456789+01:00', self.NOW))
        for unreadable in (None, '', 'tomorrow', 12):
            self.assertFalse(dialogs.deadline_passed(unreadable, self.NOW))


class DocumentWindowTest(unittest.TestCase):
    """The lines and the two gestures the document window adds: what stays true of the account,
    the queue and « Envoyer maintenant », the question before a sign-out that would lose
    windows, and what the engine's read of the document says. The rules are engine.py's; what
    is held here is where they are shown and that no call runs on the UI thread."""

    def window(self, engine=None, ctx=None):
        """A document window on screen, its engine calls kept as turns to play by hand."""
        engine = engine or WindowEngine()
        sensor = types.SimpleNamespace(doc_id='doc1', name='Mémoire', source='')
        agent = types.SimpleNamespace(engine=engine, sensor=lambda doc: sensor)
        window = dialogs.DocumentWindow(ctx or Context(), None, agent, object())
        window.turns = []
        window.call = lambda work, done, busy=None: window.turns.append((work, done))
        window.run()
        return window

    def turn(self, window):
        work, done = window.turns.pop(0)
        done(work(), None)

    def click(self, window, name):
        window.actionPerformed(types.SimpleNamespace(Source=types.SimpleNamespace(
            getModel=lambda: types.SimpleNamespace(Name=name))))

    def label(self, window, name):
        return window.model.getByName(name).props['Label']

    def test_what_stays_true_of_the_account_has_a_line_of_its_own(self):
        engine = WindowEngine()
        engine.notes = (dialogs.t('account.tokenExpires', days=3), dialogs.t('account.exempt'))
        window = self.window(engine)
        self.assertEqual(self.label(window, 'tokenExpires'), dialogs.t('account.tokenExpires', days=3))
        self.assertEqual(self.label(window, 'exempt'), dialogs.t('account.exempt'))
        # Not the message line, which the next thing that happens writes over.
        window.message('autre chose')
        self.assertEqual(self.label(window, 'exempt'), dialogs.t('account.exempt'))
        self.assertLess(window.model.order.index('exempt'), window.model.order.index('message'))
        # And no room is taken by a line that does not hold.
        plain = self.window()
        self.assertNotIn('tokenExpires', plain.model.order)
        self.assertNotIn('exempt', plain.model.order)

    def test_the_window_is_rebuilt_when_the_account_read_changes_a_permanent_line(self):
        engine = WindowEngine()
        window = self.window(engine)
        engine.notes = ('', dialogs.t('account.exempt'))
        self.turn(window)
        self.assertEqual(window.result, 'reopen')
        # The expiry an earlier build never kept is asked for on the worker, before the rest.
        self.assertEqual(engine.asked, ['read_token_expiry', 'doc_info', 'assignments'])
        # Nothing changed: the window stays.
        same = self.window(engine)
        self.turn(same)
        self.assertIsNone(same.result)

    def test_an_expiry_that_cannot_be_read_does_not_stop_the_window_from_loading(self):
        engine = WindowEngine()

        def unreachable():
            raise dialogs.HttpError(0, 'offline')
        engine.read_token_expiry = unreachable
        window = self.window(engine)
        self.turn(window)
        self.assertEqual(engine.asked, ['doc_info', 'assignments'])
        self.assertEqual(self.label(window, 'name'), 'Mémoire')

    def test_send_now_is_offered_only_when_something_waits(self):
        engine = WindowEngine()
        window = self.window(engine)
        self.assertEqual(self.label(window, 'sync'), '')
        self.assertFalse(window.dialog.getControl('sendNow').visible)

        engine.queue, engine.line = (2, 1765360800000), 'Mesures en attente : 2, depuis 10:00'
        waiting = self.window(engine)
        self.assertEqual(self.label(waiting, 'sync'), 'Mesures en attente : 2, depuis 10:00')
        self.assertTrue(waiting.dialog.getControl('sendNow').visible)
        button = waiting.model.getByName('sendNow')
        self.assertEqual(button.props['Label'], dialogs.t('sync.sendNow'))
        self.assertEqual(button.props['HelpText'], dialogs.t('sync.sendNowTipWriter'))
        # Greyed while a call is on its way, like every button that makes one.
        self.assertIn('sendNow', waiting.busy)
        # In both layouts: the queue is the installation's, not this document's.
        engine.linked = None
        unlinked = self.window(engine)
        self.assertTrue(unlinked.dialog.getControl('sendNow').visible)

    def test_send_now_runs_off_the_ui_thread_and_says_what_came_of_it(self):
        engine = WindowEngine()
        engine.queue, engine.line = (2, 1765360800000), 'deux en attente'
        window = self.window(engine)
        window.turns.clear()
        engine.asked.clear()

        self.click(window, 'sendNow')
        # The click only hands the call over: nothing was asked of the engine in the handler.
        self.assertEqual(engine.asked, [])
        self.assertEqual(len(window.turns), 1)

        engine.queue, engine.line = (0, None), ''
        self.turn(window)
        self.assertEqual(engine.asked, ['send_now'])
        self.assertEqual(self.label(window, 'sync'), '')
        self.assertFalse(window.dialog.getControl('sendNow').visible)
        self.assertEqual(self.label(window, 'message'), '')

        for status, retry, said in (
                ({'state': 'auth_error'}, None, dialogs.t('error.credentials')),
                ({'state': 'offline', 'reached': False}, None,
                 dialogs.t('error.engineUnreachable', message=dialogs.t('error.networkError'))),
                # A wait the engine asked for is said by the queue's own line.
                ({'state': 'offline', 'reached': True, 'retryAt': 1}, 1, '')):
            with self.subTest(status=status):
                engine.status, engine.retry = status, retry
                self.click(window, 'sendNow')
                self.turn(window)
                self.assertEqual(self.label(window, 'message'), said)

    def test_a_sign_out_that_would_lose_windows_asks_first_and_no_is_the_default(self):
        ctx = Context()
        engine = WindowEngine()
        window = self.window(engine, ctx)
        window.turns.clear()
        engine.asked.clear()
        # Counted at the click, not when the window was built.
        engine.queue = (3, 1765360800000)

        self.click(window, 'logout')

        box = ctx.toolkit.boxes[0]
        self.assertEqual(box.built, ('peer', ('com.sun.star.awt.MessageBoxType', 'QUERYBOX'),
                                     BUTTONS_YES_NO | DEFAULT_BUTTON_NO, 'Certimens',
                                     dialogs.t('account.logoutPending', count=3)))
        self.assertTrue(box.disposed)
        # Answered no: nothing is sealed, revoked or cleared, and the window stays.
        self.assertEqual(window.turns, [])
        self.assertEqual(engine.asked, [])
        self.assertIsNone(window.result)

        ctx.toolkit.answer = YES
        self.click(window, 'logout')
        self.assertEqual(engine.asked, [])
        self.turn(window)
        self.assertEqual(engine.asked, ['logout'])
        self.assertEqual(window.result, ('logged-out', ''))

    def test_a_sign_out_says_what_it_could_not_do(self):
        alive, unwritten = dialogs.t('account.loggedOutLocal'), dialogs.t('account.loggedOutUnwritten')
        for ended, note in (((False, True), alive), ((True, False), unwritten),
                            ((False, False), alive + ' ' + unwritten)):
            with self.subTest(ended=ended):
                engine = WindowEngine()
                engine.ended = ended
                window = self.window(engine, Context())
                window.turns.clear()
                self.click(window, 'logout')
                self.turn(window)
                self.assertEqual(window.result, ('logged-out', note))

    def test_a_sign_out_with_nothing_waiting_asks_nothing(self):
        ctx = Context()
        engine = WindowEngine()
        window = self.window(engine, ctx)
        window.turns.clear()
        self.click(window, 'logout')
        self.assertEqual(ctx.toolkit.boxes, [])
        self.assertEqual(len(window.turns), 1)

    def test_the_document_says_what_the_engine_received_and_that_it_is_archived(self):
        engine = WindowEngine()
        engine.file = {'id': 'f1', 'name': 'Mémoire', 'archived_at': '2026-12-01T10:00:00Z',
                       'recent_metrics': [{'end': '2026-12-10T09:30:02Z'}]}
        window = self.window(engine)
        self.assertEqual(self.label(window, 'received'), '')
        self.turn(window)
        received, archived = dialogs.document_notes(engine.file)
        self.assertTrue(received and archived)
        self.assertEqual(self.label(window, 'received'), received)
        self.assertEqual(self.label(window, 'archived'), archived)
        # A read that carries neither leaves both lines empty.
        engine.file = {'id': 'f1', 'name': 'Mémoire'}
        window.show_file(engine.file)
        self.assertEqual((self.label(window, 'received'), self.label(window, 'archived')), ('', ''))

    def test_a_closed_document_says_so_and_takes_nothing_more(self):
        engine = WindowEngine()
        window = self.window(engine)
        self.turn(window)
        self.assertEqual(self.label(window, 'linked'), i18n.t('doc.linked'))
        engine.over = True
        enabled = {}
        window.enable = lambda name, on: enabled.__setitem__(name, on)
        window.show_file(engine.file)
        self.assertEqual(self.label(window, 'linked'), '')
        self.assertEqual(self.label(window, 'deadline'), i18n.t('doc.closed'))
        self.assertEqual(enabled, {'assignment': False, 'submit': False, 'upload': False, 'pick': False})

    def test_a_document_that_is_gone_says_so_on_the_window_that_reopens(self):
        """Written on the window that closes, the sentence closed with it."""
        engine = WindowEngine()
        engine.file = None
        window = self.window(engine)
        self.turn(window)
        self.assertEqual(window.result, ('reopen', dialogs.t('doc.gone')))

    def test_an_id_the_engine_answers_is_only_taken_in_the_shape_of_one(self):
        """It goes into the path of the next call and into the address the browser opens."""
        engine = WindowEngine()
        for answered in ('../auth/tokens', 'f1/../../x', '', None, 12):
            with self.subTest(answered=answered):
                engine.file = {'id': answered, 'name': 'Mémoire'}
                window = self.window(engine)
                self.turn(window)
                self.assertEqual(window.engine_id, 'f1')
        engine.file = {'id': 'f2', 'name': 'Mémoire'}
        window = self.window(engine)
        self.turn(window)
        self.assertEqual(window.engine_id, 'f2')


class StatementEngine:
    """The engine client as the statement window reads it: an answer to give, or a refusal."""

    def __init__(self, statement=None, error=None, content=b'%PDF-1.7'):
        self.statement = statement
        self.error = error
        self.content = content
        self.asked = []

    def read_statement(self, assignment_id):
        self.asked.append(('read_statement', assignment_id))
        if self.error:
            raise self.error
        return self.statement

    def read_attachment(self, assignment_id, attachment_id):
        self.asked.append(('read_attachment', assignment_id, attachment_id))
        if self.error:
            raise self.error
        return self.content

    def runtime_error(self, where, err):
        self.asked.append(('runtime_error', where))


def shaped(title='Dissertation', text='Rédigez deux parties.', attachments=(), waiting=False, minutes=None):
    return {'title': title, 'deadline': None, 'examMinutes': minutes, 'examTools': ['webapp'], 'waiting': waiting,
            'text': text, 'attachments': list(attachments)}


class StatementWindowTest(unittest.TestCase):
    """The statement of the assignment a document answers, in its window: what the read-only
    field says for each answer of the engine, and what opening a handout does. The reads are
    engine.py's (test_engine.py) and the text statement.py's (test_statement.py)."""

    HANDOUTS = ({'id': 'att-1', 'name': 'sujet.pdf', 'size': 2048}, {'id': 'att-2', 'name': 'outil.exe', 'size': 10})

    def setUp(self):
        i18n.set_language('fr')
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, True)
        written = dialogs.write_handout
        patched = lambda name, content: written(name, content, self.folder)  # noqa: E731
        dialogs.write_handout = patched
        self.addCleanup(setattr, dialogs, 'write_handout', written)

    def window(self, engine, ctx=None):
        """A statement window on screen, its engine calls kept as turns to play by hand."""
        self.closed = []
        window = dialogs.StatementWindow(ctx or Context(), None, engine, 'assign-1', self.closed.append)
        window.turns = []
        window.call = lambda work, done, busy=None: window.turns.append((work, done))
        window.open()
        return window

    def test_the_window_is_shown_beside_the_document_and_nobody_waits_on_it(self):
        """Executed, a dialog is modal: Writer would take no key while the statement is read."""
        window = self.window(StatementEngine(shaped()))
        self.assertEqual(window.dialog.executed, 0)
        self.assertTrue(window.dialog.visible)
        self.assertEqual(window.dialog.top_listeners, [window])
        self.assertFalse(window.closed)
        self.assertEqual(window.dialog.disposed, 0)
        # The other windows of the agent stay modal.
        self.assertFalse(issubclass(dialogs.DocumentWindow, dialogs.StatementWindow))
        for kind in (dialogs.LoginWindow, dialogs.DocumentWindow):
            self.assertFalse(hasattr(kind, 'open'), kind.__name__)

    def test_its_button_and_its_title_bar_take_it_down_once(self):
        for gesture in ('button', 'title bar'):
            with self.subTest(gesture=gesture):
                window = self.window(StatementEngine(shaped()))
                self.turn(window)
                if gesture == 'button':
                    self.click(window, 'close')
                else:
                    window.windowClosing(None)
                self.assertTrue(window.closed)
                self.assertEqual(window.dialog.disposed, 1)
                self.assertEqual(self.closed, [window])
                # Asked again — the document closing behind it — it is not disposed of twice.
                window.close()
                window.windowClosing(None)
                self.assertEqual(window.dialog.disposed, 1)
                self.assertEqual(self.closed, [window])

    def test_an_answer_that_comes_back_after_it_closed_touches_nothing(self):
        """The real `call`, on its thread: the window closes while the engine answers."""
        engine = StatementEngine(shaped())
        gate = threading.Event()
        read = engine.read_statement

        def slow(assignment_id):
            gate.wait(5)
            return read(assignment_id)
        engine.read_statement = slow
        window = dialogs.StatementWindow(Context(), None, engine, 'assign-1')
        filled = []
        window.fill = lambda name, text: filled.append(text)
        window.open()
        window.close()
        gate.set()
        for thread in threading.enumerate():
            if thread.name == 'certimens-window':
                thread.join(5)
        self.assertEqual(filled, [])
        self.assertNotIn(('runtime_error', 'Certimens dialog'), engine.asked)

    def test_a_window_whose_document_is_gone_closes_without_raising(self):
        window = self.window(StatementEngine(shaped()))

        def gone():
            raise RuntimeError('disposed')
        window.dialog.dispose = gone
        window.close()
        self.assertTrue(window.closed)
        self.assertEqual(self.closed, [window])

    def turn(self, window):
        work, done = window.turns.pop(0)
        try:
            result, error = work(), None
        except dialogs.HttpError as err:
            result, error = None, err
        done(result, error)

    def click(self, window, name):
        window.actionPerformed(types.SimpleNamespace(Source=types.SimpleNamespace(
            getModel=lambda: types.SimpleNamespace(Name=name))))

    def shown(self, window):
        return window.model.getByName('statement').props['Text']

    def message(self, window):
        return window.model.getByName('message').props['Label']

    def handouts_visible(self, window):
        return [window.control(name).visible for name in ('attachmentLabel', 'attachment', 'openAttachment')]

    def test_the_statement_is_text_in_a_read_only_field_that_takes_the_focus(self):
        engine = StatementEngine(shaped())
        window = self.window(engine)
        field = window.model.getByName('statement').props
        self.assertTrue(field['ReadOnly'] and field['MultiLine'] and field['VScroll'])
        self.assertEqual(self.shown(window), i18n.t('statement.loading'))
        self.assertEqual(self.handouts_visible(window), [False, False, False])
        self.turn(window)
        self.assertEqual(engine.asked, [('read_statement', 'assign-1')])
        self.assertEqual(self.shown(window), 'Dissertation\n\nRédigez deux parties.')
        self.assertEqual(window.control('statement').focused, 1)
        # Nothing attached: no list, and no button that would open nothing.
        self.assertEqual(self.handouts_visible(window), [False, False, False])
        # The field has its label right before it, as every field of these windows.
        order = window.model.order
        self.assertEqual(order.index('statementLabel') + 1, order.index('statement'))

    def test_an_exam_not_started_and_an_empty_statement_say_so(self):
        window = self.window(StatementEngine(shaped('Partiel', '', waiting=True, minutes=90)))
        self.turn(window)
        self.assertEqual(self.shown(window), 'Partiel\nÉpreuve de 90 min\n\n' + i18n.t('exam.elsewhere')
                         + '\n\nL’épreuve n’a pas encore commencé.')
        window = self.window(StatementEngine(shaped('TP', '')))
        self.turn(window)
        self.assertEqual(self.shown(window), 'TP\n\nCe devoir n’a pas d’énoncé rédigé.')

    def test_each_refusal_has_its_sentence_in_the_field(self):
        for error, expected in (
                (dialogs.HttpError(404, 'not found'), i18n.t('statement.unavailable')),
                (dialogs.HttpError(403, 'forbidden', 'agent_scope_forbidden'), i18n.t('statement.refused')),
                (dialogs.HttpError(500, 'boom'), i18n.t('statement.failed', message='Boom.')),
                (dialogs.HttpError(0, ''), i18n.t('statement.failed', message=i18n.t(
                    'error.engineUnreachable', message=i18n.t('error.networkError'))))):
            with self.subTest(status=error.status):
                window = self.window(StatementEngine(error=error))
                self.turn(window)
                self.assertEqual(self.shown(window), expected)
                self.assertEqual(window.control('statement').focused, 1)
                self.assertEqual(self.handouts_visible(window), [False, False, False])

    def test_handouts_are_listed_by_name_and_size_and_one_is_opened_by_the_system(self):
        ctx = Context()
        engine = StatementEngine(shaped(attachments=self.HANDOUTS))
        window = self.window(engine, ctx)
        self.turn(window)
        self.assertEqual(self.handouts_visible(window), [True, True, True])
        self.assertEqual(window.control('attachment').items, ['sujet.pdf (2 Kio)', 'outil.exe (10 o)'])
        self.click(window, 'openAttachment')
        self.turn(window)
        self.assertEqual(engine.asked[-1], ('read_attachment', 'assign-1', 'att-1'))
        (url, arguments, flags), = ctx.shell.opened
        self.assertEqual((arguments, flags), ('', URIS_ONLY))
        path = url[len('file://'):]
        self.assertEqual(os.path.basename(path), 'sujet.pdf')
        self.assertEqual(os.path.dirname(os.path.dirname(path)), self.folder)
        with open(path, 'rb') as handle:
            self.assertEqual(handle.read(), b'%PDF-1.7')
        if os.name == 'posix':
            self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
            self.assertEqual(stat.S_IMODE(os.stat(os.path.dirname(path)).st_mode), 0o700)
        self.assertEqual(self.message(window), '')

    def test_a_type_the_system_would_run_is_neither_downloaded_nor_opened(self):
        ctx = Context()
        engine = StatementEngine(shaped(attachments=self.HANDOUTS))
        window = self.window(engine, ctx)
        self.turn(window)
        window.control('attachment').selected = 1
        self.click(window, 'openAttachment')
        self.assertEqual(window.turns, [])
        self.assertEqual(engine.asked, [('read_statement', 'assign-1')])
        self.assertEqual(ctx.shell.opened, [])
        self.assertEqual(os.listdir(self.folder), [])
        self.assertEqual(self.message(window), i18n.t('statement.attachmentType', name='outil.exe'))

    def test_a_handout_refused_or_not_opened_is_said_and_nothing_is_opened(self):
        ctx = Context()
        engine = StatementEngine(shaped(attachments=self.HANDOUTS))
        window = self.window(engine, ctx)
        self.turn(window)
        engine.error = dialogs.HttpError(403, 'not started', 'exam_not_started')
        self.click(window, 'openAttachment')
        self.turn(window)
        self.assertEqual(self.message(window), i18n.t('statement.waiting'))
        engine.error = dialogs.HttpError(413, i18n.t('statement.tooLarge'))
        self.click(window, 'openAttachment')
        self.turn(window)
        self.assertEqual(self.message(window), 'Pièce jointe non ouverte : Pièce jointe trop volumineuse.')
        self.assertEqual(ctx.shell.opened, [])
        # A system that opens nothing: said, and not a fault of this agent's.
        engine.error = None

        def refuse(url, arguments, flags):
            raise RuntimeError('aucune visionneuse')
        ctx.shell.execute = refuse
        self.click(window, 'openAttachment')
        self.turn(window)
        self.assertEqual(self.message(window), 'Pièce jointe non ouverte : aucune visionneuse')
        self.assertNotIn(('runtime_error', 'Certimens dialog'), engine.asked)

    def test_a_handout_is_never_written_over_what_was_there(self):
        first = dialogs.write_handout('sujet.pdf', b'un')
        second = dialogs.write_handout('sujet.pdf', b'deux')
        self.assertNotEqual(first, second)
        with open(first, 'rb') as handle:
            self.assertEqual(handle.read(), b'un')


class DocumentStatementButtonTest(unittest.TestCase):
    """« Voir l’énoncé » on the document window: there only for a document the engine says
    answers an assignment."""

    # The document window on screen, as DocumentWindowTest builds and plays it.
    window = DocumentWindowTest.window
    turn = DocumentWindowTest.turn
    click = DocumentWindowTest.click
    label = DocumentWindowTest.label

    def visible(self, window):
        return window.control('statement').visible

    def test_a_document_that_answers_no_assignment_shows_nothing_new(self):
        engine = WindowEngine()
        window = self.window(engine)
        self.assertFalse(self.visible(window))
        self.turn(window)
        self.assertFalse(self.visible(window))
        for answered in ('../auth/tokens', '', None, 12):
            window.show_file({'id': 'f1', 'assignment_id': answered})
            self.assertFalse(self.visible(window), answered)

    def test_a_document_handed_in_offers_its_statement_even_once_it_is_over(self):
        engine = WindowEngine()
        engine.file = {'id': 'f1', 'name': 'Mémoire', 'assignment_id': 'assign-1', 'assignment_title': 'Dissertation'}
        window = self.window(engine)
        self.turn(window)
        self.assertTrue(self.visible(window))
        self.assertEqual(self.label(window, 'statement'), 'Voir l’énoncé')
        engine.over = True
        window.show_file(engine.file)
        self.assertTrue(self.visible(window))

    def test_the_button_closes_this_window_and_asks_for_the_statement_of_that_assignment(self):
        """This window is modal: a statement shown over it could not be read while writing."""
        engine = WindowEngine()
        engine.file = {'id': 'f1', 'name': 'Mémoire', 'assignment_id': 'assign-1'}
        window = self.window(engine)
        self.turn(window)
        opened = []
        real = dialogs.StatementWindow
        dialogs.StatementWindow = lambda *args: opened.append(args)
        try:
            self.click(window, 'statement')
        finally:
            dialogs.StatementWindow = real
        self.assertEqual(window.result, ('statement', 'assign-1'))
        self.assertEqual(opened, [], 'nothing is opened over a modal window')
        # An identifier that is not one asks for nothing.
        window.result = None
        window.file = {'id': 'f1', 'assignment_id': '../x'}
        self.click(window, 'statement')
        self.assertIsNone(window.result)

    def test_a_document_not_yet_created_has_no_such_button(self):
        engine = WindowEngine()
        engine.linked = None
        window = self.window(engine)
        self.assertNotIn('statement', window.model.order)


class OpenStatementTest(unittest.TestCase):
    """One statement window per document, kept by the agent so that it can close it."""

    def setUp(self):
        self.agent = types.SimpleNamespace(engine=StatementEngine(shaped()), statements={})
        self.addCleanup(lambda: [window.close() for window in list(self.agent.statements.values())])

    def doc(self, uid):
        return types.SimpleNamespace(getPropertyValue=lambda name: uid)

    def open(self, uid, assignment='assign-1'):
        dialogs.open_statement(Context(), self.agent, self.doc(uid), 'writer window', assignment)
        return self.agent.statements[uid]

    def test_it_is_kept_by_its_document_and_shown_without_being_waited_on(self):
        window = self.open('uid-1')
        self.assertEqual((window.parent, window.assignment_id), ('writer window', 'assign-1'))
        self.assertEqual((window.dialog.executed, window.dialog.visible), (0, True))
        other = self.open('uid-2')
        self.assertEqual(self.agent.statements, {'uid-1': window, 'uid-2': other})

    def test_asked_again_it_replaces_the_one_that_was_open(self):
        first = self.open('uid-1')
        second = self.open('uid-1', 'assign-2')
        self.assertTrue(first.closed)
        self.assertEqual(first.dialog.disposed, 1)
        self.assertEqual(self.agent.statements, {'uid-1': second})
        self.assertEqual(second.assignment_id, 'assign-2')

    def test_closed_by_the_student_it_is_forgotten_and_a_stale_one_forgets_nothing(self):
        first = self.open('uid-1')
        second = self.open('uid-1')
        first.close()
        self.assertEqual(self.agent.statements, {'uid-1': second})
        second.windowClosing(None)
        self.assertEqual(self.agent.statements, {})


class OpenWindowTest(unittest.TestCase):
    """The loop that chains the two windows: what one has to say is said by the next one —
    whichever it is — and only once."""

    def setUp(self):
        self.opened = []
        self.results = []
        test = self

        class Fake:
            kind = ''

            def __init__(self, *args):
                self.note = args[-1]

            def run(self):
                test.opened.append((self.kind, self.note))
                return test.results.pop(0)

        self.saved = (dialogs.LoginWindow, dialogs.DocumentWindow)
        dialogs.LoginWindow = type('Login', (Fake,), {'kind': 'login'})
        dialogs.DocumentWindow = type('Document', (Fake,), {'kind': 'document'})
        self.addCleanup(lambda: setattr(dialogs, 'LoginWindow', self.saved[0]))
        self.addCleanup(lambda: setattr(dialogs, 'DocumentWindow', self.saved[1]))

    def open(self, logged_in, results):
        self.results = list(results)
        state = iter(logged_in)
        agent = types.SimpleNamespace(engine=types.SimpleNamespace(logged_in=lambda: next(state)))
        dialogs.open_window(None, agent, types.SimpleNamespace(getCurrentController=lambda: None))
        return self.opened

    def test_the_statement_opens_beside_the_document_once_its_window_has_closed(self):
        asked = []
        real = dialogs.open_statement
        dialogs.open_statement = lambda *args: asked.append(args[2:])
        self.addCleanup(setattr, dialogs, 'open_statement', real)
        self.results = [('statement', 'assign-1')]
        agent = types.SimpleNamespace(engine=types.SimpleNamespace(logged_in=lambda: True))
        doc = types.SimpleNamespace(getCurrentController=lambda: types.SimpleNamespace(
            getFrame=lambda: types.SimpleNamespace(getContainerWindow=lambda: 'writer window')))
        dialogs.open_window(None, agent, doc)
        # The document window ran once and is not reopened; the statement's parent is Writer's
        # own window, not the dialog that has just closed.
        self.assertEqual(self.opened, [('document', '')])
        self.assertEqual(asked, [(doc, 'writer window', 'assign-1')])

    def test_a_document_just_created_says_so_on_the_window_that_reopens(self):
        created = dialogs.t('create.created')
        opened = self.open([True, True, True], [('reopen', created), 'reopen', None])
        # Said once: the window after it opens on nothing.
        self.assertEqual(opened, [('document', ''), ('document', created), ('document', '')])

    def test_a_sign_out_says_what_it_could_not_do_on_the_login_window(self):
        local = dialogs.t('account.loggedOutLocal')
        opened = self.open([True, False, True], [('logged-out', local), 'logged-in', None])
        # The login window had it: the document window that follows does not say it again.
        self.assertEqual(opened, [('document', ''), ('login', local), ('document', '')])

    def test_a_login_given_up_opens_nothing_else(self):
        self.assertEqual(self.open([False], [None]), [('login', '')])


class OfficeVersionTest(unittest.TestCase):
    def test_the_about_box_version_first(self):
        self.assertEqual(dialogs.office_version(Context()), '7.4.7.2')

    def test_the_short_version_when_the_long_one_is_missing(self):
        self.assertEqual(dialogs.office_version(Context({'ooSetupVersion': '7.4'})), '7.4')
        self.assertEqual(dialogs.office_version(Context({'ooSetupVersionAboutBox': '', 'ooSetupVersion': '7.4'})),
                         '7.4')

    def test_nothing_readable_is_empty_never_an_exception(self):
        self.assertEqual(dialogs.office_version(Context({})), '')
        self.assertEqual(dialogs.office_version(Context(broken=True)), '')


class OfficeProductTest(unittest.TestCase):
    """The suite's name and version, for the agent's own report: whoever built it names it."""

    def test_the_product_name_and_its_version(self):
        self.assertEqual(dialogs.office_product(Context({'ooName': 'Collabora Office', 'ooSetupVersion': '24.04'})),
                         ('Collabora Office', '24.04'))
        self.assertEqual(dialogs.office_product(Context()), ('', '7.4.7.2'))

    def test_nothing_readable_is_empty_never_an_exception(self):
        self.assertEqual(dialogs.office_product(Context({})), ('', ''))
        self.assertEqual(dialogs.office_product(Context(broken=True)), ('', ''))


if __name__ == '__main__':
    unittest.main()
