"""What sensor.py adds between LibreOffice's events and measure.py, without LibreOffice.

sensor.py is UNO glue and most of it only means something inside the office suite: the views,
the interceptors, the info bar. Some things in it are rules and not wiring, though, and they
are held here against doubles of `uno` — which key releases are timed, when a session starts
over, which reading of the text a window carries, at which event a move is settled, on which
thread a copy is hashed, and what follows a Save As. The doubles answer what the sensor asks
and nothing more; what a real Writer answers is `make test-host`'s to say, and TESTING.md's.
"""

import os
import pathlib
import shutil
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src', 'pythonpath'))

# The modifier flags are bits the sensor masks; every other constant only has to be distinct.
CONSTANTS = {'com.sun.star.awt.KeyModifier.SHIFT': 1, 'com.sun.star.awt.KeyModifier.MOD1': 2,
             'com.sun.star.awt.KeyModifier.MOD2': 4}


def _install_uno_doubles():
    """Puts just enough of `uno` in sys.modules for sensor.py to be imported."""
    if 'uno' in sys.modules:
        return
    uno = types.ModuleType('uno')
    uno.getConstantByName = lambda name: CONSTANTS.setdefault(name, 1000 + len(CONSTANTS))
    unohelper = types.ModuleType('unohelper')
    unohelper.Base = type('Base', (), {})
    sys.modules.update(uno=uno, unohelper=unohelper)
    interfaces = {
        'com.sun.star.awt': ('XKeyHandler', 'XMouseClickHandler', 'XTopWindowListener'),
        'com.sun.star.beans': ('StringPair',),
        'com.sun.star.document': ('XDocumentEventListener',),
        'com.sun.star.frame': ('XDispatch', 'XDispatchProviderInterceptor'),
    }
    for path in ('com', 'com.sun', 'com.sun.star', *interfaces):
        sys.modules[path] = types.ModuleType(path)
    for path, names in interfaces.items():
        for name in names:
            setattr(sys.modules[path], name, type(name, (), {}))


_install_uno_doubles()

from certimens_agent import measure as m  # noqa: E402 — after the doubles, which it needs
from certimens_agent import sensor as sensor_module  # noqa: E402
from certimens_agent.engine import Engine  # noqa: E402

# The module's own clock, put back after each test whatever was set meanwhile: a test that calls
# setUp again would otherwise keep the fake one of its first setUp, for every test after it.
REAL_TIME = sensor_module.time
KEY_A = sensor_module._key('A')
KEY_B = sensor_module._key('B')
KEY_C = sensor_module._key('C')
BACKSPACE = sensor_module._key('BACKSPACE')


class Properties:
    def __init__(self):
        self.values = {}

    def getPropertySetInfo(self):
        return types.SimpleNamespace(hasPropertyByName=lambda name: name in self.values)

    def getPropertyValue(self, name):
        return self.values[name]

    def setPropertyValue(self, name, value):
        self.values[name] = value

    def addProperty(self, name, flags, value):
        self.values[name] = value


class Document:
    """A Writer document as the sensor reads it: its properties, its count, its body text."""

    def __init__(self, text=''):
        self.text = text
        self.count = None   # Writer's own count, when it is not simply the body's
        self.reads = 0
        self.url = ''
        self.properties = Properties()

    def getDocumentProperties(self):
        return types.SimpleNamespace(getUserDefinedProperties=lambda: self.properties)

    def addDocumentEventListener(self, listener):
        pass

    def getURL(self):
        return self.url

    def getTitle(self):
        return 'Sans nom 1'

    def getPropertyValue(self, name):
        if name != 'CharacterCount':
            raise KeyError(name)
        return len(self.text.replace('\r', '').replace('\n', '')) if self.count is None else self.count

    def getText(self):
        def read():
            self.reads += 1
            return self.text
        return types.SimpleNamespace(getString=read)


class Clock:
    def __init__(self):
        self.now = 1000.0

    def time(self):
        return self.now

    # One instant for both clocks: a test that sets the hour sets how long things lasted too.
    monotonic = time


def key(code, modifiers=0, char='a'):
    return types.SimpleNamespace(KeyCode=code, Modifiers=modifiers, KeyChar=char)


class SensorTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.engine = Engine(os.path.join(self.dir, 'certimens.json'))
        self.engine.state['config'] = {'token': 'api1', 'email': 'a@b.fr'}
        self.clock = Clock()
        sensor_module.time = self.clock
        self.doc = Document('Introduction')
        self.sensor = sensor_module.DocumentSensor(None, self.engine, self.doc)
        self.sensor.measure.monotonic = self.clock.monotonic
        self.sensor.measure.wall = self.clock.time
        self.sensor.measure.start_session()
        # No timer in a test: the window is sealed when the test says so.
        self.sensor._arm_idle = lambda: None

    def tearDown(self):
        sensor_module.time = REAL_TIME
        shutil.rmtree(self.dir, ignore_errors=True)

    def press(self, code, at, **event):
        self.clock.now = at
        self.sensor.on_key(key(code, **event))

    def release(self, code, at):
        self.clock.now = at
        self.sensor.on_key_released(key(code))

    def sealed(self, reason='idle'):
        """Seals the window and returns what was queued for it: (its session, the window)."""
        before = len(self.engine.state['queue'])
        self.sensor.flush(reason)
        queue = self.engine.state['queue']
        self.assertEqual(len(queue), before + 1)
        return queue[-1]['session'], queue[-1]['window']

    @staticmethod
    def keystrokes(window):
        return sum(run[1] for run in window['runs'] if len(run) == 3)

    # --- which releases are timed ---
    def test_a_key_is_timed_from_its_press_to_its_release(self):
        self.press(KEY_A, 1000.0)
        self.release(KEY_A, 1000.09)
        self.press(KEY_B, 1000.2)
        self.release(KEY_B, 1000.325)
        _, window = self.sealed()
        self.assertEqual(self.keystrokes(window), 2)
        self.assertEqual(window['dwell'], {'bins': [0, 0, 0, 0, 1, 0, 1], 'rollover': 0})

    def test_a_key_pressed_while_another_is_down_is_a_rollover(self):
        self.press(KEY_A, 1000.0)
        self.press(KEY_B, 1000.05)      # A is still down
        self.release(KEY_A, 1000.1)
        self.release(KEY_B, 1000.15)
        _, window = self.sealed()
        self.assertEqual(sum(window['dwell']['bins']), 2)
        self.assertEqual(window['dwell']['rollover'], 1)

    def test_a_held_key_is_one_press_however_the_repeat_arrives(self):
        """Auto-repeat sends presses with no release between them — or, on X11, a release
        before each one. Either way it is one keystroke and one hold, timed to the real
        release and not to the first one seen."""
        for base, fake_releases in ((1000.0, False), (2000.0, True)):
            with self.subTest(fake_releases=fake_releases):
                self.press(KEY_B, base)
                self.release(KEY_B, base + 0.11)
                self.press(KEY_A, base + 1.0)
                at = base + 1.0
                for _ in range(10):          # held: it repeats every 30 ms
                    at += 0.03
                    if fake_releases:
                        self.release(KEY_A, at - 0.001)
                    self.press(KEY_A, at)
                self.release(KEY_A, base + 1.4)
                _, window = self.sealed()
                self.assertEqual(self.keystrokes(window), 2)
                self.assertEqual(window['dwell']['bins'], [0, 0, 0, 0, 0, 1, 0, 0, 0, 1])

    def test_only_typing_is_timed(self):
        """An erase, a shortcut and a key without a key code are keystrokes, and none of them
        is a dwell time: the first two are not typing, and the keys without a code all share
        the code 0, so a release could not be matched to its press."""
        self.press(BACKSPACE, 1000.0)
        self.release(BACKSPACE, 1000.1)
        self.press(KEY_A, 1000.2, modifiers=CONSTANTS['com.sun.star.awt.KeyModifier.MOD1'])
        self.release(KEY_A, 1000.3)
        self.press(0, 1000.5, char='é')
        self.release(0, 1000.6)
        self.press(KEY_B, 1000.75)
        self.release(KEY_B, 1000.85)
        _, window = self.sealed()
        self.assertEqual(window['runs'], [['erase', 1, 0], ['other', 1, 0], ['type', 2, 250]])
        self.assertEqual(sum(window['dwell']['bins']), 1)

    def test_altgr_types_a_character_like_any_other(self):
        ctrl_alt = CONSTANTS['com.sun.star.awt.KeyModifier.MOD1'] | CONSTANTS['com.sun.star.awt.KeyModifier.MOD2']
        self.press(KEY_A, 1000.0)
        self.press(KEY_B, 1000.25, modifiers=ctrl_alt, char='@')
        self.press(KEY_C, 1000.5)
        _, window = self.sealed()
        self.assertEqual(window['runs'], [['type', 3, 500]])

    def test_altgr_makes_no_shortcut_of_a_letter(self):
        """AltGr reaches the sensor as Ctrl+Alt on Windows, and AltGr+A, S, X or Z writes a
        letter on more than one layout: read as Ctrl+A, Ctrl+S, Ctrl+X and Ctrl+Z, typing « ą »
        selected everything, sealed a window, counted a revision and an undo."""
        ctrl_alt = CONSTANTS['com.sun.star.awt.KeyModifier.MOD1'] | CONSTANTS['com.sun.star.awt.KeyModifier.MOD2']
        letters = []
        on_key = self.sensor.measure.on_key

        def spy(now, category, ctrl=False, letter=None, *args, **more):
            letters.append(letter)
            return on_key(now, category, ctrl, letter, *args, **more)

        self.sensor.measure.on_key = spy
        at = 1000.0
        for name, char in (('A', 'ą'), ('S', 'ś'), ('X', 'ź'), ('Z', 'ż')):
            self.press(sensor_module._key(name), at, modifiers=ctrl_alt, char=char)
            at += 0.25
        self.assertEqual(letters, [None] * 4)
        # No « save » sealed a window on the way.
        self.assertEqual(self.engine.state['queue'], [])
        self.assertIsNone(self.sensor.measure.selection_scope)
        _, window = self.sealed()
        self.assertEqual(window['runs'], [['type', 4, 750]])
        self.assertEqual((window['counts']['corrections'], window['counts']['revisions']), (0, 0))

        # Without AltGr the same keys are still the shortcuts they were.
        self.press(sensor_module._key('Z'), 2000.0, modifiers=CONSTANTS['com.sun.star.awt.KeyModifier.MOD1'])
        self.assertEqual(letters[-1], 'z')

    def test_a_release_after_the_window_was_sealed_is_timed_nowhere(self):
        self.press(KEY_A, 1000.0)
        self.sealed()
        self.release(KEY_A, 1000.5)
        self.sensor.measure.on_paste(1001.0, 'x' * 30)
        _, window = self.sealed()
        self.assertEqual(window['dwell'], {'bins': [], 'rollover': 0})

    # --- the reading of the text ---
    def test_the_text_is_read_with_the_count_and_never_more_often(self):
        self.press(KEY_A, 1000.0)
        self.doc.text = 'Introduction a'
        self.press(KEY_B, 1002.0)       # less than VOLUME_REFRESH_S later: the cache answers
        self.assertEqual(self.doc.reads, 1)
        _, window = self.sealed()
        self.assertEqual(window['text'], {'len': 12})    # a first reading has nothing before it

        self.press(KEY_A, 1003.0)
        _, window = self.sealed()
        self.assertEqual(self.doc.reads, 1)
        self.assertEqual(window['text'], {'len': 12})    # the count came from the cache

        self.press(KEY_A, 1010.0)
        _, window = self.sealed()
        self.assertEqual(self.doc.reads, 2)
        self.assertEqual(window['text'], {'len': 14, 'since': 0, 'at': 12, 'cut': 0, 'add': 2, 'kept': 0})

    def test_paragraph_breaks_are_not_counted_in_the_span(self):
        self.doc.text = 'Titre\nUn'
        self.press(KEY_A, 1000.0)
        self.sealed()
        self.doc.text = 'Titre\r\nUn\nDeux'
        self.press(KEY_A, 1010.0)
        _, window = self.sealed()
        self.assertEqual(window['text'], {'len': 11, 'since': 0, 'at': 7, 'cut': 0, 'add': 4, 'kept': 0})

    def test_a_count_the_body_text_does_not_explain_carries_no_span(self):
        """Writer counts what the body does not hold — a footnote, a frame. The size is sent
        as ever; the span is not, rather than said of another text than the one counted. And
        the next reading that does agree is compared to the last one that did."""
        self.press(KEY_A, 1000.0)
        self.sealed()
        self.doc.text = 'Introduction b'
        self.doc.count = 40
        self.press(KEY_A, 1010.0)
        _, window = self.sealed()
        self.assertEqual(window['text'], {'len': 40})
        self.doc.count = None
        self.press(KEY_A, 1020.0)
        _, window = self.sealed()
        self.assertEqual(window['text'], {'len': 14, 'since': 0, 'at': 12, 'cut': 0, 'add': 2, 'kept': 0})

    def test_a_count_that_cannot_be_read_sends_no_text_at_all(self):
        def unreadable(name):
            raise RuntimeError('the bridge no longer answers')
        self.doc.getPropertyValue = unreadable
        self.press(KEY_A, 1000.0)
        _, window = self.sealed()
        self.assertNotIn('text', window)
        self.assertEqual(self.doc.reads, 0)             # and the text is not read without it

    # --- sessions ---
    def test_a_suspension_ends_the_session_and_lets_the_text_go(self):
        self.press(KEY_A, 1000.0)
        first, _ = self.sealed()
        self.press(KEY_A, 1010.0)
        self.sensor.flush('pause')                       # what the window does before suspending
        self.engine.set_paused(True)
        self.assertIsNone(self.sensor.measure.session)
        self.assertIsNone(self.sensor.measure.previous_text)
        self.assertIsNone(self.sensor.reading)

        reads = self.doc.reads
        self.press(KEY_A, 1020.0)                        # suspended: nothing is counted, or read
        self.sensor.flush('save')
        self.assertEqual(self.doc.reads, reads)
        self.assertEqual(len(self.engine.state['queue']), 2)

        self.engine.set_paused(False)
        self.press(KEY_A, 1030.0)
        session, resumed = self.sealed()
        self.assertNotEqual(session, first)
        self.assertEqual(resumed['seq'], 0)
        self.assertEqual(resumed['mono'], 0)             # the clock of a session starts with it
        self.assertEqual(resumed['text'], {'len': 12})   # and its first reading has none before it

    def test_another_document_s_sensor_sees_the_suspension_lifted(self):
        """The window suspends from one document; the sensors of the others are told nothing.
        They find out at their next event, and what they count from there is a new session."""
        self.press(KEY_A, 1000.0)
        first, _ = self.sealed()
        self.engine.set_paused(True)
        self.engine.set_paused(False)
        self.press(KEY_A, 1010.0)
        second, window = self.sealed()
        self.assertNotEqual(second, first)
        self.assertEqual(window['seq'], 0)

    def test_nothing_measured_under_an_account_crosses_into_the_next_one(self):
        """The engine refuses a token and somebody else pairs in the same window: nobody signed
        out, and measuring() never turned false."""
        answers = {'/api/auth/me': {'id': 'u2', 'email': 'c@d.fr'}, '/api/auth/tokens': [{'id': 'tid2'}]}
        for seen_by in ('a key', 'the idle timer'):
            with self.subTest(seen_by=seen_by):
                self.engine.state['config'] = {'token': 'api1', 'email': 'a@b.fr'}
                self.press(KEY_A, self.clock.now + 10)
                first, _ = self.sealed()
                self.press(KEY_A, self.clock.now + 10)
                self.sensor.measure.own_text = [object()]
                self.engine._request = lambda method, url, *rest: answers[url[url.index('/api'):]]
                self.engine.adopt_token('https://engine.test', 'api2')
                if seen_by == 'the idle timer':
                    self.sensor.flush('idle')
                self.press(KEY_A, self.clock.now + 10)
                self.assertEqual(self.engine.state['queue'], [], 'the open window was queued for the next account')
                self.assertEqual(self.sensor.measure.own_text, [])
                second, window = self.sealed()
                self.assertNotEqual(second, first)
                self.assertEqual((window['seq'], window['sum']['keys']), (0, 1))

    def test_a_window_open_when_the_suspension_is_noticed_is_sealed_in_its_own_session(self):
        self.press(KEY_A, 1000.0)
        session = self.sensor.measure.session
        self.engine.set_paused(True)
        self.press(KEY_A, 1001.0)                        # not counted, and seals what was open
        (item,) = self.engine.state['queue']
        self.assertEqual((item['session'], item['window']['seq'], item['window']['why']), (session, 0, 'end'))
        self.assertEqual(self.keystrokes(item['window']), 1)

    def test_closing_the_document_ends_the_session(self):
        self.press(KEY_A, 1000.0)
        _, window = self.sealed('pagehide')
        self.assertEqual((window['seq'], window['why']), (0, 'end'))
        self.assertIsNone(self.sensor.measure.session)
        self.assertIsNone(self.sensor.measure.previous_text)

    def test_a_timeline_about_to_overflow_is_sealed_on_a_paste(self):
        self.sensor.ctx = None
        real = sensor_module.clipboard_text
        sensor_module.clipboard_text = lambda ctx: 'x' * 20
        try:
            for index in range(m.TIMELINE_MAX_RUNS):
                self.clock.now = 1000.0 + index
                self.sensor.on_paste()
        finally:
            sensor_module.clipboard_text = real
        queue = self.engine.state['queue']
        self.assertEqual([len(item['window']['runs']) for item in queue],
                         [m.TIMELINE_MAX_RUNS - m.TIMELINE_HEADROOM])
        self.assertEqual(queue[0]['window']['why'], 'volume')

    def test_and_on_a_click_or_a_copy_with_every_run_in_it(self):
        """Clicks and copies open no window of their own, but their runs are sent with the next
        one — so a timeline they alone are about to fill is sealed too, rather than sent short
        of a run. The document gets its identity for it: the window has to go somewhere."""
        real = sensor_module.selection_text
        sensor_module.selection_text = lambda doc: 'un mot'
        try:
            for index in range(m.TIMELINE_MAX_RUNS + 2):
                self.clock.now = 1000.0 + index
                self.sensor.on_click() if index % 2 else self.sensor.on_copy()
        finally:
            sensor_module.selection_text = real
        (item,) = self.engine.state['queue']
        self.assertEqual(len(item['window']['runs']), m.TIMELINE_MAX_RUNS - m.TIMELINE_HEADROOM)
        self.assertEqual({run[0] for run in item['window']['runs']}, {'click', 'copy'})
        self.assertEqual(item['window']['why'], 'volume')
        self.assertEqual(len(self.sensor.measure.window.timeline), 2 + m.TIMELINE_HEADROOM)


    # --- where a move left the caret ---
    def located(self):
        """Replaces the caret reading: `self.at_end` is where Writer left the caret, and each
        reading is recorded with the view it was asked of."""
        self.at_end = False
        self.readings = []

        def caret_at_end(doc, view):
            self.readings.append(view)
            return self.at_end
        real = sensor_module.caret_at_end
        sensor_module.caret_at_end = caret_at_end
        self.addCleanup(setattr, sensor_module, 'caret_at_end', real)

    def test_the_caret_is_read_at_the_next_event_and_not_in_the_handler_of_the_move(self):
        """Writer hands the key to the handler before the caret moves (make test-host): what
        the handler of Ctrl+End would read is where the caret was. The next key reads where it
        went, and Ctrl+End to the end of the text is no jump."""
        self.located()
        view = object()
        mod1 = CONSTANTS['com.sun.star.awt.KeyModifier.MOD1']
        self.press(KEY_A, 1000.0)
        self.clock.now = 1000.2
        self.sensor.on_key(key(sensor_module._key('END'), modifiers=mod1), view)
        self.assertEqual(self.readings, [], 'nothing read while the caret has not moved')
        self.at_end = True                               # Writer moves the caret now
        self.press(KEY_B, 1000.4)
        self.assertEqual(self.readings, [view])
        _, window = self.sealed()
        self.assertEqual(window['counts']['jumps'], 0)
        self.assertEqual(window['counts']['reformulations'], 0)
        self.assertEqual(window['runs'], [['type', 1, 0], ['nav', 1, 0], ['type', 1, 0]])

    def test_a_key_typed_in_a_comment_or_in_an_object_edited_in_place_is_not_counted(self):
        """Writer hands the view's keys over while a comment or a chart has the keyboard (make
        test-host): the view then selects nothing, or the embedded object, and never text."""
        def view(selection):
            return types.SimpleNamespace(getSelection=lambda: selection)

        def selecting(*services):
            return types.SimpleNamespace(supportsService=lambda name: name in services)

        comment = view(None)
        chart = view(selecting('com.sun.star.text.TextEmbeddedObject'))
        text = view(selecting('com.sun.star.text.TextRanges'))
        picture = view(selecting('com.sun.star.text.TextGraphicObject'))
        for at, where in enumerate((comment, chart, text, comment, picture)):
            self.clock.now = 1000.0 + at / 5
            self.sensor.on_key(key(KEY_A + at), where)
            self.sensor.on_key_released(key(KEY_A + at))
        _, window = self.sealed()
        self.assertEqual(self.keystrokes(window), 2, 'the text, and the picture as before')
        self.assertEqual([run[:2] for run in window['runs']], [['type', 2]])

    def test_a_view_that_cannot_say_what_it_selects_removes_no_keystroke(self):
        def broken():
            raise RuntimeError('disposed')
        self.clock.now = 1000.0
        self.sensor.on_key(key(KEY_A), types.SimpleNamespace(getSelection=broken))
        _, window = self.sealed()
        self.assertEqual(self.keystrokes(window), 1)

    def test_a_click_that_lands_elsewhere_is_a_jump_and_a_trip(self):
        self.located()
        self.press(KEY_A, 1000.0)
        self.clock.now = 1000.2
        self.sensor.on_click(object())
        self.press(KEY_B, 1000.4)
        _, window = self.sealed()
        self.assertEqual(window['counts']['jumps'], 1)
        self.assertEqual(window['counts']['reformulations'], 1)

    def test_sealing_the_window_settles_the_last_move(self):
        self.located()
        view = object()
        self.press(KEY_A, 1000.0)
        self.clock.now = 1000.2
        self.sensor.on_click(view)
        self.at_end = True
        _, window = self.sealed()
        self.assertEqual(self.readings, [view])
        self.assertEqual(window['counts']['jumps'], 0)
        self.assertEqual([run[0] for run in window['runs']], ['type', 'click'])

    def test_nothing_is_read_when_no_move_waits(self):
        self.located()
        self.press(KEY_A, 1000.0)
        self.press(KEY_B, 1000.2)
        self.sealed()
        self.assertEqual(self.readings, [])

    def test_a_caret_that_cannot_be_read_is_not_at_the_end(self):
        def unreadable():
            raise RuntimeError('the view is being closed')
        controller = types.SimpleNamespace(getViewCursor=unreadable)
        self.assertFalse(sensor_module.caret_at_end(self.doc, controller))

    def test_the_handlers_hand_over_their_own_view(self):
        seen = []
        self.sensor.on_key = lambda event, view: seen.append(view)
        self.sensor.on_click = lambda view: seen.append(view)
        sensor_module.KeyHandler(self.sensor, 'vue 1').keyPressed(key(KEY_A))
        sensor_module.MouseHandler(self.sensor, 'vue 2').mousePressed(None)
        self.assertEqual(seen, ['vue 1', 'vue 2'])

    # --- a copy is hashed off the UI thread ---
    def test_a_copy_is_hashed_on_another_thread_and_a_paste_before_it_ended_is_answered(self):
        """Ctrl+A, Ctrl+C on a dissertation is a few hundred milliseconds of hashing: not on
        the thread LibreOffice draws with. A paste that arrives before the hashing ended is
        still the student's own text coming back — not skipped, not compared half-built."""
        text = ('La mesure de la rédaction repose sur des compteurs et jamais sur le texte '
                'lui-même, ce que chaque agent tient de la même façon.')
        caller = threading.current_thread()
        hashed_on = []
        gate = threading.Event()
        real_shingles = m.shingles

        def slow_shingles(value):
            hashed_on.append(threading.current_thread())
            if threading.current_thread() is not caller:
                gate.wait(5)                             # the worker is slow
            return real_shingles(value)
        real_selection, real_clipboard = sensor_module.selection_text, sensor_module.clipboard_text
        sensor_module.selection_text = lambda doc: text
        sensor_module.clipboard_text = lambda ctx: text
        m.shingles = slow_shingles
        try:
            self.clock.now = 1000.0
            self.sensor.on_copy()
            (copy,) = self.sensor.measure.own_text
            self.assertNotIn(caller, hashed_on, 'the copy itself hashes nothing on the UI thread')
            self.assertEqual(self.sensor.measure.window.timeline[-1][0], 'copy', 'the run is written at once')
            self.clock.now = 1001.0
            self.sensor.on_paste()
            self.assertEqual(self.sensor.measure.window.macro_revisions, 1)
            self.assertEqual(self.sensor.measure.window.paste_events, 0)
            gate.set()
            for worker in [t for t in threading.enumerate() if t.name == 'certimens-hash']:
                worker.join(5)
        finally:
            m.shingles = real_shingles
            sensor_module.selection_text, sensor_module.clipboard_text = real_selection, real_clipboard
        self.assertEqual(copy.marks, frozenset(real_shingles(text)))
        self.assertIsNone(copy.text)

    def test_a_copy_hashed_in_the_background_is_recognised_later(self):
        text = 'Un paragraphe entier que l\'étudiant envoie au correcteur et reprend ensuite.'
        real_selection, real_clipboard = sensor_module.selection_text, sensor_module.clipboard_text
        sensor_module.selection_text = lambda doc: text
        sensor_module.clipboard_text = lambda ctx: text
        try:
            self.clock.now = 1000.0
            self.sensor.on_copy()
            for worker in [t for t in threading.enumerate() if t.name == 'certimens-hash']:
                worker.join(5)
            (copy,) = self.sensor.measure.own_text
            self.assertEqual(copy.marks, frozenset(m.shingles(text)))
            self.clock.now = 1001.0
            self.sensor.on_paste()
        finally:
            sensor_module.selection_text, sensor_module.clipboard_text = real_selection, real_clipboard
        self.assertEqual(self.sensor.measure.window.timeline[-1], ['self', len(text)])

    # --- Save As ---
    def test_after_save_as_the_document_goes_on_in_the_new_file(self):
        """Open A, Save As B, keep typing: the windows are B's, the record is bound to B, and
        the name follows. Writer has already moved the document when OnSaveAsDone arrives."""
        first = pathlib.Path(self.dir, 'A.odt')
        second = pathlib.Path(self.dir, 'B.odt')
        for path in (first, second):
            path.write_text('x', encoding='utf-8')
        doc = Document('Introduction')
        doc.url = first.as_uri()
        doc.properties.values[sensor_module.DOCUMENT_ID_PROPERTY] = '7b3f1a2c-5d6e-4f80-9a1b-2c3d4e5f6071'
        self.engine.state['engineIds']['7b3f1a2c-5d6e-4f80-9a1b-2c3d4e5f6071'] = 'eng1'
        self.engine.state['engineSources']['7b3f1a2c-5d6e-4f80-9a1b-2c3d4e5f6071'] = first.as_uri()
        sensor = sensor_module.DocumentSensor(None, self.engine, doc)
        sensor._arm_idle = lambda: None
        self.assertEqual(sensor.source, first.as_uri())

        doc.url = second.as_uri()
        sensor_module.DocumentEvents(sensor).documentEventOccured(types.SimpleNamespace(EventName='OnSaveAsDone'))

        identity = '7b3f1a2c-5d6e-4f80-9a1b-2c3d4e5f6071'
        self.assertEqual(sensor.source, second.as_uri())
        self.assertEqual(self.engine.state['engineSources'][identity], second.as_uri())
        self.assertEqual(self.engine.state['titles'][identity], 'B')
        self.clock.now = 1000.0
        sensor.on_key(key(KEY_A))
        sensor.flush('idle')
        self.assertEqual(self.engine.state['queue'][-1]['documentSource'], second.as_uri())
        # B, opened again, is the same document; A, left behind, is a version of its own.
        self.assertTrue(self.engine.binds(identity, second.as_uri()))
        self.assertFalse(self.engine.binds(identity, first.as_uri()))

    def test_a_duplicate_names_no_engine_document_any_more(self):
        """Left in the copy, the original's record would be offered again at its next opening."""
        first, second = (pathlib.Path(self.dir, name) for name in ('A.odt', 'B.odt'))
        for path in (first, second):
            path.write_text('x', encoding='utf-8')
        identity = '7b3f1a2c-5d6e-4f80-9a1b-2c3d4e5f6071'
        self.engine.state['engineIds'][identity] = 'eng1'
        self.engine.state['engineSources'][identity] = first.as_uri()
        for name, url in (('a copy', second.as_uri()), ('a new document made from it', '')):
            with self.subTest(document=name):
                doc = Document('Introduction')
                doc.url = url
                doc.properties.values[sensor_module.DOCUMENT_ID_PROPERTY] = identity
                doc.properties.values[sensor_module.ENGINE_DOCUMENT_PROPERTY] = 'eng1'
                sensor = sensor_module.DocumentSensor(None, self.engine, doc)
                self.assertTrue(sensor.duplicate)
                self.assertNotEqual(sensor.doc_id, identity)
                self.assertEqual(sensor_module.engine_document(doc), '')


class IdleTimerTest(unittest.TestCase):
    """One thread for the idle delay of a document, where each gesture used to start a
    `threading.Timer` of its own: same promise — the work runs once, the delay after the last
    gesture, unless the window was sealed first."""

    def timer(self, delay=0.05):
        self.fired = threading.Semaphore(0)
        timer = sensor_module.IdleTimer(delay, self.fired.release)
        self.addCleanup(timer.close)
        return timer

    def test_it_fires_once_after_the_last_gesture(self):
        timer = self.timer()
        for _ in range(50):
            timer.arm()
        thread = timer.thread
        self.assertTrue(self.fired.acquire(timeout=5))
        self.assertFalse(self.fired.acquire(timeout=0.2))
        # And again after the next gesture, on the same thread.
        timer.arm()
        self.assertTrue(self.fired.acquire(timeout=5))
        self.assertIs(timer.thread, thread)

    def test_a_gesture_pushes_the_deadline_back(self):
        timer = self.timer(0.3)
        timer.arm()
        time.sleep(0.2)
        timer.arm()
        self.assertFalse(self.fired.acquire(timeout=0.2))
        self.assertTrue(self.fired.acquire(timeout=5))

    def test_cancelled_it_does_not_fire_and_closed_its_thread_ends(self):
        timer = self.timer()
        timer.arm()
        timer.cancel()
        self.assertFalse(self.fired.acquire(timeout=0.2))
        thread = timer.thread
        timer.close()
        thread.join(5)
        self.assertFalse(thread.is_alive())
        # Armed again after that — a close that was vetoed — it starts again.
        timer.arm()
        self.assertTrue(self.fired.acquire(timeout=5))


class SensorIdleTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.engine = Engine(os.path.join(self.dir, 'certimens.json'))
        self.engine.state['config'] = {'token': 'api1', 'email': 'a@b.fr'}
        self.sensor = sensor_module.DocumentSensor(None, self.engine, Document('Introduction'))

    def test_a_key_starts_no_thread_of_its_own_and_the_window_is_sealed_when_idle(self):
        self.sensor.idle_timer.delay = 0.05
        before = threading.active_count()
        for _ in range(20):
            # Keys without a code — an « é » — are never read as a repeat: twenty keystrokes.
            self.sensor.on_key(key(0, char='é'))
        self.assertLessEqual(threading.active_count(), before + 1)
        deadline = time.time() + 5
        while not self.engine.status()[1] and time.time() < deadline:
            time.sleep(0.01)
        self.assertEqual(self.engine.status()[1], 1)
        self.sensor.detach()
        self.assertIsNone(self.sensor.idle_timer.thread)

    def test_a_last_window_that_cannot_be_queued_still_unhooks_the_document(self):
        self.sensor.idle_timer.arm()
        self.sensor.flush = mock.Mock(side_effect=OSError('disk full'))
        with self.assertRaises(OSError):
            self.sensor.detach()
        self.assertIsNone(self.sensor.idle_timer.thread)
        self.assertEqual(self.sensor.views, [])


if __name__ == '__main__':
    unittest.main()


class Range:
    """A range of a View's text as UNO hands one over: the view cursor, or a text cursor made
    from it. Words are runs of letters, which is all these tests need of Writer's own rules."""

    def __init__(self, view, start, end):
        self.view, self.start, self.end = view, start, end

    def isCollapsed(self):
        return self.start == self.end

    def getText(self):
        return self.view

    def getStart(self):
        return Range(self.view, self.start, self.start)

    def getEnd(self):
        return Range(self.view, self.end, self.end)

    def getString(self):
        self.view.strings += 1
        return self.view.text[self.start:self.end]

    def _to(self, place, expand):
        """Moves the caret end of the range: left of its start, or right of its end."""
        moved = place not in (self.start, self.end)
        if place < self.start:
            self.start = place
            if not expand:
                self.end = place
        else:
            self.end = place
            if not expand:
                self.start = place
        return moved

    def goLeft(self, count, expand):
        return self._to(max(0, self.start - count), expand)

    def goRight(self, count, expand):
        return self._to(min(len(self.view.text), self.end + count), expand)

    def isStartOfWord(self):
        text, at = self.view.text, self.start
        return at < len(text) and text[at].isalpha() and (at == 0 or not text[at - 1].isalpha())

    def gotoStartOfWord(self, expand):
        at = self.start
        while at > 0 and self.view.text[at - 1].isalpha():
            at -= 1
        return self._to(at, expand)

    def gotoPreviousWord(self, expand):
        at = self.start
        while at > 0 and not self.view.text[at - 1].isalpha():
            at -= 1
        while at > 0 and self.view.text[at - 1].isalpha():
            at -= 1
        return self._to(at, expand)

    def gotoNextWord(self, expand):
        text, at = self.view.text, self.end
        while at < len(text) and text[at].isalpha():
            at += 1
        while at < len(text) and not text[at].isalpha():
            at += 1
        return self._to(at, expand)

    def gotoEndOfParagraph(self, expand):
        return self._to(len(self.view.text), expand)

    def gotoStartOfParagraph(self, expand):
        return self._to(0, expand)


class View:
    """A Writer view over one paragraph of text, and the keyboard in front of it: every key is
    handed to the sensor first and acted on afterwards, which is the order Writer keeps."""

    MOD1 = CONSTANTS['com.sun.star.awt.KeyModifier.MOD1']
    DELETE = sensor_module._key('DELETE')
    LEFT = sensor_module._key('LEFT')
    HOME = sensor_module._key('HOME')
    KEY_X = sensor_module._key('X')
    KEY_Z = sensor_module._key('Z')

    def __init__(self, test, text, caret=None):
        self.test = test
        self.text = text
        caret = len(text) if caret is None else caret
        self.cursor = Range(self, caret, caret)
        self.looks = 0          # how many times the sensor asked for the view cursor
        self.strings = 0        # and how many strings it read out of the text
        self.unreadable = False

    # --- what the sensor asks ---
    def getViewCursor(self):
        self.looks += 1
        if self.unreadable:
            raise RuntimeError('a view that no longer answers')
        return self.cursor

    def createTextCursorByRange(self, source):
        return Range(self, source.start, source.end)

    def compareRegionEnds(self, a, b):
        return (a.end < b.end) - (a.end > b.end)

    # --- the keyboard ---
    def _key(self, code, effect, modifiers=0, char='\x00'):
        self.test.clock.now += 0.15
        self.test.sensor.on_key(key(code, modifiers, char), self)
        effect()
        self.test.sensor.on_key_released(key(code))

    def _replace(self, start, end, text=''):
        self.text = self.text[:start] + text + self.text[end:]
        self.cursor = Range(self, start + len(text), start + len(text))

    def type(self, text):
        for char in text:
            # A letter has a key code; these tests give every one its own.
            self._key(2000 + ord(char), lambda c=char: self._replace(self.cursor.start, self.cursor.end, c), char=char)

    def select(self, words):
        """Selects `words` with the mouse: a click is all the sensor sees of it."""
        start = self.text.index(words)
        self.test.sensor.on_click(self)
        self.cursor = Range(self, start, start + len(words))

    def backspace(self, count=1, word=False):
        for _ in range(count):
            def effect():
                if self.cursor.isCollapsed():
                    at = start = self.cursor.start
                    if not word:
                        start = max(0, at - 1)
                    elif self.text[at - 1:at] in ('.', ','):
                        # Writer's own rule, which no cursor of the API follows: after
                        # punctuation, that is all a by-word erase takes.
                        start = at - 1
                    else:
                        while start > 0 and not self.text[start - 1].isalpha():
                            start -= 1
                        while start > 0 and self.text[start - 1].isalpha():
                            start -= 1
                    self._replace(start, at)
                else:
                    self._replace(self.cursor.start, self.cursor.end)
            self._key(BACKSPACE, effect, self.MOD1 if word else 0, '\x08')

    def delete(self, count=1):
        for _ in range(count):
            self._key(self.DELETE, lambda: self._replace(self.cursor.start, min(len(self.text), self.cursor.end + 1)),
                      char='\x7f')

    def hold_backspace(self, count):
        """One press and `count - 1` repeats, with no release between them."""
        for _ in range(count):
            self.test.clock.now += 0.03
            self.test.sensor.on_key(key(BACKSPACE, char='\x08'), self)
            self._replace(max(0, self.cursor.start - 1), self.cursor.start)
        self.test.sensor.on_key_released(key(BACKSPACE))

    def hold(self, char, count):
        for _ in range(count):
            self.test.clock.now += 0.03
            self.test.sensor.on_key(key(2000 + ord(char), char=char), self)
            self._replace(self.cursor.start, self.cursor.end, char)
        self.test.sensor.on_key_released(key(2000 + ord(char)))

    def home(self):
        self._key(self.HOME, lambda: setattr(self, 'cursor', Range(self, 0, 0)))

    def cut(self):
        self._key(self.KEY_X, lambda: self._replace(self.cursor.start, self.cursor.end), self.MOD1, 'x')

    def undo(self):
        self._key(self.KEY_Z, lambda: None, self.MOD1, 'z')


class RewriteSensorTest(unittest.TestCase):
    """Rewritten matter, from the keys of a view: what the sensor reads of the text a key is
    about to take out, and when it reads nothing at all."""

    HEAD = 'Au fond du jardin, '

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.engine = Engine(os.path.join(self.dir, 'certimens.json'))
        self.engine.state['config'] = {'token': 'api1', 'email': 'a@b.fr'}
        self.clock = Clock()
        self.clock.now = 1000.0
        sensor_module.time = self.clock
        self.sensor = sensor_module.DocumentSensor(None, self.engine, Document('Introduction'))
        self.sensor.measure.monotonic = self.clock.monotonic
        self.sensor.measure.wall = self.clock.time
        self.sensor.measure.start_session()
        self.sensor._arm_idle = lambda: None

    def tearDown(self):
        sensor_module.time = REAL_TIME
        shutil.rmtree(self.dir, ignore_errors=True)

    def view(self, words, tail=' attend.'):
        return View(self, self.HEAD + words + tail, len(self.HEAD + words))

    def rewrites(self):
        return self.sensor.measure.window.rewrites

    def sealed(self, reason='idle'):
        self.sensor.flush(reason)
        return self.engine.state['queue'][-1]['window']

    def test_the_examples_of_the_contract_erased_then_typed(self):
        examples = (('teh', 'the', 0), ('recieve', 'receive', 0), ('the big house', 'the big house', 0),
                    ('the big house', 'the bug house', 0), ('the big house', 'a small cottage by the sea', 26),
                    ('however', 'but', 10), ('the big house', '', 0))
        for removed, typed, adds in examples:
            with self.subTest(removed=removed, typed=typed):
                self.setUp()
                view = self.view(removed)
                view.backspace(len(removed))
                view.type(typed)
                view.home()                                     # the caret leaves
                self.assertEqual(view.text, self.HEAD + typed + ' attend.')
                self.assertEqual(self.rewrites(), adds)
                self.assertIn('rewrites', self.sealed()['counts'])

    def test_and_typed_over_a_selection(self):
        view = self.view('the big house')
        view.select('the big house')
        view.type('a small cottage')
        self.assertEqual(view.text, self.HEAD + 'a small cottage attend.')
        self.assertEqual(self.rewrites(), 26)

    def test_a_selection_deleted_then_another_wording(self):
        for erase in ('backspace', 'delete', 'cut'):
            with self.subTest(erase):
                self.setUp()
                view = self.view('the big house')
                view.select('the big house')
                getattr(view, erase)()
                view.type('a small cottage')
                self.assertEqual(self.rewrites(), 26)

    def test_words_erased_at_once_are_read_once_they_are_gone(self):
        """Where a by-word erase stops is Writer's rule: the sensor reads the paragraph up to
        the caret before the key and at the next event, and what is missing is what went."""
        view = self.view('the big house.')
        view.backspace(4, word=True)                # the full stop alone, then three words
        self.assertEqual(view.text, self.HEAD + ' attend.')
        self.assertEqual(self.sensor.measure.rewrite.removed, 'big house.')  # the last one is not read yet
        view.type('a small cottage')
        self.assertEqual(self.rewrites(), 28)

    def test_a_word_erased_last_is_read_before_the_window_is_sealed(self):
        view = self.view('however')
        view.backspace(1, word=True)
        view.type('but')
        view.backspace(1, word=True)
        self.assertEqual(self.sealed('pause')['counts']['rewrites'], 0)      # nothing in its place
        view = self.view('however')
        view.backspace(1, word=True)
        self.sensor.flush('idle')
        self.assertEqual(self.sensor.measure.rewrite.removed, 'however')

    def test_a_word_erase_that_cannot_be_read_back_leaves_the_count_out(self):
        view = self.view('the big house')
        view.backspace(1, word=True)
        view.unreadable = True
        view.type('x')
        self.assertNotIn('rewrites', self.sealed()['counts'])

    def test_delete_takes_what_follows_the_caret(self):
        view = View(self, self.HEAD + 'the big house attend.', len(self.HEAD))
        view.delete(13)
        self.assertEqual(self.sensor.measure.rewrite.removed, 'the big house')
        view.type('a small cottage')
        self.assertEqual(self.rewrites(), 26)

    def test_a_held_key_is_read_at_every_repeat(self):
        view = self.view('sentence one.')
        view.hold_backspace(13)
        self.assertEqual(self.sensor.measure.rewrite.removed, 'sentence one.')
        view.hold('x', 13)
        self.assertEqual(self.rewrites(), 26)
        # And the word typed back over the junk is a round trip.
        view.backspace(13)
        view.type('sentence one.')
        self.assertEqual(self.rewrites(), 26)

    def test_a_run_of_typing_reads_nothing_and_backspace_one_character(self):
        view = self.view('', tail='')
        view.type('Une phrase')
        self.assertEqual((view.looks, view.strings), (1, 0))    # the first key looked for a selection
        view.backspace(3)
        self.assertEqual((view.looks, view.strings), (4, 3))
        view.type('ase encore')
        self.assertEqual((view.looks, view.strings), (4, 3))
        view.home()
        view.type('x')
        # After a move, the next key looks again: once for where the move landed, once for a
        # selection. Still no string read.
        self.assertEqual((view.looks, view.strings), (6, 3))

    def test_a_selection_too_long_to_hold_is_never_read(self):
        view = View(self, 'mot ' * 5000)
        view.select('mot ' * 5000)
        view.type('x')
        self.assertEqual(view.strings, 0)
        self.assertIsNone(self.sensor.measure.rewrite)
        self.assertEqual(self.sealed()['counts']['rewrites'], 0)

    def test_undo_from_the_menu_drops_what_was_pending(self):
        view = self.view('the big house')
        view.backspace(13)
        forwarded = []
        slave = types.SimpleNamespace(dispatch=lambda url, args: forwarded.append(url))
        interceptor = sensor_module.PasteInterceptor(self.sensor)
        interceptor.setSlaveDispatchProvider(types.SimpleNamespace(queryDispatch=lambda *args: slave))
        interceptor.queryDispatch(types.SimpleNamespace(Complete='.uno:Undo'), '', 0).dispatch('.uno:Undo', ())
        self.assertEqual(forwarded, ['.uno:Undo'])
        self.assertIsNone(self.sensor.measure.rewrite)
        view.type('a small cottage')
        self.assertEqual(self.rewrites(), 0)

    def test_undo_from_the_keyboard_as_well(self):
        view = self.view('the big house')
        view.backspace(13)
        view.undo()
        view.type('a small cottage')
        self.assertEqual(self.rewrites(), 0)

    def test_a_paste_in_its_place_is_not_rewritten_matter(self):
        view = self.view('the big house')
        view.backspace(13)
        self.sensor.on_paste()
        view.type('et la suite')
        self.assertEqual(self.rewrites(), 0)

    def test_a_view_that_cannot_be_read_leaves_the_count_out(self):
        view = self.view('the big house')
        view.unreadable = True
        view.backspace(2)
        self.assertNotIn('rewrites', self.sealed()['counts'])
        view.unreadable = False
        view.backspace(11)
        view.type('a small cottage')
        self.assertEqual(self.sealed()['counts']['rewrites'], 22)

    def test_no_text_reaches_the_queue(self):
        view = self.view('the big house')
        view.backspace(13)
        view.type('a small cottage')
        self.sealed()
        with open(self.engine.path, encoding='utf-8') as handle:
            stored = handle.read()
        self.assertIn('"rewrites":26', stored)
        self.assertNotIn('house', stored)
        self.assertNotIn('cottage', stored)


class EntryPointTest(unittest.TestCase):
    """What an entry point of this extension does with an exception of its own.

    LibreOffice runs every Python extension in one interpreter: `sys.excepthook` belongs to all
    of them, so this agent counts its own failures where its own entry points catch them
    (error.runtime, docs/moteur.md) — and lets none of them reach LibreOffice.
    """

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.engine = Engine(os.path.join(self.dir, 'certimens.json'))
        self.sensor = sensor_module.DocumentSensor(None, self.engine, Document('Introduction'))

    def broken(self, *args):
        raise RuntimeError('a bug of ours, quoting "what the student wrote"')

    def runtime_errors(self):
        return self.engine.state['telemetry']['counts'].get('error.runtime', 0)

    def test_a_listener_that_fails_lets_the_key_through_and_counts_it(self):
        self.sensor.on_key = self.broken
        self.sensor.on_key_released = self.broken
        handler = sensor_module.KeyHandler(self.sensor)

        self.assertFalse(handler.keyPressed(key(KEY_A)))
        self.assertFalse(handler.keyReleased(key(KEY_A)))
        self.assertEqual(self.runtime_errors(), 2)
        # A count, never the text of the exception.
        self.assertNotIn('student', repr(self.engine.state['telemetry']))

    def test_a_paste_that_fails_to_be_measured_is_still_pasted(self):
        self.sensor.on_paste = self.broken
        forwarded = []
        slave = types.SimpleNamespace(dispatch=lambda url, args: forwarded.append(url))

        sensor_module.PasteDispatch(self.sensor, slave).dispatch('.uno:Paste', ())

        self.assertEqual(forwarded, ['.uno:Paste'])
        self.assertEqual(self.runtime_errors(), 1)

    def test_a_timer_or_a_focus_change_that_fails_is_counted_and_dies_quietly(self):
        self.sensor.flush = self.broken
        self.sensor.on_deactivated = self.broken

        self.assertIsNone(self.sensor.guarded('idle flush', self.sensor.flush, 'idle'))
        sensor_module.FocusListener(self.sensor).windowDeactivated(None)

        self.assertEqual(self.runtime_errors(), 2)

    def test_what_works_is_not_counted(self):
        self.assertEqual(self.sensor.guarded('touche', lambda: 'ok'), 'ok')
        self.assertEqual(self.runtime_errors(), 0)


def _import_agent():
    """agent.py, which also imports dialogs.py for the suite's name: a stand-in for that one when
    no other test has imported it, taken back out afterwards."""
    name = 'certimens_agent.dialogs'
    stand_in = name not in sys.modules
    if stand_in:
        dialogs = types.ModuleType(name)
        dialogs.office_product = lambda ctx: ('', '')
        sys.modules[name] = dialogs
    try:
        from certimens_agent import agent
    finally:
        if stand_in:
            del sys.modules[name]
    return agent


class SensorUnavailableTest(unittest.TestCase):
    """A Writer view the sensor cannot hook onto is a document nobody measures: said once per
    document (sensor.unavailable), beside the fault that says where (error.runtime)."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        agent_module = _import_agent()
        self.agent = agent_module.Agent.__new__(agent_module.Agent)
        self.agent.engine = Engine(os.path.join(self.dir, 'certimens.json'))
        self.agent.sensors = {}
        self.agent.unattached = set()

    def counts(self):
        return self.agent.engine.state['telemetry']['counts']

    def test_once_per_document_and_never_raised(self):
        def refuses(doc):
            raise RuntimeError('addKeyHandler refused')
        self.agent.sensor = refuses
        first, second = Document(), Document()
        first.getPropertyValue = lambda name: 'uid-1'
        second.getPropertyValue = lambda name: 'uid-2'
        for doc in (first, first, second):
            self.agent.attach(doc, object())
        self.assertEqual(self.counts(), {'error.runtime': 3, 'sensor.unavailable': 2})

    def test_a_view_hooked_onto_counts_nothing(self):
        attached = []
        self.agent.sensor = lambda doc: types.SimpleNamespace(attach_view=attached.append)
        self.agent.attach(Document(), 'view')
        self.assertEqual(attached, ['view'])
        self.assertEqual(self.counts(), {})


class StatementWindowsOfTheAgentTest(unittest.TestCase):
    """The statement window is not modal (dialogs.py): nobody waits on it, so it is the agent
    that takes it down — with its document, and with the account it was read under."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.module = _import_agent()
        self.agent = self.module.Agent.__new__(self.module.Agent)
        self.agent.engine = Engine(os.path.join(self.dir, 'certimens.json'))
        self.agent.sensors = {}
        self.agent.unattached = set()
        self.agent.statements = {}
        self.closed = []

    def window(self, name):
        return types.SimpleNamespace(close=lambda: self.closed.append(name))

    def unload(self, uid):
        doc = Document()
        doc.getPropertyValue = lambda name: uid
        with mock.patch.object(self.module, 'is_writer', lambda doc: True):
            self.agent.documentEventOccured(types.SimpleNamespace(Source=doc, EventName='OnUnload'))

    def test_it_closes_with_its_document_and_not_with_another(self):
        self.agent.statements = {'uid-1': self.window('one'), 'uid-2': self.window('two')}
        self.unload('uid-1')
        self.assertEqual(self.closed, ['one'])
        self.assertEqual(list(self.agent.statements), ['uid-2'])
        self.unload('uid-3')
        self.assertEqual(self.closed, ['one'])

    def test_a_sign_out_closes_every_one(self):
        self.agent.statements = {'uid-1': self.window('one'), 'uid-2': self.window('two')}
        self.agent.close_statements()
        self.assertEqual(self.closed, ['one', 'two'])

    def test_a_new_agent_closes_them_before_the_account_leaves(self):
        ctx = types.SimpleNamespace(ServiceManager=types.SimpleNamespace(
            createInstanceWithContext=lambda service, ctx: types.SimpleNamespace(
                substituteVariables=lambda variable, required: 'file://' + self.dir)))
        with mock.patch.object(self.module.uno, 'fileUrlToSystemPath', lambda url: url[len('file://'):], create=True):
            agent = self.module.Agent(ctx)
        self.assertEqual(agent.statements, {})
        self.assertIn(agent.close_statements, agent.engine.before_logout)
