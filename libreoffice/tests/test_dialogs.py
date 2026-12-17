"""What dialogs.py wires to the Certimens windows, without LibreOffice.

dialogs.py is UNO glue: its windows only mean something on a screen, and what they look like is
TESTING.md's to check by hand. Three things in it are rules all the same, held here against
doubles of `uno`: where the report button sits (right under the message, in both windows,
since both are built by `Window.run`), what it opens and how (SystemShellExecute, URIS_ONLY),
and how LibreOffice's version is read. The block itself is engine.py's, tested in
test_engine.py.
"""

import os
import sys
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
    doubles['unohelper'].Base = type('Base', (), {})
    for name in ('XActionListener', 'XItemListener'):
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
        pass

    def dispose(self):
        pass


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
    has no disabled item. The order is the three other agents': a passed deadline first, then a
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
