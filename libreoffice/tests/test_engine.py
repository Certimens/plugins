"""engine.py against a local fake HTTP engine."""

import base64
import http.client
import io
import json
import os
import pathlib
import platform
import re
import shutil
import socket
import ssl
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src', 'pythonpath'))

from certimens_agent import engine as engine_module
from certimens_agent import i18n
from certimens_agent.engine import Engine, HttpError

SESSION = 'p3Vq0hJmR2aXw9LkT1yZ5g'


def window(seq=0, **blocks):
    """A sealed window as measure.take hands it over, numbered seq: five keys typed in 800 ms."""
    return {'seq': seq, 'at': 1000000 + seq * 10000, 'mono': seq * 10000, 'ms': 2000, 'why': 'idle',
            'active': 800, 'runs': [['type', 5, 800]],
            'counts': {'corrections': 0, 'reformulations': 0, 'revisions': 0, 'jumps': 0, 'exits': 0,
                       'back_keys': 0, 'back_chars': 0},
            'dwell': {'bins': [], 'rollover': 0}, **blocks,
            'sum': {'keys': 5 * (seq + 1), 'chars': 0, 'pastes': 0}}


def windows_sent():
    """Every window the fake engine received, in the order they arrived."""
    return [sent for call in FakeEngine.calls if call[1].endswith('/metrics') for sent in call[2]['windows']]


class FakeEngine(BaseHTTPRequestHandler):
    calls = []
    declared = []
    # The bodies exactly as they arrived, byte for byte: the shape of a body is its key order
    # and its spacing, and a parsed body has lost both.
    raw = []
    # A refusal decided on what the push contains: given the parsed body, it returns
    # (status, body) to refuse with, or None to accept.
    metrics_reply = None
    down = False
    # An engine that is there and fails: it answers 503 to everything.
    failing = False
    # What POST /api/documents answers instead of creating, once per entry: (status, body).
    creation_errors = []
    # A refusal of every push, whatever it contains: the body of a 400.
    metrics_error = None
    put_error = None
    # Whether the pairing is still waiting for somebody to confirm the code.
    device_pending = False
    # The account a token belongs to, so a test can pair a second student on one installation.
    account_email = None
    # A refusal of the poll, as (status, body): a code that expired, one somebody refused, or a
    # rate limiter in front of the engine.
    device_error = None
    next_file = 1
    next_token = 0
    # The agent's reports to the Faro receiver, as (raw body, headers), the status they are
    # answered with (the receiver's 202 by default), and what happens while one is on its way.
    telemetry = []
    telemetry_status = 202
    telemetry_during = None
    # Whatever stands in front of the engine and answers in its place — a proxy's page, a
    # redirect, something that is not HTTP: given the handler, it writes the answer itself and
    # returns True, or returns None to let the engine answer.
    raw_reply = None
    # What /api/auth/me says beyond the account, what /api/auth/tokens lists (None: one token
    # that does not expire), what a document read carries beyond its name, and the Retry-After
    # header a 429 or a 503 is answered with.
    me_extra = {}
    tokens = None
    document_extra = {}
    retry_after = None
    # The tokens ended so far; whether this engine is one that does not take a sign-out from an
    # agent; whether deleting the id the agent kept ends the token it holds, or how it refuses.
    dead = set()
    older = False
    revokes = True
    revoke_error = None
    # What the answer that hands the token out says beside it.
    token_extra = {}

    def log_message(self, *args):
        pass

    def _page(self, status, content_type, content=b'', location=None):
        """An answer written as it is, whatever its body claims to be."""
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        if location:
            self.send_header('Location', location)
        self.end_headers()
        self.wfile.write(content)
        return True

    def _reply(self, status, body=None):
        self.send_response(status)
        if FakeEngine.retry_after is not None and status in (429, 503):
            self.send_header('Retry-After', FakeEngine.retry_after)
        if body is None:
            self.send_header('Content-Type', 'text/plain')
            self.end_headers()
            self.wfile.write(b'Created')
            return
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())

    def _handle(self):
        length = int(self.headers.get('Content-Length') or 0)
        received = self.rfile.read(length) if length else b''
        body = json.loads(received) if length else None
        if self.path.endswith('/metrics'):
            FakeEngine.raw.append(received)
        FakeEngine.calls.append((self.command, self.path, body, self.headers.get('Authorization')))
        # Kept apart from the tuple above, which half the file unpacks by shape.
        FakeEngine.declared.append((self.path, self.headers.get('X-Certimens-Agent')))
        if FakeEngine.down:
            # No answer at all — the connection is dropped, as an engine out of reach leaves
            # it. An engine that answers an error is another case, with tests of its own.
            self.close_connection = True
            return None
        if FakeEngine.raw_reply and FakeEngine.raw_reply(self):
            return None
        if FakeEngine.failing:
            return self._reply(503, {'error': 'unavailable'})
        if self.path == '/api/documents' and self.command == 'POST' and FakeEngine.creation_errors:
            return self._reply(*FakeEngine.creation_errors.pop(0))
        if self.path in ('/faro/agents', '/faro/agents/anonymous') and self.command == 'POST':
            FakeEngine.telemetry.append((received, dict(self.headers)))
            if FakeEngine.telemetry_during:
                FakeEngine.telemetry_during()
            if FakeEngine.telemetry_status == 202:
                return self._reply(202, {})
            return self._reply(FakeEngine.telemetry_status, {'error': 'refused'})
        # Pairing: no password anywhere. The agent asks for a code, polls until somebody
        # confirms it in their Certimens space, then reads who the token belongs to.
        if self.path == '/api/auth/device' and self.command == 'POST':
            FakeEngine.next_token += 1
            return self._reply(201, {'device_code': f'dev{FakeEngine.next_token}',
                                     'user_code': 'CDFH-JKMN',
                                     'verification_uri': 'http://127.0.0.1/device',
                                     'verification_uri_complete': 'http://127.0.0.1/device?code=CDFH-JKMN',
                                     'expires_in': 600, 'interval': 0})
        if self.path == '/api/auth/device/token' and self.command == 'POST':
            if FakeEngine.device_error:
                return self._reply(*FakeEngine.device_error)
            if FakeEngine.device_pending:
                return self._reply(400, {'code': 'device_authorization_pending', 'error': 'not yet'})
            FakeEngine.next_token += 1
            return self._reply(200, {'token': f'api{FakeEngine.next_token}', **FakeEngine.token_extra})
        # A token this engine ended: it says so to every call that carries it.
        bearer = (self.headers.get('Authorization') or '').replace('Bearer ', '')
        if self.path == '/api/auth/logout' and self.command == 'POST':
            if FakeEngine.older:
                return self._reply(403, {'code': 'agent_scope_forbidden', 'error': 'forbidden'})
            FakeEngine.dead.add(bearer)
            self.send_response(204)
            self.end_headers()
            return None
        if bearer in FakeEngine.dead:
            return self._reply(401, {'code': 'unauthenticated', 'error': 'unauthorized'})
        if self.path == '/api/auth/me':
            email = FakeEngine.account_email or 'a@b.fr'
            return self._reply(200, {'email': email, 'role': FakeEngine.account_role, 'display_name': 'A B',
                                     **FakeEngine.me_extra})
        if self.path == '/api/assignments' and self.command == 'GET':
            return self._reply(200, [])
        if self.path == '/api/auth/tokens' and self.command == 'GET':
            if FakeEngine.tokens is not None:
                return self._reply(200, FakeEngine.tokens)
            return self._reply(200, [{'id': 'tid1', 'label': 'Extension LibreOffice — 2026-10-10'}])
        if self.path.startswith('/api/auth/tokens/') and self.command == 'DELETE':
            if FakeEngine.revoke_error:
                return self._reply(*FakeEngine.revoke_error)
            if FakeEngine.revokes:
                FakeEngine.dead.add(bearer)
            return self._reply(204)
        if self.path == '/api/documents' and self.command == 'POST':
            FakeEngine.next_file += 1
            FakeEngine.documents[f'f{FakeEngine.next_file}'] = body['name']
            return self._reply(201, {'id': f'f{FakeEngine.next_file}', 'name': body['name']})
        if self.path.startswith('/api/documents/') and self.command == 'GET':
            if FakeEngine.document_error:
                return self._reply(*FakeEngine.document_error)
            file_id = self.path.rsplit('/', 1)[-1]
            if file_id not in FakeEngine.documents:
                return self._reply(404, {'error': 'not found'})
            return self._reply(200, {'id': file_id, 'name': FakeEngine.documents[file_id],
                                     **FakeEngine.document_extra})
        if self.path.endswith('/metrics'):
            if FakeEngine.metrics_error:
                return self._reply(400, FakeEngine.metrics_error)
            decided = FakeEngine.metrics_reply and FakeEngine.metrics_reply(body)
            if decided:
                return self._reply(*decided)
            return self._reply(201)
        if self.path.startswith('/api/documents/') and self.command == 'PUT':
            if FakeEngine.put_error:
                return self._reply(*FakeEngine.put_error)
            return self._reply(200, {'id': self.path.rsplit('/', 1)[-1], **body})
        return self._reply(404, {'error': 'not found'})

    do_GET = do_POST = do_PUT = do_DELETE = _handle


class EngineTest(unittest.TestCase):
    def setUp(self):
        FakeEngine.calls = []
        FakeEngine.declared = []
        FakeEngine.raw = []
        FakeEngine.metrics_reply = None
        FakeEngine.down = False
        FakeEngine.failing = False
        FakeEngine.creation_errors = []
        FakeEngine.metrics_error = None
        FakeEngine.put_error = None
        FakeEngine.device_pending = False
        FakeEngine.account_email = None
        FakeEngine.account_role = 'student'
        FakeEngine.documents = {}
        FakeEngine.document_error = None
        FakeEngine.device_error = None
        FakeEngine.telemetry = []
        FakeEngine.telemetry_status = 202
        FakeEngine.telemetry_during = None
        FakeEngine.raw_reply = None
        FakeEngine.me_extra = {}
        FakeEngine.tokens = None
        FakeEngine.document_extra = {}
        FakeEngine.retry_after = None
        FakeEngine.dead = set()
        FakeEngine.older = False
        FakeEngine.revokes = True
        FakeEngine.revoke_error = None
        FakeEngine.token_extra = {}
        self.server = HTTPServer(('127.0.0.1', 0), FakeEngine)
        threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True).start()
        self.url = f'http://127.0.0.1:{self.server.server_port}'
        self.dir = tempfile.mkdtemp()
        self.engine = Engine(os.path.join(self.dir, 'certimens.json'))

    def tearDown(self):
        # shutdown stops serve_forever; server_close releases the listening socket. Without the
        # second, every test leaves one open — and the profile directory on disk with it.
        self.server.shutdown()
        self.server.server_close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def pair(self):
        """The whole pairing, as the window runs it: a code, one poll, then the token kept."""
        pairing = self.engine.start_pairing(self.url)
        token = self.engine.poll_pairing(pairing)
        return self.engine.adopt_token(pairing['engineUrl'], token)

    def test_pairing_keeps_the_token_and_asks_for_no_password(self):
        me = self.pair()

        self.assertEqual(me['email'], 'a@b.fr')
        self.assertTrue(self.engine.config()['token'])
        self.assertEqual(self.engine.config()['tokenId'], 'tid1')
        self.assertEqual(self.engine.config()['displayName'], 'A B')
        # Nothing resembling a password ever left this machine.
        self.assertFalse(any(body and 'password' in body for _, _, body, _ in FakeEngine.calls))

    def test_pairing_declares_what_this_agent_is(self):
        self.engine.start_pairing(self.url)

        _, _, body, _ = FakeEngine.calls[0]
        # Shown to the student at the moment they confirm, so they can tell what they are
        # letting in. The engine trusts it for nothing.
        self.assertEqual(body['client'], i18n.t('pair.clientWriter'))

    def test_pairing_waits_rather_than_failing_while_nobody_has_confirmed(self):
        FakeEngine.device_pending = True
        pairing = self.engine.start_pairing(self.url)

        # None, not an exception: the window keeps asking. An expired or refused code does
        # raise, because each means something the student has to be told.
        self.assertIsNone(self.engine.poll_pairing(pairing))
        self.assertFalse(self.engine.config().get('token'))

    def test_pairing_asked_too_often_waits_longer_rather_than_giving_up(self):
        """A 429 is the rate limiter, not a refusal: the exchange is alive on the other side.

        Two students pairing from the same campus address are enough to meet it, and an agent
        that read it as a failure would drop a code its owner is about to confirm.
        """
        FakeEngine.device_error = (429, {'error': 'too many requests'})
        pairing = self.engine.start_pairing(self.url)
        interval = pairing['interval']

        self.assertIsNone(self.engine.poll_pairing(pairing))
        # And the next attempt waits longer, as RFC 8628 has it.
        self.assertGreater(pairing['interval'], interval)

    def test_a_refused_pairing_is_said_in_the_student_language(self):
        """The engine answers in English, its only language: "device_denied" is reworded here.

        It is the one moment the student is watching a screen and waiting, and the sentence they
        read has to say what happened — not "access denied", which is the sentence for a token
        the engine no longer honours, and says nothing about a code waiting to be confirmed.
        """
        FakeEngine.device_error = (401, {'code': 'device_denied', 'error': 'this authorization was refused'})
        pairing = self.engine.start_pairing(self.url)

        with self.assertRaises(HttpError) as ctx:
            self.engine.poll_pairing(pairing)
        self.assertEqual(ctx.exception.message, i18n.t('pair.denied'))

    # --- a file that names its engine document ---
    def test_a_file_that_names_its_engine_document_is_taken_back(self):
        """The same .odt opened in Word, or on another machine, keeps one record."""
        self.pair()
        FakeEngine.documents['f9'] = 'Mémoire'

        file = self.engine.resume_engine_document('doc1', 'f9', 'Mémoire', 'file:///home/a/m.odt')

        self.assertEqual(file['id'], 'f9')
        self.assertEqual(self.engine.engine_id('doc1'), 'f9')
        FakeEngine.calls = []
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window())
        self.engine.drain()
        # No second document was opened: the measurements went to the one the file named.
        self.assertEqual([c for c in FakeEngine.calls if c[:2] == ('POST', '/api/documents')], [])
        self.assertEqual([c[1] for c in FakeEngine.calls if c[1].endswith('/metrics')],
                         ['/api/documents/f9/metrics'])

    def test_a_document_that_is_not_this_account_s_is_not_taken_back(self):
        """A file a classmate sent carries their id: it is a file like any other here."""
        self.pair()
        FakeEngine.document_error = (403, {'error': 'forbidden'})

        self.assertIsNone(self.engine.resume_engine_document('doc1', 'f9', 'Mémoire'))
        self.assertIsNone(self.engine.engine_id('doc1'))

    def test_a_document_that_no_longer_exists_is_not_taken_back(self):
        self.pair()

        self.assertIsNone(self.engine.resume_engine_document('doc1', 'f9', 'Mémoire'))
        self.assertIsNone(self.engine.engine_id('doc1'))

    def test_only_a_student_takes_a_document_back(self):
        """A teacher may read a copy handed in to them: their keystrokes must not land in it."""
        self.pair()
        FakeEngine.account_role = 'teacher'
        FakeEngine.documents['f9'] = 'Mémoire'

        self.assertIsNone(self.engine.resume_engine_document('doc1', 'f9', 'Mémoire'))
        self.assertIsNone(self.engine.engine_id('doc1'))
        self.assertEqual([c for c in FakeEngine.calls if c[1].startswith('/api/documents/')], [])

    def test_an_id_shaped_like_a_route_never_reaches_one(self):
        """The id is read out of a file, where anyone who held it could have written anything."""
        self.pair()
        FakeEngine.calls = []

        for forged in ('../auth/tokens', 'f9/metrics', '', 'f' * 65, None, 42):
            self.assertIsNone(self.engine.resume_engine_document('doc1', forged, 'Mémoire'))
        self.assertEqual(FakeEngine.calls, [])

    def test_a_document_already_linked_here_is_left_alone(self):
        """Opening a file that names a document this profile already knows asks nothing."""
        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window())
        self.engine.drain()
        linked = self.engine.engine_id('doc1')
        FakeEngine.calls = []

        self.assertIsNone(self.engine.resume_engine_document('doc1', 'f9', 'Mémoire'))
        self.assertEqual(self.engine.engine_id('doc1'), linked)
        self.assertEqual(FakeEngine.calls, [])

    def test_queue_survives_offline_then_drains(self):
        self.pair()
        FakeEngine.down = True
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window())
        self.engine.drain()
        self.assertEqual(self.engine.status()[0]['state'], 'offline')
        # the queue is persisted: a fresh startup finds it again
        restarted = Engine(self.engine.path)
        self.assertEqual(restarted.status()[1], 1)
        FakeEngine.down = False
        FakeEngine.calls = []
        restarted.drain()
        self.assertEqual(restarted.status(), ({**restarted.status()[0], 'state': 'synced'}, 0))
        created = [c for c in FakeEngine.calls if c[:2] == ('POST', '/api/documents')]
        self.assertEqual(len(created), 1)
        body = [c for c in FakeEngine.calls if c[1].endswith('/metrics')][-1][2]
        self.assertEqual(body['session'], SESSION)
        # Queued while the engine still answered, as far as anyone knew: it does not say offline.
        self.assertEqual(body['windows'], [window()])
        self.assertTrue(FakeEngine.calls[-1][3].startswith('Bearer '))

    def test_an_interrupted_catch_up_does_not_resend_what_has_gone(self):
        """Draining the queue no longer writes the queue at every window, but a cursor beside it.

        The state is a single JSON document: writing anything into it rewrites the queue along
        with it. A day offline, caught up, paid that price once per window — measured at 120 ms
        for 5000 windows, which is minutes of disk and gigabytes written. What has to be written
        *between* two submissions is only "how far we got", and that is a number.

        What this test holds is the property the old write served: a window that has gone never
        goes again, even if the catch-up is cut in two.
        """
        self.pair()
        for i in range(4):
            self.engine.enqueue('doc1', 'Mémoire', SESSION, window(i))

        def cut_after_three(_body):
            # `down` is read when the next request comes in: the first three go through.
            if len([c for c in FakeEngine.calls if c[1].endswith('/metrics')]) >= 3:
                FakeEngine.down = True
            return  # nothing to refuse: this call goes through

        FakeEngine.metrics_reply = cut_after_three
        self.engine.drain()

        self.assertEqual(self.engine.status()[0]['state'], 'offline')
        self.assertEqual(self.engine.status()[1], 1, 'a single window is left to send')

        # The cursor lives beside the state, and a restart reads it: that is what makes the
        # catch-up exact even if LibreOffice stops halfway.
        restarted = Engine(self.engine.path)
        self.assertEqual(restarted.status()[1], 1)

        FakeEngine.down = False
        FakeEngine.metrics_reply = None
        FakeEngine.calls = []
        restarted.drain()

        self.assertEqual([sent['seq'] for sent in windows_sent()], [3],
                         'only the window that was left goes again')
        self.assertEqual(restarted.status()[1], 0)
        self.assertFalse(os.path.exists(restarted.path + '.sent'),
                         'an emptied queue leaves no cursor behind it')

    def test_a_window_written_offline_says_so(self):
        """`offline` does not describe the queue, it describes the window.

        A window written while the engine was still answering goes out saying nothing, even if
        it then waits for hours — that is the previous test's case. The one written
        once the engine is out of reach carries `offline: true`, and the engine draws a rate of
        writing offline from it, never a penalty.
        """
        self.pair()
        FakeEngine.down = True
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        self.assertEqual(self.engine.status()[0]['state'], 'offline')
        # This second window, though, is written knowing the engine does not answer.
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(1))

        FakeEngine.down = False
        FakeEngine.calls = []
        self.engine.drain()
        self.assertEqual([sent.get('offline') for sent in windows_sent()], [None, True],
                         'only the window written offline must declare it')

    def test_every_call_names_this_agent(self):
        """The engine stores what measured a window, and flags a push that names nothing.

        So the header is not an extra: omitting it would raise a signal on every honest window
        of every student using this extension, and a signal that fires on everything tells a
        reader nothing. The kind is the engine's vocabulary and nothing else; a checkout has no
        build to claim and sends the kind alone, which the engine accepts.
        """
        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window())
        self.engine.drain()

        pushed = [value for path, value in FakeEngine.declared if path.endswith('/metrics')]
        self.assertTrue(pushed, 'no measurement sent')
        for declared in pushed:
            self.assertRegex(declared, r'^libreoffice(/[A-Za-z0-9._+-]{1,32})?$')
        # Not only on the push: every call this agent makes says the same thing, from one place.
        self.assertTrue(all(value for _, value in FakeEngine.declared))

    def test_pause_survives_a_restart_and_does_not_hold_the_queue(self):
        """Suspending stops the measurement, not the sending.

        A pause that quietly lifted itself at the next start would be worse than none, and a
        pause that held back what was already measured would turn into a late, suspicious batch
        the day the student resumes.
        """
        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window())
        self.engine.set_paused(True)

        restarted = Engine(self.engine.path)
        self.assertTrue(restarted.paused())
        restarted.drain()
        self.assertEqual(restarted.status()[1], 0)
        self.assertTrue([c for c in FakeEngine.calls if c[1].endswith('/metrics')])

        restarted.set_paused(False)
        self.assertFalse(Engine(self.engine.path).paused())

    def test_rename_is_synced_once(self):
        self.pair()
        self.engine.enqueue('doc1', 'Brouillon', SESSION, window())
        self.engine.drain()
        self.engine.note_title('doc1', 'Mémoire final')
        self.engine.drain()
        self.engine.drain()
        renames = [c for c in FakeEngine.calls if c[0] == 'PUT' and c[2] == {'name': 'Mémoire final'}]
        self.assertEqual(len(renames), 1)

    def test_a_passed_deadline_is_refused_in_the_agent_wording(self):
        """The engine can only refuse in English: the sentence the student reads is ours.

        The code carries the rule, the message is only a fallback — an agent copying
        "this assignment's deadline has passed" would display English inside a French
        interface, and would leave out the one useful gesture: asking for the deadline to be
        pushed back.
        """
        self.pair()
        FakeEngine.put_error = (403, {'code': 'deadline_passed',
                                      'error': "this assignment's deadline has passed"})
        with self.assertRaises(HttpError) as ctx:
            self.engine.submit('f2', 'a1')
        self.assertEqual(ctx.exception.status, 403)
        self.assertEqual(ctx.exception.code, 'deadline_passed')
        self.assertEqual(ctx.exception.message, i18n.t('error.deadlinePassed'))

    def test_a_frozen_copy_does_not_hold_the_rename_forever(self):
        """Renaming a copy whose deadline has passed is refused: the queue must not suffer for it.

        Without this, the refusal came back from the drain every minute — syncing went to
        failed and the title was sent again endlessly, for a refusal the student can do nothing
        about.
        """
        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window())
        self.engine.drain()
        FakeEngine.put_error = (403, {'code': 'deadline_passed',
                                      'error': "this assignment's deadline has passed"})
        self.engine.note_title('doc1', 'Mémoire rendu')
        self.engine.drain()
        self.assertEqual(self.engine.status()[0]['state'], 'synced')
        FakeEngine.calls = []
        self.engine.drain()
        self.assertFalse([c for c in FakeEngine.calls if c[0] == 'PUT'])

    def rename_refused_once(self, code):
        """Locked, paused or not started: the rename is given up like the one of a copy past its
        deadline, instead of being asked again at every drain."""
        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window())
        self.engine.drain()
        FakeEngine.put_error = (403, {'code': code, 'error': 'refused in English'})
        self.engine.note_title('doc1', 'Mémoire rendu')
        FakeEngine.calls = []
        self.engine.drain()
        self.assertEqual(len([c for c in FakeEngine.calls if c[0] == 'PUT']), 1)
        self.assertEqual(self.engine.status()[0]['state'], 'synced')
        FakeEngine.calls = []
        self.engine.drain()
        self.engine.drain()
        self.assertFalse([c for c in FakeEngine.calls if c[0] == 'PUT'])

    def test_a_locked_exam_copy_refuses_the_rename_once(self):
        self.rename_refused_once('exam_locked')

    def test_a_paused_exam_refuses_the_rename_once(self):
        self.rename_refused_once('exam_paused')

    def test_an_exam_not_started_refuses_the_rename_once(self):
        self.rename_refused_once('exam_not_started')

    def test_upload_sends_the_docx_in_base64(self):
        self.pair()
        engine_id, _ = self.engine.create_file('doc1', 'Mémoire', 'Mémoire')
        self.engine.upload_docx('doc1', b'PK\x03\x04docx')
        method, path, body, _ = FakeEngine.calls[-1]
        self.assertEqual((method, path), ('PUT', f'/api/documents/{engine_id}'))
        self.assertEqual(base64.b64decode(body['document']), b'PK\x03\x04docx')

    def test_upload_without_file_is_refused(self):
        self.pair()
        with self.assertRaises(Exception) as ctx:
            self.engine.upload_docx('inconnu', b'PK\x03\x04')
        self.assertEqual(ctx.exception.status, 404)

    def test_upload_too_large_is_refused_before_the_network(self):
        self.pair()
        self.engine.create_file('doc1', 'Mémoire', 'Mémoire')
        FakeEngine.calls = []
        with self.assertRaises(Exception) as ctx:
            self.engine.upload_docx('doc1', b'x' * (19 * 1024 * 1024))
        self.assertEqual(ctx.exception.status, 413)
        self.assertEqual(FakeEngine.calls, [])

    # --- the statement of the assignment a document answers ---

    def statement_routes(self, assignment=None, attachments=None, content=None):
        """An engine that serves an assignment, the list of its handouts and one handout. Each
        of the three is a body, or a (status, body) refusal; None leaves the 404 of a route
        that is not there."""
        def reply(handler):
            if handler.command != 'GET' or not handler.path.startswith('/api/assignments/'):
                return None
            answer = {'/api/assignments/assign-1': assignment,
                      '/api/assignments/assign-1/attachments': attachments,
                      '/api/assignments/assign-1/attachments/att-1': content}.get(handler.path)
            if answer is None:
                return None
            if isinstance(answer, tuple) and isinstance(answer[0], int):
                handler._reply(*answer)
            elif isinstance(answer, bytes):
                handler.send_response(200)
                handler.send_header('Content-Type', 'application/pdf')
                handler.send_header('Content-Length', str(len(answer)))
                handler.end_headers()
                handler.wfile.write(answer)
            else:
                handler._reply(200, answer)
            return True
        FakeEngine.raw_reply = reply

    def rejected(self):
        return self.engine.state['telemetry']['counts'].get('error.rejected')

    def test_a_statement_is_read_as_text_with_its_handouts(self):
        self.pair()
        self.statement_routes({'id': 'assign-1', 'title': 'Dissertation', 'deadline': '2026-12-18T17:00:00Z',
                               'description': '<p>Rédigez <em>deux</em> parties.</p><script>alert(1)</script>'},
                              [{'id': 'att-1', 'name': 'sujet.pdf', 'size': 2048}])
        FakeEngine.calls = []
        bearer = 'Bearer ' + self.engine.config()['token']
        statement = self.engine.read_statement('assign-1')
        self.assertEqual(statement['title'], 'Dissertation')
        self.assertEqual(statement['text'], 'Rédigez deux parties.')
        self.assertEqual(statement['attachments'], [{'id': 'att-1', 'name': 'sujet.pdf', 'size': 2048}])
        self.assertEqual([(method, path, token) for method, path, _, token in FakeEngine.calls],
                         [('GET', '/api/assignments/assign-1', bearer),
                          ('GET', '/api/assignments/assign-1/attachments', bearer)])

    def test_an_exam_not_started_is_waiting_and_its_handouts_are_not_asked_for(self):
        self.pair()
        self.statement_routes({'id': 'assign-1', 'title': 'Partiel', 'description': '', 'exam_minutes': 90,
                               'exam_waiting': True}, [{'id': 'att-1', 'name': 'sujet.pdf'}])
        FakeEngine.calls = []
        statement = self.engine.read_statement('assign-1')
        self.assertTrue(statement['waiting'])
        self.assertEqual((statement['text'], statement['attachments'], statement['examMinutes']), ('', [], 90))
        self.assertEqual([path for _, path, _, _ in FakeEngine.calls], ['/api/assignments/assign-1'])

    def test_a_statement_that_is_not_there_is_an_answer_and_is_not_counted(self):
        self.pair()
        # Not started yet, or gone: the 404 of the engine.
        with self.assertRaises(HttpError) as ctx:
            self.engine.read_statement('assign-1')
        self.assertEqual(ctx.exception.status, 404)
        # An engine that does not let an agent read it.
        self.statement_routes((403, {'error': 'forbidden', 'code': 'agent_scope_forbidden'}))
        with self.assertRaises(HttpError) as ctx:
            self.engine.read_statement('assign-1')
        self.assertEqual((ctx.exception.status, ctx.exception.code), (403, 'agent_scope_forbidden'))
        self.assertIsNone(self.rejected())
        # A failure stays one, and is counted.
        self.statement_routes((500, {'error': 'boom'}))
        with self.assertRaises(HttpError) as ctx:
            self.engine.read_statement('assign-1')
        self.assertEqual(ctx.exception.status, 500)
        self.assertEqual(self.engine.state['telemetry']['counts'].get('error.engine'), 1)

    def test_handouts_refused_or_missing_leave_a_statement_without_them(self):
        self.pair()
        for refusal in ((403, {'error': 'no', 'code': 'exam_not_started'}), (404, {'error': 'not found'})):
            with self.subTest(refusal=refusal):
                self.statement_routes({'id': 'assign-1', 'title': 'TP', 'description': '<p>x</p>'}, refusal)
                statement = self.engine.read_statement('assign-1')
                self.assertEqual((statement['text'], statement['attachments']), ('x', []))
        self.assertIsNone(self.rejected())
        self.statement_routes({'id': 'assign-1', 'title': 'TP'}, (500, {'error': 'boom'}))
        with self.assertRaises(HttpError):
            self.engine.read_statement('assign-1')

    def test_an_answer_of_another_shape_is_not_a_statement(self):
        self.pair()
        self.statement_routes(['not', 'an', 'assignment'])
        with self.assertRaises(HttpError) as ctx:
            self.engine.read_statement('assign-1')
        self.assertEqual(ctx.exception.status, 0)
        self.statement_routes({'id': 'assign-1'}, {'not': 'a list'})
        with self.assertRaises(HttpError) as ctx:
            self.engine.read_statement('assign-1')
        self.assertEqual(ctx.exception.status, 0)

    def test_an_identifier_that_is_not_one_never_reaches_a_path(self):
        self.pair()
        FakeEngine.calls = []
        for value in ('../auth/tokens', 'a/b', '', None, 'x' * 65, 'a?b', 12):
            with self.subTest(value=value):
                for call in (lambda v=value: self.engine.read_statement(v),
                             lambda v=value: self.engine.read_attachment('assign-1', v),
                             lambda v=value: self.engine.read_attachment(v, 'att-1')):
                    with self.assertRaises(HttpError) as ctx:
                        call()
                    self.assertEqual(ctx.exception.status, 404)
        self.assertEqual(FakeEngine.calls, [])

    def test_a_handout_comes_back_as_bytes_under_the_token(self):
        self.pair()
        content = b'%PDF-1.7\x00\xff' + bytes(range(256))
        self.statement_routes(content=content)
        FakeEngine.calls = []
        bearer = 'Bearer ' + self.engine.config()['token']
        self.assertEqual(self.engine.read_attachment('assign-1', 'att-1'), content)
        self.assertEqual([(method, path, token) for method, path, _, token in FakeEngine.calls],
                         [('GET', '/api/assignments/assign-1/attachments/att-1', bearer)])
        # One that weighs nothing is still a handout.
        self.statement_routes(content=b'')
        self.assertEqual(self.engine.read_attachment('assign-1', 'att-1'), b'')

    def test_a_handout_refused_says_which_rule_refused_it(self):
        self.pair()
        self.statement_routes(content=(403, {'error': 'not started', 'code': 'exam_not_started'}))
        with self.assertRaises(HttpError) as ctx:
            self.engine.read_attachment('assign-1', 'att-1')
        self.assertEqual((ctx.exception.status, ctx.exception.code), (403, 'exam_not_started'))
        self.assertIsNone(self.rejected())

    def test_a_page_or_more_than_a_handout_weighs_is_no_handout(self):
        self.pair()
        FakeEngine.raw_reply = lambda handler: handler._page(200, 'text/html; charset=utf-8', b'<html>portail</html>')
        with self.assertRaises(HttpError) as ctx:
            self.engine.read_attachment('assign-1', 'att-1')
        self.assertEqual(ctx.exception.status, 0)
        self.assertEqual(self.engine.state['telemetry']['counts'].get('error.not_json'), 1)
        # Refused on what it declares, and on what it sends when it declared nothing.
        self.statement_routes(content=b'x' * 2048)
        with mock.patch.object(engine_module, 'STATEMENT_MAX_BYTES', 1024), self.assertRaises(HttpError) as ctx:
            self.engine.read_attachment('assign-1', 'att-1')
        self.assertEqual(ctx.exception.status, 413)
        FakeEngine.raw_reply = lambda handler: handler._page(200, 'application/pdf', b'x' * 2048)
        with mock.patch.object(engine_module, 'STATEMENT_MAX_BYTES', 1024), self.assertRaises(HttpError) as ctx:
            self.engine.read_attachment('assign-1', 'att-1')
        self.assertEqual(ctx.exception.status, 413)

    def test_state_file_is_private(self):
        self.pair()
        self.assertEqual(os.stat(self.engine.path).st_mode & 0o777, 0o600)

    def test_logout_revokes_the_token(self):
        self.pair()
        token = self.engine.config()['token']
        FakeEngine.calls = []
        self.assertEqual(self.engine.logout(), (True, True))
        # Ended by the token itself, and nothing else asked.
        self.assertEqual([c for c in FakeEngine.calls if '/auth/' in c[1]],
                         [('POST', '/api/auth/logout', None, 'Bearer ' + token)])
        self.assertFalse(self.engine.config().get('token'))
        self.assertEqual(self.engine.status()[0]['state'], 'unconfigured')

    def test_pairing_stores_only_the_token(self):
        self.pair()
        cfg = self.engine.config()
        self.assertTrue(cfg['token'])
        self.assertNotIn('password', self.engine.state['config'])
        # Pairing = ask for a code, poll, read the account, find this token's id. No password
        # route is called at all, because there is no password to send.
        paths = [c[1] for c in FakeEngine.calls]
        self.assertEqual(paths[:2], ['/api/auth/device', '/api/auth/device/token'])
        self.assertIn('/api/auth/me', paths)
        self.assertNotIn('/api/auth/login', paths)

    def test_logout_clears_what_the_token_authorised(self):
        """Revoking the token ends what it can do at the engine; this ends what it left here.

        The map, the titles and a queued window all outlived a sign-out, so the next account to
        pair inherited them and sent them under its own bearer, towards the previous student's
        engine documents — with neither student told.
        """
        self.pair()
        self.engine.enqueue('doc-1', 'Mémoire', SESSION, window())
        self.engine.note_title('doc-1', 'Mémoire')
        self.engine.drain()
        self.assertTrue(self.engine.state['engineIds'])
        self.engine.logout()
        self.assertEqual(self.engine.state['engineIds'], {})
        self.assertEqual(self.engine.state['titles'], {})
        self.assertEqual(self.engine.state['syncedTitles'], {})
        self.assertEqual(self.engine.state['queue'], [])
        self.assertFalse(self.engine.state['paused'])
        # The address and the language stay: the next pairing starts where this one did. The
        # previous student's address does not — the next one has no reason to read it.
        self.assertTrue(self.engine.config()['engineUrl'])
        self.assertEqual(self.engine.config()['email'], '')

    def test_logout_sends_what_the_session_measured(self):
        """A window measured under this token leaves under it, or not at all."""
        self.pair()
        self.engine.enqueue('doc-1', 'Mémoire', SESSION, window())
        FakeEngine.calls = []
        self.engine.logout()
        pushes = [c for c in FakeEngine.calls if c[0] == 'POST' and c[1].endswith('/metrics')]
        self.assertEqual(len(pushes), 1)

    def test_pairing_another_account_clears_the_previous_one(self):
        """Signing in again as somebody else, with no sign-out between, is the same door."""
        self.pair()
        self.engine.enqueue('doc-1', 'Mémoire', SESSION, window())
        self.engine.drain()
        self.assertTrue(self.engine.state['engineIds'])
        FakeEngine.account_email = 'quelquun.dautre@example.org'
        try:
            self.pair()
        finally:
            FakeEngine.account_email = None
        self.assertEqual(self.engine.state['engineIds'], {})
        self.assertEqual(self.engine.state['queue'], [])

    def test_measuring_follows_the_session_and_the_pause(self):
        self.assertFalse(self.engine.measuring())
        self.pair()
        self.assertTrue(self.engine.measuring())
        self.engine.set_paused(True)
        self.assertFalse(self.engine.measuring())
        self.engine.set_paused(False)
        self.engine.logout()
        self.assertFalse(self.engine.measuring())

    def test_an_identity_belongs_to_one_file(self):
        """The identity travels inside the document, so two files can carry the same one.

        A copy of the student's own file is enough — no attacker anywhere. The second file must
        not be handed the first file's engine document.
        """
        self.pair()
        first = os.path.join(self.dir, 'memoire.odt')
        pathlib.Path(first).write_text('x', encoding='utf-8')
        first_url = pathlib.Path(first).as_uri()
        self.engine.enqueue('doc-1', 'Mémoire', SESSION, window(), source=first_url)
        self.engine.drain()
        self.assertTrue(self.engine.engine_id('doc-1'))
        # The same identity, presented by another file that still exists on disk.
        second = os.path.join(self.dir, 'memoire-copie.odt')
        pathlib.Path(second).write_text('x', encoding='utf-8')
        self.assertFalse(self.engine.binds('doc-1', pathlib.Path(second).as_uri()))
        # The file it was created for keeps it.
        self.assertTrue(self.engine.binds('doc-1', first_url))
        # And an identity nothing has mapped yet binds to whoever presents it first.
        self.assertTrue(self.engine.binds('doc-inconnu', pathlib.Path(second).as_uri()))

    def test_a_renamed_file_keeps_its_record(self):
        """A rename or a move must keep one record, not split it in two."""
        self.pair()
        before = os.path.join(self.dir, 'brouillon.odt')
        pathlib.Path(before).write_text('x', encoding='utf-8')
        self.engine.enqueue('doc-1', 'Brouillon', SESSION, window(), source=pathlib.Path(before).as_uri())
        self.engine.drain()
        os.rename(before, os.path.join(self.dir, 'memoire.odt'))
        after = pathlib.Path(os.path.join(self.dir, 'memoire.odt')).as_uri()
        self.assertTrue(self.engine.binds('doc-1', after))
        self.assertTrue(self.engine.binds('doc-1', after))

    # --- Save As: the document goes on in the new file, the old one is left behind ---
    def files(self, *names):
        urls = []
        for name in names:
            path = os.path.join(self.dir, name)
            pathlib.Path(path).write_text('x', encoding='utf-8')
            urls.append(pathlib.Path(path).as_uri())
        return urls

    def test_save_as_carries_the_record_to_the_new_file(self):
        """Open A, Save As B, keep typing: B is the document being written, and A — still on
        disk, carrying the same identity — is the version left behind. The record follows B;
        A, opened again, is refused and gets an identity of its own."""
        self.pair()
        first, second = self.files('A.odt', 'B.odt')
        self.engine.enqueue('doc-1', 'A', SESSION, window(), source=first)
        self.engine.drain()
        self.engine.rebind('doc-1', second)
        self.assertTrue(self.engine.binds('doc-1', second))
        self.assertFalse(self.engine.binds('doc-1', first))
        # Written down, not only held: the next start of LibreOffice opens B under the record.
        reloaded = Engine(self.engine.path)
        self.assertEqual(reloaded.state['engineSources']['doc-1'], second)

    def test_save_as_before_the_record_exists_moves_the_waiting_windows(self):
        """Offline, nothing records a file yet but the queue: the windows written before the
        save name A, and the engine document created from the head of the queue would be bound
        to A — B would then split at its next opening."""
        self.pair()
        first, second = self.files('A.odt', 'B.odt')
        self.engine.enqueue('doc-1', 'A', SESSION, window(0), source=first)
        self.engine.enqueue('doc-2', 'Autre', SESSION, window(0), source=first + '-autre')
        self.engine.rebind('doc-1', second)
        sources = {item['documentId']: item['documentSource'] for item in self.engine.state['queue']}
        self.assertEqual(sources, {'doc-1': second, 'doc-2': first + '-autre'})
        self.engine.drain()
        self.assertEqual(self.engine.state['engineSources']['doc-1'], second)
        self.assertFalse(self.engine.binds('doc-1', first))

    def test_a_creation_already_on_its_way_records_the_new_file(self):
        """The drain read A from the head of the queue and is creating the document — on the
        network, without the state lock — when the save lands. It records B all the same."""
        self.pair()
        first, second = self.files('A.odt', 'B.odt')
        self.engine.enqueue('doc-1', 'A', SESSION, window(), source=first)
        create = self.engine._create_document

        def saved_meanwhile(*args, **kwargs):
            self.engine.rebind('doc-1', second)
            return create(*args, **kwargs)
        self.engine._create_document = saved_meanwhile
        self.engine.drain()
        self.assertEqual(self.engine.state['engineSources']['doc-1'], second)
        self.assertEqual(self.engine.moved, {})

    def test_save_as_of_a_document_never_saved_binds_it(self):
        self.pair()
        (second,) = self.files('B.odt')
        self.engine.enqueue('doc-1', 'Sans nom 1', SESSION, window(), source='')
        self.engine.drain()
        self.assertNotIn('doc-1', self.engine.state['engineSources'])
        self.engine.rebind('doc-1', second)
        self.assertEqual(self.engine.state['engineSources']['doc-1'], second)

    def test_state_file_never_world_readable(self):
        """The file carries the API token: it must be 0600 from its very first write."""
        self.pair()
        self.assertEqual(os.stat(self.engine.path).st_mode & 0o077, 0)

    def test_only_a_201_from_the_address_asked_says_the_windows_were_taken(self):
        """A maintenance page, a proxy's block page and a redirect to a login form all answer
        200: read as "sent", they emptied the queue of windows nobody had taken."""
        self.pair()

        def page(handler):
            if handler.path.endswith('/metrics'):
                return handler._page(200, 'text/html', b'<html>Maintenance</html>')
            return None

        def redirected_to(status):
            def reply(handler):
                if handler.path.endswith('/metrics'):
                    return handler._page(302, 'text/html', location='/landing')
                if handler.path == '/landing':
                    return handler._page(status, 'text/html', b'<html>Sign in</html>')
                return None
            return reply

        self.engine.enqueue('doc1', 'Mémoire', SESSION, window())
        # The last one is the same rule seen from its other side: a 201 is only the engine's
        # when it comes from the address the windows were sent to.
        for name, reply in (('a page', page), ('a redirect', redirected_to(200)),
                            ('a redirect to a 201', redirected_to(201))):
            with self.subTest(answer=name):
                FakeEngine.calls = []
                FakeEngine.raw_reply = staticmethod(reply)
                self.engine.drain()
                # The push did leave, and the answer to it did arrive.
                self.assertEqual(len(windows_sent()), 1)
                status, waiting = self.engine.status()
                self.assertEqual(waiting, 1)
                self.assertNotEqual(status['state'], 'synced')

        FakeEngine.raw_reply = None
        self.engine.drain()
        status, waiting = self.engine.status()
        self.assertEqual((status['state'], waiting), ('synced', 0))

    def test_a_404_on_a_document_is_only_believed_from_a_token_that_still_lives(self):
        """The read of a document serves public ones, so a token that died is answered 404
        there, like a stranger: forgetting the document on that word opened a second one at the
        next pairing. A call that requires the token says which of the two it is."""
        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window())
        self.engine.drain()
        linked = self.engine.engine_id('doc1')
        self.assertTrue(linked)
        FakeEngine.documents.clear()

        def revoked(handler):
            if handler.path == '/api/auth/me':
                handler._reply(401, {'error': 'revoked'})
                return True
            return None

        FakeEngine.raw_reply = staticmethod(revoked)
        with self.assertRaises(HttpError) as refused:
            self.engine.doc_info('doc1')
        self.assertEqual(refused.exception.status, 401)
        self.assertEqual(self.engine.engine_id('doc1'), linked)

        # The token is honoured: the document really is gone, and is forgotten as before.
        FakeEngine.raw_reply = None
        self.assertIsNone(self.engine.doc_info('doc1'))
        self.assertIsNone(self.engine.engine_id('doc1'))

    def test_a_status_that_says_nothing_does_not_stop_the_question(self):
        """Every sensor handler asks whether a session is open: a status holding no state is
        an answer of "not refused", never a KeyError on the student's keystroke."""
        self.pair()
        self.engine.state['status'] = {}
        self.assertTrue(self.engine.logged_in())


    # --- what the review of the client found ---
    def test_the_pairing_page_is_the_engine_s_own_or_its_device_page(self):
        """The address the student is told to open is a string from the server: kept only on
        the origin of the engine that was asked — scheme, host and port."""
        engine = 'https://moteur.univ.fr'
        for kept in ('https://moteur.univ.fr/pair', 'https://moteur.univ.fr:443/device?x=1',
                     'https://MOTEUR.univ.fr/pair'):
            with self.subTest(kept=kept):
                self.assertEqual(engine_module.verification_uri(kept, engine), kept)
        for refused in ('https://evil.example/pair', 'http://moteur.univ.fr/pair', 'https://moteur.univ.fr:8443/pair',
                        'https://moteur.univ.fr.evil.example/pair', 'https://moteur.univ.fr@evil.example/pair',
                        'javascript:alert(1)', 'https://moteur.univ.fr:port/pair', '', None, 12, ['https://moteur.univ.fr']):
            with self.subTest(refused=refused):
                self.assertEqual(engine_module.verification_uri(refused, engine), engine + '/device')
        # The fake engine names a page on another port than its own: the fallback is what is shown.
        pairing = self.engine.start_pairing(self.url)
        self.assertEqual(pairing['verificationUri'], self.url + '/device')
        self.assertNotIn('verificationUriComplete', pairing)

    def test_a_queue_entry_without_an_id_is_dropped_when_the_profile_is_read(self):
        """The drain reads `id` after the push and before the cursor moves: an entry without
        one was sent again every minute, and held every other document behind it."""
        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(1))
        with open(self.engine.path, encoding='utf-8') as handle:
            stored = json.load(handle)
        del stored['queue'][0]['id']
        stored['queue'].append({**stored['queue'][1], 'id': ['not', 'a', 'string']})
        with open(self.engine.path, 'w', encoding='utf-8') as handle:
            json.dump(stored, handle)

        again = Engine(self.engine.path)
        self.assertEqual([item['window']['seq'] for item in again.state['queue']], [1])
        again.drain()
        self.assertEqual([sent['seq'] for sent in windows_sent()], [1])
        self.assertEqual(again.status(), ({'state': 'synced'}, 0))

    def test_an_answer_longer_than_the_engine_s_is_not_read_whole(self):
        self.pair()
        self.engine.state['engineIds'] = {'doc1': 'f8'}
        FakeEngine.documents = {'f8': 'Mémoire'}
        FakeEngine.document_extra = {'padding': 'x' * 4096}
        with mock.patch.object(engine_module, 'RESPONSE_MAX_BYTES', 1024), self.assertRaises(HttpError) as ctx:
            self.engine.doc_info('doc1')
        # No answer of the engine's: nothing was learnt, and nothing forgotten.
        self.assertEqual(ctx.exception.status, 0)
        self.assertEqual(self.engine.engine_id('doc1'), 'f8')
        self.assertEqual(self.engine.state['telemetry']['counts'].get('error.not_json'), 1)
        # Under the bound, the same answer is read.
        self.assertEqual(self.engine.doc_info('doc1')['name'], 'Mémoire')

    def test_a_refusal_longer_than_the_engine_s_is_somebody_else_s(self):
        self.pair()
        self.engine.state['engineIds'] = {'doc1': 'f8'}
        FakeEngine.document_error = (404, {'error': 'not found', 'padding': 'x' * 4096})
        with mock.patch.object(engine_module, 'REFUSAL_MAX_BYTES', 1024), self.assertRaises(HttpError) as ctx:
            self.engine.doc_info('doc1')
        self.assertTrue(ctx.exception.not_json)
        self.assertFalse(ctx.exception.by_engine)
        # A 404 nobody can attribute to the engine forgets no document.
        self.assertEqual(self.engine.engine_id('doc1'), 'f8')

    def test_a_pairing_the_profile_cannot_keep_signs_nobody_in(self):
        """The token was in memory and in no file: signed in until LibreOffice closed, then
        never again, with a token alive at the engine that nobody here could name."""
        pairing = self.engine.start_pairing(self.url)
        token = self.engine.poll_pairing(pairing)
        epoch, account = self.engine.epoch, self.engine.account
        with mock.patch.object(Engine, '_save', side_effect=OSError('disk full')), \
                self.assertRaises(HttpError) as ctx:
            self.engine.adopt_token(pairing['engineUrl'], token)
        self.assertEqual(ctx.exception.code, engine_module.STATE_UNWRITTEN)
        self.assertEqual(ctx.exception.message, i18n.t('error.stateUnwritten'))
        self.assertFalse(self.engine.logged_in())
        self.assertFalse(self.engine.config()['token'])
        self.assertEqual((self.engine.epoch, self.engine.account), (epoch, account))

    def test_a_pairing_that_cannot_be_kept_leaves_the_session_before_it_as_it_was(self):
        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        held = self.engine.config()['token']
        FakeEngine.account_email = 'autre@b.fr'
        pairing = self.engine.start_pairing(self.url)
        token = self.engine.poll_pairing(pairing)
        account = self.engine.account
        with mock.patch.object(Engine, '_save', side_effect=OSError('disk full')), self.assertRaises(HttpError):
            self.engine.adopt_token(pairing['engineUrl'], token)
        # Another account would have cleared the queue and the links: none of it happened.
        self.assertEqual(self.engine.config()['token'], held)
        self.assertEqual(self.engine.config()['email'], 'a@b.fr')
        self.assertEqual(self.engine.status()[1], 1)
        self.assertEqual(self.engine.account, account)

    def test_the_state_is_on_the_disk_before_it_replaces_the_one_before(self):
        order = []
        real_fsync, real_replace = os.fsync, os.replace

        def fsync(fd):
            order.append('fsync')
            return real_fsync(fd)

        def replace(source, target):
            order.append('replace')
            return real_replace(source, target)

        with mock.patch.object(engine_module.os, 'fsync', fsync), \
                mock.patch.object(engine_module.os, 'replace', replace):
            self.engine.set_paused(True)
        self.assertEqual(order, ['fsync', 'replace'])
        self.assertTrue(Engine(self.engine.path).paused())

    def test_the_state_is_encoded_in_one_piece(self):
        """`json.dump` encodes in pure Python, piece by piece, and this runs with the lock held
        at every sealed window: the state is written by `dumps`, without spaces."""
        self.pair()
        with mock.patch.object(engine_module.json, 'dump', side_effect=AssertionError('json.dump')):
            self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        with open(self.engine.path, encoding='utf-8') as handle:
            stored = handle.read()
        self.assertIn('"paused":false', stored)
        # And what is read back is what was queued, sent key for key in the contract's order.
        again = Engine(self.engine.path)
        again.drain()
        self.assertEqual(list(windows_sent()[0]), list(engine_module.wire_window(window(0))))

    def test_a_state_that_cannot_be_read_is_set_aside_not_written_over(self):
        self.pair()
        with open(self.engine.path, encoding='utf-8') as handle:
            whole = handle.read()
        cut = whole[:len(whole) // 2]
        with open(self.engine.path, 'w', encoding='utf-8') as handle:
            handle.write(cut)
        aside = self.engine.path + '.unreadable'

        again = Engine(self.engine.path)
        self.assertFalse(again.logged_in())
        again.set_paused(True)
        with open(aside, encoding='utf-8') as handle:
            self.assertEqual(handle.read(), cut)
        if os.name == 'posix':
            self.assertEqual(os.stat(aside).st_mode & 0o777, 0o600)
        # It may hold the token: a sign-out takes it away with the session.
        again.logout()
        self.assertFalse(os.path.exists(aside))

    def test_a_profile_with_no_state_sets_nothing_aside(self):
        Engine(os.path.join(self.dir, 'autre.json'))
        self.assertFalse([name for name in os.listdir(self.dir) if name.endswith('.unreadable')])

    def test_a_token_id_that_is_not_one_never_reaches_a_path(self):
        self.pair()
        FakeEngine.older = True
        config = dict(self.engine.config(), tokenId='../documents/f8')
        FakeEngine.calls = []
        self.assertFalse(self.engine.revoke(config))
        self.assertEqual([call[0] for call in FakeEngine.calls], ['POST'])


class WhatOnlyShowsWithTwoThingsAtOnceTest(unittest.TestCase):
    """A sign-out during a catch-up, a file whose name is taken, a take-back that could not be
    asked, an engine that refuses without being down."""

    setUp = EngineTest.setUp
    tearDown = EngineTest.tearDown
    pair = EngineTest.pair

    def created(self):
        return [call[2]['name'] for call in FakeEngine.calls if call[:2] == ('POST', '/api/documents')]

    def pushes(self):
        return [call[2] for call in FakeEngine.calls if call[1].endswith('/metrics')]

    # --- `offline` is an engine out of reach ---
    def test_a_window_queued_behind_a_refusal_is_not_stamped_offline(self):
        self.pair()
        FakeEngine.failing = True
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        self.assertEqual(self.engine.state['status'], {'state': 'offline', 'reached': True})
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(1))
        self.assertNotIn('offline', self.engine.state['queue'][-1]['window'])

    def test_a_rename_the_engine_refuses_is_final(self):
        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        self.engine.note_title('doc1', 'Mémoire final')
        FakeEngine.put_error = (409, {'code': 'document_name_taken', 'error': 'taken'})
        FakeEngine.calls = []
        self.engine.drain()
        self.engine.drain()
        self.assertEqual(len([c for c in FakeEngine.calls if c[0] == 'PUT']), 1)
        self.assertEqual(self.engine.state['status'], {'state': 'synced'})

    # --- a name already taken ---
    def test_a_document_created_from_a_window_takes_a_free_name(self):
        self.pair()
        FakeEngine.creation_errors = [(409, {'code': 'document_name_taken', 'error': 'taken'})]
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        names = self.created()
        self.assertEqual(names[0], 'Mémoire')
        self.assertRegex(names[1], r'^Mémoire \(\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\)$')
        self.assertEqual(len(self.pushes()), 1)

    def test_a_name_the_student_typed_is_said_not_changed(self):
        self.pair()
        FakeEngine.creation_errors = [(409, {'code': 'document_name_taken', 'error': 'taken'})]
        with self.assertRaises(HttpError) as ctx:
            self.engine.create_file('doc1', 'Mémoire', 'Mémoire')
        self.assertEqual(ctx.exception.code, 'document_name_taken')
        self.assertEqual(len(self.created()), 1)

    def test_a_creation_refused_keeps_the_window(self):
        """It is the document that was refused, not the window waiting for it."""
        self.pair()
        refusal = (409, {'code': 'document_name_taken', 'error': 'taken'})
        FakeEngine.creation_errors = [refusal, refusal]
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        self.assertEqual(self.engine.status()[1], 1)
        self.assertEqual(self.pushes(), [])

    def test_a_name_longer_than_the_engine_takes_is_cut(self):
        self.pair()
        self.engine.create_file('doc1', 'x' * 400, 'x')
        self.assertEqual(len(self.created()[0]), 255)

    # --- the take-back ---
    def test_a_file_opened_before_pairing_is_taken_back_at_its_first_window(self):
        FakeEngine.documents = {'f9': 'Mémoire'}
        self.engine.carry('doc1', 'f9', 'Mémoire')      # read out of the file, nobody signed in
        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        self.assertEqual(self.engine.engine_id('doc1'), 'f9')
        self.assertEqual(self.created(), [], 'a second document was opened')

    def test_a_take_back_that_cannot_be_asked_creates_nothing(self):
        self.pair()
        self.engine.carry('doc1', 'f9', 'Mémoire')
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        FakeEngine.failing = True
        self.engine.drain()
        self.assertEqual(self.created(), [])
        self.assertEqual(self.engine.status()[1], 1, 'the window waits')

    def test_a_file_that_names_somebody_else_s_document_gets_its_own(self):
        self.pair()
        FakeEngine.document_error = (403, {'error': 'forbidden'})
        self.engine.carry('doc1', 'f9', 'Mémoire')
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        self.assertEqual(self.created(), ['Mémoire'])

    # --- signing out ---
    def test_what_is_still_open_is_sealed_and_sent_before_the_token_goes(self):
        self.pair()
        self.engine.before_logout.append(
            lambda: self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0)))
        self.engine.logout()
        self.assertEqual(len(self.pushes()), 1)

    def test_a_window_sealed_after_the_sign_out_is_not_queued(self):
        self.pair()
        self.engine.logout()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.assertEqual(self.engine.state['queue'], [])

    def test_two_drains_never_take_the_same_windows(self):
        """A sign-out drains from the window's thread while the sending thread is at it."""
        self.pair()
        FakeEngine.down = True
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        for seq in range(1, 7):
            self.engine.enqueue('doc1', 'Mémoire', SESSION, window(seq))
        FakeEngine.down = False
        FakeEngine.calls = []
        threads = [threading.Thread(target=self.engine.drain) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(sorted(sent['seq'] for sent in windows_sent()), list(range(7)))

    # --- what a sign-out may claim ---
    def test_an_older_engine_is_asked_by_the_id_then_whether_the_token_still_lives(self):
        gone = (404, {'code': 'token_not_found', 'error': 'gone'})
        for name, kills, refusal, revoked in (
                ('revoked', True, None, True),
                # The id came from a list another agent headed: what died is that one's token.
                ('another token was revoked', False, None, False),
                ('an id it does not know, a token it still takes', False, gone, False),
                ('the engine failed', False, (503, {'error': 'down'}), False)):
            with self.subTest(engine=name):
                self.pair()
                FakeEngine.older, FakeEngine.revokes, FakeEngine.revoke_error = True, kills, refusal
                self.assertEqual(self.engine.logout(), (revoked, True))
                self.assertFalse(self.engine.config()['token'])

    def test_only_the_engine_says_a_token_is_revoked(self):
        """A portal's page, whatever its status, and no answer: the token may still be valid."""
        for status in (200, 401, 404, 429, 503):
            with self.subTest(status=status):
                FakeEngine.raw_reply = None
                self.pair()
                FakeEngine.raw_reply = staticmethod(
                    lambda handler, status=status: handler._page(status, 'text/html', b'<html></html>'))
                self.assertEqual(self.engine.logout(), (False, True))
        FakeEngine.raw_reply = None
        self.pair()
        FakeEngine.down = True
        self.assertEqual(self.engine.logout(), (False, True))

    def test_a_sign_out_is_complete_when_the_profile_cannot_be_written(self):
        """A full disk ended the sign-out halfway: revoked, and still signed in on screen."""
        def full(*args, **kwargs):
            raise OSError(28, 'No space left on device')

        def denied(*args, **kwargs):
            raise PermissionError(13, 'Permission denied')

        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window())
        with mock.patch.object(engine_module.tempfile, 'mkstemp', full):
            self.assertEqual(self.engine.logout(), (True, True))
        self.assertFalse(self.engine.logged_in())
        self.assertEqual(self.engine.state['queue'], [])
        self.assertFalse(os.path.exists(self.engine.path), 'the file still held the token')

        self.pair()
        with mock.patch.object(engine_module.tempfile, 'mkstemp', full), \
                mock.patch.object(engine_module.os, 'unlink', denied):
            self.assertEqual(self.engine.logout(), (True, False))
        self.assertFalse(self.engine.logged_in())
        self.assertEqual(self.engine.status()[0], {'state': 'unconfigured'})

    # --- whose session it is ---
    def test_the_ids_of_the_pairing_answer_are_kept(self):
        FakeEngine.token_extra = {'token_id': 'tid9', 'user_id': 'u1'}
        pairing = self.engine.start_pairing(self.url)
        token = self.engine.poll_pairing(pairing)
        self.engine.adopt_token(self.url, token, token_id=pairing['tokenId'], user_id=pairing['userId'])
        self.assertEqual(self.engine.config()['tokenId'], 'tid9')
        self.assertEqual(self.engine.config()['userId'], 'u1')

    def test_what_an_account_left_is_kept_only_for_the_same_account(self):
        cases = (
            ('the same, a new e-mail', {'id': 'u1'}, {'id': 'u1', 'email': 'new@b.fr'}, True),
            ('the same e-mail, two accounts', {'id': 'u1'}, {'id': 'u2'}, False),
            ('no id before', {}, {'id': 'u1'}, True),
            ('no id at all', {}, {'email': 'b@b.fr'}, False),
            # Nothing proves these are one account.
            ('nothing to tell them apart', {'email': ''}, {'email': ''}, False),
        )
        for name, before, after, kept in cases:
            with self.subTest(account=name):
                FakeEngine.me_extra = before
                self.pair()
                self.engine.state['engineIds'] = {'doc1': 'f9'}
                FakeEngine.me_extra = after
                self.pair()
                self.assertEqual(self.engine.state['engineIds'], {'doc1': 'f9'} if kept else {})
                self.engine.logout()

    def test_a_pairing_given_up_signs_nobody_in(self):
        self.assertIsNone(self.engine.adopt_token(self.url, 'api1', lambda: False))
        self.assertFalse(self.engine.logged_in())
        self.assertFalse(os.path.exists(self.engine.path))
        self.assertTrue(self.engine.revoke({'engineUrl': self.url, 'token': 'api1'}, just_given=True))
        FakeEngine.older = True
        self.assertTrue(self.engine.revoke({'engineUrl': self.url, 'token': 'api2'}, just_given=True))
        self.assertIn('/api/auth/tokens/tid1', [c[1] for c in FakeEngine.calls])

    def test_an_answer_that_comes_after_the_session_ended_writes_nothing(self):
        """Another account may have paired meanwhile: what was asked for the previous one is
        nobody's to write down."""
        FakeEngine.documents = {'f9': 'Mémoire'}
        calls = {
            'a creation': ('POST', '/api/documents',
                           lambda: self.engine.create_file('doc1', 'Mémoire', 'Mémoire')),
            'a take-back': ('GET', '/api/documents/f9',
                            lambda: self.engine.resume_engine_document('doc1', 'f9', 'Mémoire')),
        }
        for name, (method, path, call) in calls.items():
            with self.subTest(call=name):
                self.pair()

                def ended(handler, method=method, path=path):
                    if (handler.command, handler.path) == (method, path):
                        with self.engine.lock:
                            self.engine._clear_account_state()
                            self.engine.state['config']['token'] = 'next-account'

                FakeEngine.raw_reply = staticmethod(ended)
                with self.assertRaises(HttpError) as ctx:
                    call()
                self.assertEqual(ctx.exception.status, 401)
                self.assertEqual(self.engine.state['engineIds'], {})
                FakeEngine.raw_reply = None

    def test_a_send_that_outlives_its_session_leaves_the_next_one_alone(self):
        self.pair()

        def ended(handler):
            if handler.path.endswith('/metrics'):
                with self.engine.lock:
                    self.engine._clear_account_state()
                    self.engine.state['config']['token'] = 'next-account'
                    self.engine.state['status'] = {'state': 'idle'}
                    self.engine.enqueue('doc2', 'Autre', SESSION, window())

        FakeEngine.raw_reply = staticmethod(ended)
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window())
        self.engine.drain()
        self.assertEqual(len(windows_sent()), 1, 'the next account\'s window left under this token')
        self.assertEqual(self.engine.status(), ({'state': 'idle'}, 1))

    # --- a record belongs to one file ---
    def test_a_record_bound_to_another_file_is_not_taken_back(self):
        self.pair()
        FakeEngine.documents = {'f9': 'Mémoire'}
        original, copy = (pathlib.Path(self.dir, name) for name in ('A.odt', 'B.odt'))
        original.write_text('x', encoding='utf-8')
        copy.write_text('x', encoding='utf-8')
        self.engine.state['engineIds']['doc1'] = 'f9'
        self.engine.state['engineSources']['doc1'] = original.as_uri()
        FakeEngine.calls = []

        self.assertIsNone(self.engine.resume_engine_document('doc2', 'f9', 'B', copy.as_uri()))
        self.assertEqual(FakeEngine.calls, [], 'known here, the engine cannot tell')
        # Asked again where the document would be created: it gets one of its own.
        self.engine.carry('doc2', 'f9', 'B')
        self.engine.enqueue('doc2', 'B', SESSION, window(), copy.as_uri())
        self.engine.drain()
        self.assertNotIn(self.engine.engine_id('doc2'), (None, 'f9'))

        # The file is gone — moved, and its identity lost on the way: the record goes on.
        original.unlink()
        self.assertEqual(self.engine.resume_engine_document('doc3', 'f9', 'C', copy.as_uri())['id'], 'f9')

    def test_a_public_document_of_somebody_else_is_not_taken_back(self):
        FakeEngine.documents = {'f9': 'Mémoire'}
        FakeEngine.me_extra = {'id': 'u1'}
        self.pair()
        for owner in ({'user_id': 'u2'}, {}):
            with self.subTest(owner=owner):
                FakeEngine.document_extra = {'public': True, **owner}
                self.assertIsNone(self.engine.resume_engine_document('doc1', 'f9', 'Mémoire'))
        FakeEngine.document_extra = {'user_id': 'u1'}
        self.assertEqual(self.engine.resume_engine_document('doc1', 'f9', 'Mémoire')['id'], 'f9')

    def test_an_id_the_engine_cannot_read_is_nothing_to_take_back(self):
        """A 400 here held the queue for ever: the question was asked again at every drain."""
        self.pair()
        FakeEngine.document_error = (400, {'error': 'invalid id'})
        self.engine.carry('doc1', 'f9', 'Mémoire')
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window())
        self.engine.drain()
        self.assertEqual(self.engine.status(), ({'state': 'synced'}, 0))
        self.assertFalse(engine_module.valid_engine_id('f9\n'))

    def test_a_document_made_from_a_file_is_not_that_file(self):
        """A new document has no file yet, and carries what the file it was made from held."""
        template = pathlib.Path(self.dir, 'A.odt')
        template.write_text('x', encoding='utf-8')
        self.assertTrue(self.engine.binds('doc1', ''))
        self.engine.state['engineIds']['doc1'] = 'f9'
        self.assertTrue(self.engine.binds('doc1', ''), 'never bound to a file: this very document')
        self.engine.state['engineSources']['doc1'] = template.as_uri()
        self.assertFalse(self.engine.binds('doc1', ''))
        self.assertEqual(self.engine.state['engineSources']['doc1'], template.as_uri())

    # --- a document the engine refuses ---
    def test_a_refused_document_holds_up_no_other(self):
        quota = (403, {'code': 'school_quota_exceeded', 'error': 'quota'})
        self.pair()
        FakeEngine.creation_errors = [quota]
        for seq, document in enumerate(('doc1', 'doc2', 'doc1', 'doc2')):
            self.engine.enqueue(document, document, SESSION, window(seq))
        self.engine.drain()
        self.assertEqual([sent['seq'] for sent in windows_sent()], [1, 3])
        # Kept, in their order, and not said to be sent.
        said = {'count': 1, 'message': 'quota'}
        self.assertEqual(self.engine.status(), ({'state': 'idle', 'refused': said}, 2))
        self.assertTrue(self.engine.sync_text().endswith(i18n.t('sync.documentsRefused', **said)))
        self.assertEqual(self.engine.waiting(), (2, window(0)['at']))
        self.assertEqual([item['window']['seq'] for item in Engine(self.engine.path).state['queue']], [0, 2])
        # Asked again at the next drain: the quota may have been raised.
        self.engine.drain()
        self.assertEqual([sent['seq'] for sent in windows_sent()], [1, 3, 0, 2])
        self.assertEqual(self.engine.status(), ({'state': 'synced'}, 0))

    def test_a_push_the_engine_forbids_waits_behind_the_others(self):
        self.pair()
        self.engine.state['engineIds'] = {'doc1': 'f8', 'doc2': 'f9'}
        FakeEngine.raw_reply = staticmethod(
            lambda handler: (handler._reply(403, {'error': 'forbidden'}), True)[1]
            if handler.path == '/api/documents/f8/metrics' else None)
        self.engine.enqueue('doc1', 'doc1', SESSION, window(0))
        self.engine.enqueue('doc2', 'doc2', SESSION, window(1))
        self.engine.drain()
        self.assertEqual(self.engine.status()[0]['state'], 'idle')
        self.assertEqual([item['documentId'] for item in self.engine.state['queue']], ['doc1'])

    def test_a_404_the_engine_did_not_write_forgets_no_document(self):
        self.pair()
        self.engine.state['engineIds'] = {'doc1': 'f8'}
        FakeEngine.raw_reply = staticmethod(lambda handler: handler._page(404, 'text/html', b'<html></html>'))
        self.engine.enqueue('doc1', 'doc1', SESSION, window(0))
        self.engine.drain()
        self.assertEqual(self.engine.engine_id('doc1'), 'f8')
        self.assertEqual(self.engine.status()[1], 1)
        with self.assertRaises(HttpError):
            self.engine.doc_info('doc1')
        self.assertEqual(self.engine.engine_id('doc1'), 'f8')

    def test_a_write_cut_short_leaves_no_copy_of_the_token(self):
        left = pathlib.Path(self.dir, '.certimens-abc.tmp')
        other = pathlib.Path(self.dir, 'autre.tmp')
        for path in (left, other):
            path.write_text('{}', encoding='utf-8')
        Engine(self.engine.path)
        self.assertFalse(left.exists())
        self.assertTrue(other.exists())

    def test_an_id_no_engine_could_give_is_not_read_back(self):
        with open(self.engine.path, 'w', encoding='utf-8') as f:
            json.dump({'engineIds': {'doc1': '../auth/tokens', 'doc2': 'f9', 'doc3': 4},
                       'titles': {'doc1': ['x'], 'doc2': 'Mémoire'}}, f)
        state = Engine(self.engine.path).state
        self.assertEqual(state['engineIds'], {'doc2': 'f9'})
        self.assertEqual(state['titles'], {'doc2': 'Mémoire'})

    # --- what is read back ---
    def test_a_state_file_holding_the_wrong_things_does_not_stop_the_agent(self):
        with open(self.engine.path, 'w', encoding='utf-8') as f:
            json.dump({'config': None, 'queue': 'x', 'engineIds': [], 'paused': 'yes'}, f)
        engine = Engine(self.engine.path)
        self.assertEqual(engine.config()['token'], '')
        self.assertEqual(engine.state['queue'], [])
        self.assertFalse(engine.paused())

    def test_a_key_of_another_type_is_dropped_rather_than_read(self):
        """An address that was not a string stopped every call at `rstrip`, in every session."""
        with open(self.engine.path, 'w', encoding='utf-8') as f:
            json.dump({'config': {'engineUrl': 42, 'token': ['api1'], 'email': 'a@b.fr', 'exempt': 'no'},
                       'seenVersion': 3}, f)
        engine = Engine(self.engine.path)
        self.assertEqual(engine.config()['engineUrl'], engine_module.DEFAULT_ENGINE_URL)
        self.assertEqual(engine.config()['token'], '')
        self.assertEqual(engine.config()['email'], 'a@b.fr')
        self.assertFalse(engine.exempt())
        self.assertNotIn('seenVersion', engine.state)

    def test_an_answer_that_is_not_what_was_asked_for_is_a_refusal(self):
        self.pair()
        FakeEngine.creation_errors = [(200, ['not', 'a', 'document'])]
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        self.assertEqual(self.engine.state['status']['state'], 'offline')
        self.assertEqual(self.engine.status()[1], 1)

    def test_a_number_in_another_base_is_not_a_local_name(self):
        for address in ('http://0x08080808/', 'http://0x8.8/', 'http://017700000001/'):
            with self.subTest(address=address):
                self.assertFalse(engine_module.engine_url_allowed(address))
        self.assertTrue(engine_module.engine_url_allowed('http://moteur:9000'))

    def test_a_full_stop_of_another_script_does_not_make_a_public_host_a_local_name(self):
        """The resolver reads `moteur\u3002com` as moteur.com; in it there is no `.` to see."""
        for address in ('http://moteur\u3002com/', 'http://moteur\uff0ecom/', 'http://\u0660\u3002com'):
            with self.subTest(address=ascii(address)):
                self.assertFalse(engine_module.engine_url_allowed(address))


class AccountAndQueueTest(unittest.TestCase):
    """What the Certimens window says of the account and of the queue: a token about to expire,
    an account exempt from measurement, what waits and since when, a wait the engine asked for,
    and what the engine's read of a document says. The other agents hold the same rules."""

    setUp = EngineTest.setUp
    tearDown = EngineTest.tearDown
    pair = EngineTest.pair

    NOW = datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc)

    def pushes(self):
        return [call for call in FakeEngine.calls if call[1].endswith('/metrics')]

    def expiring(self, days):
        """Paired with a token that expires `days` local days after NOW."""
        expires = (self.NOW.astimezone() + timedelta(days=days)).astimezone(timezone.utc)
        FakeEngine.tokens = [{'id': 'tid1', 'label': 'x', 'created_at': '2026-06-01T00:00:00Z',
                              'expires_at': expires.strftime('%Y-%m-%dT%H:%M:%SZ')}]
        self.pair()

    # --- the token's expiry ---
    def test_the_expiry_of_this_token_is_kept_at_pairing(self):
        FakeEngine.tokens = [{'id': 'tid1', 'expires_at': '2027-06-08T10:00:00.123456789Z'},
                             {'id': 'tid0', 'expires_at': '2026-12-11T10:00:00Z'}]
        self.pair()
        self.assertEqual(self.engine.config()['tokenExpiresAt'], '2027-06-08T10:00:00.123456789Z')
        # Beside the token id, in the state file, and read back from it.
        self.assertEqual(Engine(self.engine.path).config()['tokenExpiresAt'], '2027-06-08T10:00:00.123456789Z')

    def test_a_token_that_does_not_expire_or_a_date_that_is_not_one_is_kept_empty(self):
        for answer in (None, [{'id': 'tid1', 'expires_at': 'soon'}], [{'id': 'tid1', 'expires_at': 42}],
                       [{'id': 'tid1', 'expires_at': '2027-02-31T10:00:00Z'}]):
            with self.subTest(answer=answer):
                FakeEngine.tokens = answer
                self.pair()
                self.assertEqual(self.engine.config()['tokenExpiresAt'], '')
                self.assertEqual(self.engine.account_notes(self.NOW)[0], '')

    def test_the_warning_starts_fourteen_days_before_and_counts_calendar_days(self):
        self.assertEqual(engine_module.TOKEN_EXPIRY_WARN_DAYS, 14)
        self.expiring(15)
        self.assertIsNone(self.engine.token_days_left(self.NOW))
        self.assertEqual(self.engine.account_notes(self.NOW)[0], '')
        self.expiring(14)
        self.assertEqual(self.engine.token_days_left(self.NOW), 14)
        self.assertEqual(self.engine.account_notes(self.NOW)[0], i18n.t('account.tokenExpires', days=14))
        self.expiring(2)
        self.assertEqual(self.engine.account_notes(self.NOW)[0], i18n.t('account.tokenExpires', days=2))
        for days in (1, 0):
            self.expiring(days)
            self.assertEqual(self.engine.account_notes(self.NOW)[0], i18n.t('account.tokenExpiresSoon'))
        # A date, not a span of 24 hours: late in the evening, a token that dies early the next
        # morning dies tomorrow, and one that dies in two days' morning does not.
        evening = self.NOW.astimezone().replace(hour=23, minute=30)
        self.expiring(2)
        self.assertEqual(self.engine.token_days_left(evening), 2)

    def test_the_warning_never_shows_the_token_and_goes_with_a_new_pairing(self):
        self.expiring(3)
        self.assertNotIn(self.engine.config()['token'], self.engine.account_notes(self.NOW)[0])
        FakeEngine.tokens = None
        self.pair()
        self.assertEqual(self.engine.account_notes(self.NOW), ('', ''))

    def test_an_installation_paired_before_asks_for_its_expiry_once(self):
        self.expiring(3)
        # As an earlier build left it: a token and its id, and no date.
        del self.engine.state['config']['tokenExpiresAt']
        self.assertFalse(self.engine.token_expiry_known())
        self.assertEqual(self.engine.account_notes(self.NOW)[0], '')
        FakeEngine.calls = []

        self.engine.read_token_expiry()
        self.engine.read_token_expiry()

        self.assertEqual([call[:2] for call in FakeEngine.calls], [('GET', '/api/auth/tokens')])
        self.assertEqual(self.engine.account_notes(self.NOW)[0], i18n.t('account.tokenExpires', days=3))
        # A token that does not expire is an answer too: '' is remembered, and not asked again.
        del self.engine.state['config']['tokenExpiresAt']
        FakeEngine.tokens = [{'id': 'tid1'}]
        FakeEngine.calls = []
        self.engine.read_token_expiry()
        self.engine.read_token_expiry()
        self.assertEqual(len(FakeEngine.calls), 1)
        self.assertEqual(self.engine.config()['tokenExpiresAt'], '')

    def test_no_answer_leaves_the_question_open_and_nobody_signed_in_asks_nothing(self):
        self.engine.read_token_expiry()
        self.assertEqual(FakeEngine.calls, [])
        self.pair()
        del self.engine.state['config']['tokenExpiresAt']
        FakeEngine.failing = True
        with self.assertRaises(HttpError):
            self.engine.read_token_expiry()
        self.assertFalse(self.engine.token_expiry_known())

    def test_the_state_file_keeps_these_keys_only_in_the_type_they_are_written_in(self):
        self.pair()
        self.engine.state['config'].update(tokenExpiresAt=42, exempt='yes')
        self.engine.state['status'] = {'state': 'offline', 'reached': True, 'retryAt': 'tomorrow'}
        self.engine._save()
        engine = Engine(self.engine.path)
        self.assertNotIn('tokenExpiresAt', engine.state['config'])
        self.assertNotIn('exempt', engine.state['config'])
        self.assertNotIn('retryAt', engine.state['status'])
        self.assertFalse(engine.exempt())
        self.assertIsNone(engine.retry_at())

    # --- an account exempt from measurement ---
    def test_an_exempt_account_queues_nothing_and_says_so(self):
        FakeEngine.me_extra = {'measurement_exempt': True}
        self.pair()
        self.assertTrue(self.engine.exempt())
        self.assertTrue(Engine(self.engine.path).exempt())
        FakeEngine.calls = []

        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()

        self.assertEqual(self.engine.state['queue'], [])
        self.assertEqual(self.pushes(), [])
        self.assertEqual(self.engine.account_notes(self.NOW)[1], i18n.t('account.exempt'))

    def test_the_exemption_follows_every_read_of_the_account_and_clears_itself(self):
        self.pair()
        self.assertFalse(self.engine.exempt())
        self.assertEqual(self.engine.account_notes(self.NOW)[1], '')
        # The window's own read of the account (the assignments) says it…
        FakeEngine.me_extra = {'measurement_exempt': True}
        self.engine.assignments()
        self.assertTrue(self.engine.exempt())
        # …a word that is not a boolean says nothing…
        FakeEngine.me_extra = {'measurement_exempt': 'true'}
        self.engine.assignments()
        self.assertFalse(self.engine.exempt())
        # …the take-back of a document reads the account too…
        FakeEngine.me_extra = {'measurement_exempt': True}
        self.engine.resume_engine_document('doc1', 'f9', 'Mémoire')
        self.assertTrue(self.engine.exempt())
        # …and an answer without the key lifts it: the windows are queued again.
        FakeEngine.me_extra = {}
        self.engine.assignments()
        self.assertFalse(self.engine.exempt())
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.assertEqual(len(self.engine.state['queue']), 1)

    def test_no_call_is_made_for_the_exemption(self):
        FakeEngine.me_extra = {'measurement_exempt': True}
        self.pair()
        FakeEngine.calls = []
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        self.engine.account_notes()
        self.engine.sync_text()
        self.assertEqual(FakeEngine.calls, [])

    def test_an_answer_for_another_token_says_nothing_of_this_account(self):
        self.pair()
        self.engine._note_me({'measurement_exempt': True}, 'a-token-since-replaced')
        self.assertFalse(self.engine.exempt())
        self.engine._note_me('<html>', self.engine.config()['token'])
        self.assertFalse(self.engine.exempt())
        self.engine._note_me({'measurement_exempt': True}, self.engine.config()['token'])
        self.assertTrue(self.engine.exempt())

    def test_a_sign_out_forgets_the_expiry_and_the_exemption(self):
        FakeEngine.me_extra = {'measurement_exempt': True}
        self.expiring(3)
        self.engine.logout()
        self.assertNotIn('tokenExpiresAt', self.engine.state['config'])
        self.assertEqual(self.engine.account_notes(self.NOW), ('', ''))

    # --- the queue made visible ---
    def test_the_line_says_how_many_windows_wait_and_since_when(self):
        self.pair()
        self.assertEqual(self.engine.waiting(), (0, None))
        self.assertEqual(self.engine.sync_text(), '')
        FakeEngine.down = True
        now = self.NOW.timestamp()
        today = int((now - 3600) * 1000)
        self.engine.enqueue('doc1', 'Mémoire', SESSION, {**window(0), 'at': today})
        self.engine.enqueue('doc1', 'Mémoire', SESSION, {**window(1), 'at': today + 60000})
        self.engine.drain()

        self.assertEqual(self.engine.waiting(), (2, today))
        since = datetime.fromtimestamp(today / 1000).strftime('%H:%M')
        self.assertEqual(self.engine.sync_text(now), i18n.t('sync.waitingSince', count=2, since=since))
        # Another day: the date is said with the time.
        later = now + 3 * 86400
        dated = datetime.fromtimestamp(today / 1000).strftime(i18n.t('assignment.dateFormat') + ' %H:%M')
        self.assertEqual(self.engine.sync_text(later), i18n.t('sync.waitingSince', count=2, since=dated))

    def test_what_has_already_left_is_not_waiting(self):
        self.pair()
        for seq in range(3):
            self.engine.enqueue('doc1', 'Mémoire', SESSION, window(seq))
        # Read while the second push is on its way, before the queue is compacted: the first
        # window is still at the head of the array, and is no longer waiting.
        seen = []

        def refuse_the_second(body):
            seen.append(self.engine.waiting())
            return (503, {'error': 'unavailable'}) if len(seen) > 1 else None
        FakeEngine.metrics_reply = refuse_the_second
        self.engine.drain()
        self.assertEqual(seen, [(3, window(0)['at']), (2, window(1)['at'])])
        self.assertEqual(self.engine.waiting(), (2, window(1)['at']))

    def test_send_now_is_the_drain_and_returns_what_it_left(self):
        self.pair()
        FakeEngine.down = True
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.assertEqual(self.engine.send_now(), {'state': 'offline', 'reached': False})
        FakeEngine.down = False
        self.assertEqual(self.engine.send_now(), {'state': 'synced'})
        self.assertEqual(self.engine.waiting(), (0, None))
        self.assertEqual(len(windows_sent()), 1)

    def test_send_now_does_not_bypass_a_drain_already_running(self):
        """The same lock as the minute loop: two drains took the same windows from the head."""
        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain_lock.acquire()
        try:
            asked = threading.Thread(target=self.engine.send_now, daemon=True)
            asked.start()
            asked.join(0.1)
            self.assertTrue(asked.is_alive())
            self.assertEqual(self.pushes(), [])
        finally:
            self.engine.drain_lock.release()
        asked.join(5)
        self.assertEqual(len(self.pushes()), 1)

    # --- Retry-After ---
    def test_retry_after_in_seconds_or_as_a_date_clamped(self):
        retry_after_s = engine_module.retry_after_s
        now = self.NOW.timestamp()
        self.assertEqual(engine_module.RETRY_AFTER_MAX_S, 15 * 60)
        self.assertEqual(retry_after_s('120', now), 120)
        self.assertEqual(retry_after_s(' 30 ', now), 30)
        self.assertEqual(retry_after_s('0', now), 1)
        self.assertEqual(retry_after_s('86400', now), 900)
        self.assertEqual(retry_after_s('9' * 12, now), 900)
        self.assertEqual(retry_after_s('Thu, 10 Dec 2026 12:02:00 GMT', now), 120)
        self.assertEqual(retry_after_s('Thu, 10 Dec 2026 11:00:00 GMT', now), 1)
        self.assertEqual(retry_after_s('Fri, 11 Dec 2026 12:00:00 GMT', now), 900)
        for unreadable in (None, '', 'soon', '-5', '1.5', '12 seconds', '9' * 13, 120, b'120'):
            with self.subTest(value=unreadable):
                self.assertIsNone(retry_after_s(unreadable, now))

    def test_a_wait_the_engine_asked_for_holds_the_loop_and_the_next_window(self):
        self.pair()
        FakeEngine.retry_after = '120'
        for status in (429, 503):
            with self.subTest(status=status):
                FakeEngine.metrics_reply = lambda body, status=status: (status, {'error': 'later'})
                self.engine._set_status({'state': 'idle'})
                self.engine.enqueue('doc1', 'Mémoire', SESSION, window(len(self.engine.state['queue'])))
                before = time.time()
                self.engine.drain()

                state = self.engine.state['status']
                self.assertEqual({key: state[key] for key in ('state', 'reached')},
                                 {'state': 'offline', 'reached': True})
                self.assertAlmostEqual(state['retryAt'], (before + 120) * 1000, delta=5000)
                self.assertIs(type(state['retryAt']), int)
                self.assertEqual(self.engine.retry_at(), state['retryAt'])
                # Kept in the state file, where a restart finds it.
                self.assertEqual(Engine(self.engine.path).retry_at(), state['retryAt'])

                # The minute loop and the wake of a window just queued: nothing leaves.
                FakeEngine.calls = []
                self.engine.drain()
                self.engine.enqueue('doc1', 'Mémoire', SESSION, window(len(self.engine.state['queue'])))
                self.engine.drain()
                self.assertEqual(FakeEngine.calls, [])
                self.assertEqual(self.engine.state['status'], state)
                # A window queued behind it was not written offline.
                self.assertNotIn('offline', self.engine.state['queue'][-1]['window'])
                # Once the instant has passed, the loop sends again.
                self.assertIsNone(self.engine.retry_at(time.time() + 121))

    def test_the_line_says_a_retry_is_scheduled_and_when(self):
        self.pair()
        FakeEngine.retry_after = '300'
        FakeEngine.metrics_reply = lambda body: (429, {'error': 'later'})
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        at = self.engine.retry_at()
        text = self.engine.sync_text()
        # The line dates the instant when it falls on another day than today, which is what a run
        # a few minutes before midnight gets: the hour is asserted, the date is allowed.
        before, after = i18n.t('sync.retryAt', time='\0').split('\0')
        hour = datetime.fromtimestamp(at / 1000).strftime('%H:%M')
        self.assertRegex(text, re.escape(before) + r'(\d\d/\d\d )?' + hour + re.escape(after))
        self.assertTrue(text.startswith(i18n.t('sync.waitingSince', count=1, since='')[:10]))

    def test_send_now_and_a_sign_out_do_not_wait_and_a_send_clears_the_wait(self):
        self.pair()
        FakeEngine.retry_after = '600'
        FakeEngine.metrics_reply = lambda body: (429, {'error': 'later'})
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        self.assertIsNotNone(self.engine.retry_at())
        FakeEngine.metrics_reply = None
        FakeEngine.calls = []

        self.assertEqual(self.engine.send_now(), {'state': 'synced'})
        self.assertEqual(len(self.pushes()), 1)
        self.assertIsNone(self.engine.retry_at())

        # A sign-out is a person asking too, and the last chance of what waits.
        FakeEngine.metrics_reply = lambda body: (429, {'error': 'later'})
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(1))
        self.engine.drain()
        FakeEngine.metrics_reply = None
        FakeEngine.calls = []
        self.engine.logout()
        self.assertEqual(len(self.pushes()), 1)

    def test_a_new_pairing_clears_the_wait(self):
        self.pair()
        FakeEngine.retry_after = '600'
        FakeEngine.metrics_reply = lambda body: (503, {'error': 'later'})
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        self.assertIsNotNone(self.engine.retry_at())
        self.pair()
        self.assertIsNone(self.engine.retry_at())

    def test_no_header_an_unreadable_one_or_another_status_holds_nothing(self):
        self.pair()
        for retry_after, status in ((None, 429), ('soon', 503), ('120', 500)):
            with self.subTest(retry_after=retry_after, status=status):
                FakeEngine.retry_after = retry_after
                FakeEngine.metrics_reply = lambda body, status=status: (status, {'error': 'later'})
                self.engine.enqueue('doc1', 'Mémoire', SESSION, window(len(self.engine.state['queue'])))
                self.engine.drain()
                self.assertEqual(self.engine.state['status'], {'state': 'offline', 'reached': True})
                FakeEngine.calls = []
                self.engine.drain()
                self.assertEqual(len(self.pushes()), 1)

    def test_a_stored_wait_longer_than_the_clamp_is_not_believed(self):
        """The file is the student's to edit, and a clock can be set back."""
        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        far = int((time.time() + 16 * 60) * 1000)
        self.engine.state['status'] = {'state': 'offline', 'reached': True, 'retryAt': far}
        self.assertIsNone(self.engine.retry_at())
        FakeEngine.calls = []
        self.engine.drain()
        self.assertEqual(len(self.pushes()), 1)

    def test_a_pairing_poll_waits_what_a_429_asked_for(self):
        FakeEngine.device_error = (429, {'error': 'too many requests'})
        FakeEngine.retry_after = '42'
        pairing = self.engine.start_pairing(self.url)
        pairing['interval'] = 5

        self.assertIsNone(self.engine.poll_pairing(pairing))
        # That long, once, instead of the interval — which is left as the engine set it.
        self.assertEqual(self.engine.pairing_wait(pairing), 42)
        self.assertEqual(self.engine.pairing_wait(pairing), 5)
        # Clamped like any other: a limiter cannot park the window for a day.
        FakeEngine.retry_after = '86400'
        self.engine.poll_pairing(pairing)
        self.assertEqual(self.engine.pairing_wait(pairing), 900)
        # Without a readable header, the fixed pace: five seconds longer, as before.
        FakeEngine.retry_after = 'soon'
        self.engine.poll_pairing(pairing)
        self.assertEqual(self.engine.pairing_wait(pairing), 5 + engine_module.SLOW_DOWN_S)

    # --- what the engine received ---
    def test_the_document_read_says_when_the_engine_last_received_a_measurement(self):
        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        FakeEngine.document_extra = {'recent_metrics': [
            {'start': '2026-12-09T08:00:00Z', 'end': '2026-12-09T08:00:02Z', 'type': 'keystrokes', 'value': 5},
            {'start': '2026-12-10T09:30:00Z', 'end': '2026-12-10T11:30:02.5+02:00', 'type': 'keystrokes', 'value': 5},
            {'end': 'yesterday'}, {'end': 12}, 'x', None, {}]}
        FakeEngine.calls = []

        file = self.engine.doc_info('doc1')

        latest = datetime(2026, 12, 10, 9, 30, 2, 500000, tzinfo=timezone.utc)
        self.assertEqual(engine_module.last_received(file), latest)
        shown = latest.astimezone().strftime(i18n.t('assignment.dateFormat') + ' %H:%M')
        self.assertEqual(engine_module.document_notes(file), (i18n.t('doc.lastReceived', date=shown), ''))
        # Only what the existing read returned.
        self.assertEqual([call[:2] for call in FakeEngine.calls],
                         [('GET', '/api/documents/' + self.engine.engine_id('doc1'))])

    def test_the_line_is_left_out_when_the_read_carries_no_date_to_show(self):
        for extra in ({}, {'recent_metrics': []}, {'recent_metrics': None}, {'recent_metrics': 'x'},
                      {'recent_metrics': {'end': '2026-12-10T09:30:02Z'}},
                      {'recent_metrics': [{'end': 'x'}, {'end': '2026-13-10T09:30:02Z'}, {'start': 1}]}):
            with self.subTest(extra=extra):
                self.assertEqual(engine_module.document_notes({'id': 'f2', **extra}), ('', ''))
        self.assertEqual(engine_module.document_notes(None), ('', ''))

    def test_an_archived_document_is_said_archived(self):
        self.assertEqual(engine_module.document_notes({'archived_at': '2026-12-01T10:00:00Z'}),
                         ('', i18n.t('doc.archived')))
        for value in (None, '', True, 'yes', '2026-12-01', 1765360800):
            with self.subTest(value=value):
                self.assertEqual(engine_module.document_notes({'archived_at': value})[1], '')

    def test_an_instant_is_read_in_the_shapes_the_engine_writes_and_no_other(self):
        read = engine_module.read_instant
        utc = datetime(2026, 12, 10, 9, 30, 2, tzinfo=timezone.utc)
        self.assertEqual(read('2026-12-10T09:30:02Z'), utc)
        self.assertEqual(read('2026-12-10T10:30:02+01:00'), utc)
        self.assertEqual(read('2026-12-10T09:30:02.123456789Z'), utc.replace(microsecond=123456))
        for other in ('2026-12-10', '2026-12-10T09:30:02', '10/12/2026', '', None, 0, '2026-12-10T25:00:00Z'):
            with self.subTest(value=other):
                self.assertIsNone(read(other))


class BodyTest(unittest.TestCase):
    """The one body measurements leave in: numbered windows of a session, in one exact shape."""

    setUp = EngineTest.setUp
    tearDown = EngineTest.tearDown
    pair = EngineTest.pair

    def window(self, seq, session=SESSION, document='doc1', **blocks):
        self.engine.enqueue(document, 'Mémoire', session, window(seq, **blocks))

    def pushes(self):
        return [call[2] for call in FakeEngine.calls if call[1].endswith('/metrics')]

    def test_a_live_window_leaves_alone_in_the_exact_shape(self):
        """The bytes, not the parsed body: the order of the keys at every level, no space, no
        indentation, an integer never written as a float, a run in the shape of its kind, and
        no block sent empty."""
        self.pair()
        self.engine.enqueue('doc1', 'Mémoire', SESSION, {
            'seq': 12, 'at': 1794478471120, 'mono': 1843120, 'ms': 34180, 'why': 'idle', 'active': 27800,
            'runs': [['gap', 5200], ['type', 20, 4100], ['nav', 3, 600], ['erase', 7, 900],
                     ['click', 2], ['paste', 240], ['self', 61], ['copy', 61], ['undo', 1]],
            'counts': {'corrections': 4, 'reformulations': 1, 'revisions': 0, 'jumps': 3, 'exits': 0,
                       'back_keys': 0, 'back_chars': 0},
            'flight': {'med': 120.0, 'mad': 12.5, 'bins': [0, 0, 0, 0, 0, 2, 2]},
            'dwell': {'bins': [0, 0, 0, 1, 3, 1], 'rollover': 2},
            'text': {'len': 1540, 'since': 11, 'at': 1180, 'cut': 40, 'add': 360, 'kept': 31},
            'sum': {'keys': 5400, 'chars': 240, 'pastes': 1}})
        before = int(time.time() * 1000)
        self.engine.drain()
        body = FakeEngine.raw[-1].decode('utf-8')
        sent = json.loads(body)['sent']
        self.assertIs(type(sent), int)
        self.assertTrue(before <= sent <= int(time.time() * 1000))
        self.assertEqual(body, (
            '{"session":"p3Vq0hJmR2aXw9LkT1yZ5g","sent":%d,"windows":[{"seq":12,"at":1794478471120,'
            '"mono":1843120,"ms":34180,"why":"idle","active":27800,'
            '"runs":[["gap",5200],["type",20,4100],["nav",3,600],["erase",7,900],["click",2],'
            '["paste",240],["self",61],["copy",61],["undo",1]],'
            '"counts":{"corrections":4,"reformulations":1,"revisions":0,"jumps":3,"exits":0,'
            '"back_keys":0,"back_chars":0},'
            '"flight":{"med":120,"mad":12.5,"bins":[0,0,0,0,0,2,2]},'
            '"dwell":{"bins":[0,0,0,1,3,1],"rollover":2},'
            '"text":{"len":1540,"since":11,"at":1180,"cut":40,"add":360,"kept":31},'
            '"sum":{"keys":5400,"chars":240,"pastes":1}}]}') % sent)

    def test_rewrites_leaves_when_the_window_has_it_and_only_then(self):
        """An optional count: sent when the sensor measured it, zero included, and never made
        up for a window sealed without it — one in which a removal went unread, or one queued
        by a build that did not measure it."""
        self.pair()
        counts = window()['counts']
        self.window(0, counts={'rewrites': 26, **counts})
        self.window(1, counts={**counts, 'rewrites': 0})
        self.window(2)
        self.engine.drain()
        counted, none, absent = (sent['counts'] for sent in windows_sent())
        self.assertEqual(list(counted), ['corrections', 'reformulations', 'revisions', 'jumps', 'exits',
                                         'back_keys', 'back_chars', 'rewrites'])
        self.assertEqual((counted['rewrites'], none['rewrites']), (26, 0))
        self.assertNotIn('rewrites', absent)

    def test_a_rewrites_that_is_not_a_count_is_not_a_window(self):
        """Like every other value of a window: text is not a number, and an entry that is not a
        window of this shape is never sent."""
        with self.assertRaises(ValueError):
            engine_module.wire_window(window(0, counts={**window()['counts'], 'rewrites': 'the big house'}))

    def test_a_block_the_window_does_not_have_is_left_out(self):
        self.pair()
        self.window(0)
        self.window(1, text={'len': 12})
        self.engine.drain()
        first, second = windows_sent()
        self.assertEqual(list(first), ['seq', 'at', 'mono', 'ms', 'why', 'active', 'runs', 'counts',
                                       'dwell', 'sum'])
        self.assertEqual(second['text'], {'len': 12})    # a size with no span beside it

    def test_a_queued_window_keeps_its_number_and_its_shape_across_a_restart(self):
        """What waits in the profile is the window as it was sealed: its session, its number,
        its instants and the totals. And since what comes back from the disk comes back in the
        file's order, not this code's, the file is rewritten with its keys sorted."""
        self.pair()
        FakeEngine.down = True
        self.window(2)
        self.engine.drain()
        self.window(3, flight={'med': 110.0, 'mad': 9.25, 'bins': [1] * 14},
                    text={'len': 5, 'since': 2, 'at': 4, 'cut': 1, 'add': 2})
        with open(self.engine.path, encoding='utf-8') as f:
            state = json.load(f)
        kept = state['queue'][1]
        self.assertEqual((kept['session'], kept['window']['seq']), (SESSION, 3))
        self.assertEqual((kept['window']['at'], kept['window']['mono'], kept['window']['ms']),
                         (1030000, 30000, 2000))
        self.assertEqual(kept['window']['sum'], {'keys': 20, 'chars': 0, 'pastes': 0})
        with open(self.engine.path, 'w', encoding='utf-8') as f:
            json.dump(state, f, sort_keys=True)

        restarted = Engine(self.engine.path)
        self.assertEqual(list(restarted.state['queue'][1]['window'])[:3], ['active', 'at', 'counts'],
                         "the queue read back should carry the file's order")
        FakeEngine.down = False
        restarted.drain()
        body = json.loads(FakeEngine.raw[-1])
        self.assertEqual(list(body), ['session', 'sent', 'windows'])
        (sent,) = body['windows']
        self.assertEqual(list(sent), ['seq', 'at', 'mono', 'ms', 'why', 'offline', 'active', 'runs',
                                      'counts', 'flight', 'dwell', 'text', 'sum'])
        self.assertEqual(list(sent['counts']), ['corrections', 'reformulations', 'revisions', 'jumps',
                                                'exits', 'back_keys', 'back_chars'])
        self.assertEqual(list(sent['flight']), ['med', 'mad', 'bins'])
        self.assertEqual(list(sent['dwell']), ['bins', 'rollover'])
        self.assertEqual(list(sent['text']), ['len', 'since', 'at', 'cut', 'add'])
        self.assertEqual(list(sent['sum']), ['keys', 'chars', 'pastes'])
        self.assertNotIn(b' ', FakeEngine.raw[-1])

    def test_a_queued_entry_in_any_other_shape_is_dropped(self):
        """There is one body. What a profile holds in another shape — left by another build of
        the agent, or edited by hand — could only be refused: it is dropped when the profile is
        read, and the windows around it leave as ever."""
        self.pair()
        self.window(0)
        self.window(1)
        with open(self.engine.path, encoding='utf-8') as f:
            state = json.load(f)
        good = state['queue'][1]
        strangers = [
            {'id': 'a', 'documentId': 'doc1', 'documentName': 'Mémoire',
             'period': {'start': '1970-01-01T00:16:40.000Z', 'end': '1970-01-01T00:16:42.000Z'},
             'values': {'keystrokes_total': 5}},
            {**good, 'window': {**good['window'], 'runs': []}},                 # no timeline
            {**good, 'window': {**good['window'], 'runs': [['type', 5]]}},      # not its kind's shape
            {**good, 'window': {**good['window'], 'runs': [['typo', 5, 800]]}},
            {**good, 'window': {key: value for key, value in good['window'].items() if key != 'why'}},
            {**good, 'window': {**good['window'], 'ms': 2000.5}},
            {**good, 'window': {**good['window'], 'text': {'len': 5, 'since': 0, 'at': 1}}},
            {**good, 'session': None},
            'not even an entry',
        ]
        state['queue'] = [state['queue'][0], *strangers, good]
        with open(self.engine.path, 'w', encoding='utf-8') as f:
            json.dump(state, f)

        restarted = Engine(self.engine.path)
        self.assertEqual(restarted.status()[1], 2)
        restarted.drain()
        self.assertEqual([sent['seq'] for sent in windows_sent()], [0, 1])

    def test_a_window_that_is_not_one_is_refused_before_it_is_queued(self):
        self.pair()
        with self.assertRaises((KeyError, TypeError, ValueError)):
            self.engine.enqueue('doc1', 'Mémoire', SESSION, {**window(), 'runs': []})
        self.assertEqual(self.engine.status()[1], 0)

    def test_a_queue_that_waited_offline_is_caught_up_in_batches(self):
        """At most BATCH_MAX_WINDOWS windows a request, in the order they were numbered, each
        one saying it waited — `offline` between the reason and the effective time. The window
        that met the outage was sealed before anyone knew: it is not flagged, and leaves alone."""
        self.pair()
        FakeEngine.down = True
        self.window(0)
        self.engine.drain()
        for seq in range(1, 70):
            self.window(seq)
        FakeEngine.down = False
        FakeEngine.calls = []
        self.engine.drain()
        pushes = self.pushes()
        self.assertEqual([[w['seq'] for w in body['windows']] for body in pushes],
                         [[0], list(range(1, 65)), list(range(65, 70))])
        self.assertEqual(engine_module.BATCH_MAX_WINDOWS, 64)
        self.assertNotIn('offline', pushes[0]['windows'][0])
        for sent in pushes[1]['windows'] + pushes[2]['windows']:
            self.assertEqual(list(sent)[:7], ['seq', 'at', 'mono', 'ms', 'why', 'offline', 'active'])
            self.assertIs(sent['offline'], True)
        self.assertEqual(self.engine.status()[1], 0)

    def test_windows_that_waited_for_another_reason_leave_one_by_one(self):
        """Several windows in one request say a queue caught up after an outage. Windows held
        back by anything else — here, an engine answering an error it then recovers from
        without this agent ever seeing it unreachable — were not written offline, and each
        leaves alone."""
        self.pair()
        for seq in range(3):
            self.window(seq)
        self.engine.drain()
        self.assertEqual([[w['seq'] for w in body['windows']] for body in self.pushes()], [[0], [1], [2]])

    def test_two_sessions_never_share_a_request(self):
        self.pair()
        FakeEngine.down = True
        self.window(0)
        self.engine.drain()
        self.window(1)
        self.window(2)
        self.window(0, session='Zk81mQ4tXcVb2nL0pRs7Aw')
        self.window(1, session='Zk81mQ4tXcVb2nL0pRs7Aw')
        self.window(0, session='aB3dE6gH9jK2mN5pQ8sT1v', document='doc2')
        FakeEngine.down = False
        FakeEngine.calls = []
        self.engine.drain()
        self.assertEqual([(body['session'], [w['seq'] for w in body['windows']]) for body in self.pushes()],
                         [(SESSION, [0]), (SESSION, [1, 2]),
                          ('Zk81mQ4tXcVb2nL0pRs7Aw', [0, 1]), ('aB3dE6gH9jK2mN5pQ8sT1v', [0])])

    def test_the_sending_time_is_written_again_at_each_attempt(self):
        self.pair()
        FakeEngine.metrics_reply = staticmethod(lambda body: (503, {'error': 'unavailable'}))
        self.window(0)
        self.engine.drain()
        time.sleep(0.01)
        FakeEngine.metrics_reply = None
        self.engine.drain()
        first, second = (body['sent'] for body in self.pushes())
        self.assertLess(first, second)

    def test_a_refused_window_is_dropped_and_never_sent_another_way(self):
        """A 400 is about the window, whatever its code: it is dropped, once, and the queue
        moves on. No refusal makes this agent send the window again in another body, or leave
        anything out of the next one."""
        for code in ('invalid_body', 'unknown_field', 'run_shape_invalid'):
            with self.subTest(code=code):
                self.setUp()
                self.pair()
                FakeEngine.metrics_error = {'code': code, 'error': 'refused'}
                self.window(0)
                self.engine.drain()
                self.assertEqual(len(self.pushes()), 1)
                self.assertEqual(self.engine.status()[1], 0)     # dropped, not retried for ever
                FakeEngine.metrics_error = None
                self.window(1)
                self.engine.drain()
                self.assertEqual(self.pushes()[-1]['windows'], [window(1)])
                self.tearDown()

    def test_one_refused_window_does_not_take_its_batch_with_it(self):
        """The refusal does not say which window it is about, so the batch is sent again one
        by one: the one the engine refuses is lost, the others arrive. A number the engine
        already holds with another instant (409) is refused for good in the same way, and so is a
        body past the engine's cap (413): a batch too large is split, a window too large let go —
        it used to hold the head of the queue for ever. Each window let go is counted under its
        status."""
        words = {400: 'window.rejected.invalid', 409: 'window.rejected.seq_conflict',
                 413: 'window.rejected.too_large'}
        for status in (400, 409, 413):
            with self.subTest(status=status):
                self.setUp()
                self.pair()
                FakeEngine.down = True
                self.window(0)
                self.engine.drain()
                for seq in range(1, 6):
                    self.window(seq)
                FakeEngine.down = False
                FakeEngine.calls = []
                FakeEngine.metrics_reply = staticmethod(
                    lambda body, status=status: (status, {'code': 'refused', 'error': 'no'})
                    if any(w['seq'] == 3 for w in body['windows']) else None)
                self.engine.drain()
                self.assertEqual([[w['seq'] for w in body['windows']] for body in self.pushes()],
                                 [[0], [1, 2, 3, 4, 5], [1], [2], [3], [4], [5]])
                self.assertEqual(self.engine.status(), ({**self.engine.status()[0], 'state': 'synced'}, 0))
                self.assertEqual(self.engine.state['telemetry']['counts'].get(words[status]), 1)
                self.tearDown()

    CLOSED = (409, {'code': 'document_closed', 'error': 'the document is closed'})

    def test_a_closed_document_drops_all_that_waits_for_it_and_takes_no_more(self):
        """Its author closed it: one refusal says it of every window, not one window at a time.
        The other documents' windows leave, nothing is asked again, and no window is counted as
        rejected — nothing went wrong."""
        self.pair()
        FakeEngine.down = True
        self.window(0)
        self.engine.drain()
        for seq in range(1, 4):
            self.window(seq)
        self.window(0, session='Zk81mQ4tXcVb2nL0pRs7Aw', document='doc2')
        FakeEngine.down = False
        FakeEngine.calls = []
        FakeEngine.metrics_reply = staticmethod(lambda body: self.CLOSED if body['session'] == SESSION else None)
        self.engine.drain()
        self.assertEqual([(body['session'], [w['seq'] for w in body['windows']]) for body in self.pushes()],
                         [(SESSION, [0]), ('Zk81mQ4tXcVb2nL0pRs7Aw', [0])])
        self.assertEqual((self.engine.status()[0]['state'], self.engine.status()[1]), ('synced', 0))
        self.assertTrue(self.engine.closed('doc1'))
        self.assertFalse(self.engine.closed('doc2'))
        self.assertFalse([word for word in self.engine.state['telemetry']['counts'] if word.startswith('window.')])
        # What is measured afterwards is not queued, and a restart remembers.
        self.window(4)
        self.assertEqual(self.engine.status()[1], 0)
        self.assertTrue(Engine(os.path.join(self.dir, 'certimens.json')).closed('doc1'))

    def test_a_409_page_the_engine_did_not_write_closes_nothing(self):
        self.pair()
        FakeEngine.raw_reply = staticmethod(
            lambda handler: handler.path.endswith('/metrics')
            and handler._page(409, 'text/html', b'document_closed'))
        self.window(0)
        self.engine.drain()
        self.assertFalse(self.engine.closed('doc1'))
        self.assertEqual(self.engine.status()[1], 1)

    def test_a_deposit_refused_or_a_document_read_closed_ends_it_too(self):
        for found in ('deposit', 'read'):
            with self.subTest(found=found):
                self.setUp()
                self.pair()
                engine_id, _ = self.engine.create_file('doc1', 'Mémoire', 'Mémoire')
                self.window(0)
                if found == 'deposit':
                    FakeEngine.put_error = self.CLOSED
                    with self.assertRaises(HttpError) as refused:
                        self.engine.upload_docx('doc1', b'docx')
                    self.assertEqual(refused.exception.message, i18n.t('error.documentClosed'))
                else:
                    FakeEngine.document_extra = {'closed_at': '2026-12-20T10:00:00Z'}
                    self.engine.doc_info('doc1')
                self.assertTrue(self.engine.closed('doc1'))
                self.assertEqual(self.engine.status()[1], 0)
                # Deleted on the engine since: the document that replaces it starts open.
                FakeEngine.documents.pop(engine_id)
                self.assertIsNone(self.engine.doc_info('doc1'))
                self.assertFalse(self.engine.closed('doc1'))
                self.tearDown()

    def test_a_document_deleted_on_the_engine_is_created_again_for_the_window(self):
        self.pair()
        seen = []

        def gone_once(body):
            seen.append(body)
            return (404, {'error': 'not found'}) if len(seen) == 1 else None

        FakeEngine.metrics_reply = staticmethod(gone_once)
        self.window(0)
        self.engine.drain()
        created = [c for c in FakeEngine.calls if c[:2] == ('POST', '/api/documents')]
        self.assertEqual(len(created), 2)
        self.assertEqual(len(self.pushes()), 2)
        self.assertEqual(self.engine.status()[1], 0)

    def test_only_a_401_the_engine_wrote_ends_the_session(self):
        self.pair()
        self.window(0)
        FakeEngine.raw_reply = staticmethod(lambda handler: handler._page(401, 'text/html', b'<html>'))
        try:
            self.engine.drain()
        finally:
            FakeEngine.raw_reply = None
        status, waiting = self.engine.status()
        self.assertEqual((status['state'], status.get('reached'), waiting), ('offline', True, 1))
        FakeEngine.metrics_reply = staticmethod(lambda body: (401, {'code': 'unauthenticated', 'error': 'no'}))
        self.engine.drain()
        status, waiting = self.engine.status()
        self.assertEqual((status['state'], waiting), ('auth_error', 1))

    def test_a_window_of_an_account_replaced_meanwhile_is_not_queued(self):
        self.pair()
        account = self.engine.account
        self.engine.enqueue('doc-1', 'Mémoire', SESSION, window(), account=account)
        self.assertEqual(self.engine.status()[1], 1)
        FakeEngine.account_email = 'c@d.fr'
        self.addCleanup(setattr, FakeEngine, 'account_email', None)
        self.pair()
        self.engine.enqueue('doc-1', 'Mémoire', SESSION, window(), account=account)
        self.assertEqual(self.engine.status()[1], 0)

    def test_what_may_start_measuring_over_moves_the_epoch(self):
        """A sensor starts a new session when this number has moved: after a suspension set or
        lifted, a pairing, a sign-out."""
        seen = [self.engine.epoch]
        self.pair()
        seen.append(self.engine.epoch)
        self.engine.set_paused(True)
        seen.append(self.engine.epoch)
        self.engine.set_paused(False)
        seen.append(self.engine.epoch)
        self.engine.logout()
        seen.append(self.engine.epoch)
        self.assertEqual(len(set(seen)), len(seen))


class RedirectTest(unittest.TestCase):
    """A redirect must not carry the token out of the engine.

    `fetch` strips `Authorization` by itself when a redirect changes origin: the three
    JavaScript agents never had to think about it. `urllib` does not — its handler copies every
    header but Content-Length and Content-Type — so a redirect to another host, or from https to
    http, carried the student's token away. That token does not expire: one that leaks is kept.
    """

    def _redirect(self, to):
        req = urllib.request.Request('https://moteur.test/api/auth/me')
        req.add_header('Authorization', 'Bearer secret')
        req.add_header('Content-Type', 'application/json')
        return engine_module.SafeRedirect().redirect_request(
            req, io.BytesIO(), 302, 'Found', {}, to)

    def test_to_another_host_the_token_stays_behind(self):
        new = self._redirect('https://ailleurs.test/x')
        self.assertIsNotNone(new, 'the redirect is followed, only the token stays behind')
        self.assertNotIn('Authorization', new.headers)

    def test_from_https_to_http_as_well(self):
        # Same host, but in the clear: the token would cross the network readable.
        new = self._redirect('http://moteur.test/x')
        self.assertNotIn('Authorization', new.headers)

    def test_but_an_internal_redirect_keeps_what_it_takes_to_authenticate(self):
        new = self._redirect('https://moteur.test/api/v2/me')
        self.assertEqual(new.headers.get('Authorization'), 'Bearer secret')

    def test_a_redirect_out_of_http_is_refused_and_nothing_is_opened(self):
        """urllib follows a redirect to ftp: as readily as one to https:, and the opener still
        carries the handler that would open it."""
        for to in ('ftp://ailleurs.test/x', 'file:///etc/passwd'):
            with self.subTest(to=to), self.assertRaises(urllib.error.HTTPError):
                self._redirect(to)

        # And through the opener itself, against something that listens where the redirect
        # points: nothing connects to it.
        connections = []
        target = socket.socket()
        target.bind(('127.0.0.1', 0))
        target.listen()

        def accept():
            while True:
                try:
                    connection, _ = target.accept()
                except OSError:
                    return  # closed: the test is over
                connections.append(connection)
                connection.close()

        class Redirecting(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                self.send_response(302)
                self.send_header('Location', f'ftp://127.0.0.1:{target.getsockname()[1]}/x')
                self.end_headers()

        server = HTTPServer(('127.0.0.1', 0), Redirecting)
        threading.Thread(target=accept, daemon=True).start()
        threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
        try:
            with self.assertRaises(urllib.error.HTTPError) as refused:
                engine_module.OPENER.open(f'http://127.0.0.1:{server.server_port}/api/auth/me', timeout=5)
            self.assertEqual(refused.exception.code, 302)
            self.assertEqual(connections, [])
        finally:
            server.shutdown()
            server.server_close()
            target.close()

    def test_the_rule_is_carried_by_the_opener_of_every_request(self):
        # Laying down the rule without wiring it in would be worse than not laying it down.
        self.assertTrue(any(isinstance(h, engine_module.SafeRedirect)
                            for h in engine_module.OPENER.handlers))



class EngineUrlTest(unittest.TestCase):
    """Where the token may travel: https anywhere, http only on a host inside the building.

    This is the rule that decides whether an API token **that never expires** crosses the
    network in the clear. It is written four times — the three JavaScript agents hold the same
    pattern, and `make check` compares the four character for character — so what this adds is
    whether the pattern is the right one. The cases are deliberately those of
    `browser/tests/helpers/engine-url.mjs`, which the three others read.
    """

    ALLOWED = (
        # https goes anywhere: that is the whole point of asking for it.
        'https://monespace.certimens.fr',
        'https://moodle.univ-exemple.fr:8443/certimens',
        # An establishment serving its engine on its own intranet, which is what plain http
        # exists for: a name only an internal resolver answers, and the private ranges.
        'http://moteur',
        'http://certimens-srv:9000',
        'http://ecole.local',
        'http://10.0.0.1',
        'http://172.16.3.9',
        'http://172.31.255.254',
        'http://192.168.1.5',
        'http://[fd00::1]',
        # A developer against their own machine.
        'http://localhost:8080',
        'http://sub.localhost',
        'http://127.0.0.1:3000',
        'http://127.1.2.3',
        'http://[::1]:80',
    )

    REFUSED = (
        # Plain http to a public host: the case the rule exists for.
        'http://moodle.univ-exemple.fr',
        'http://monespace.certimens.fr',
        'http://8.8.8.8',
        'http://[2001:db8::1]',
        # 172.16/12 stops at 172.31, and 172.15 is somebody else's.
        'http://172.15.0.1',
        'http://172.32.0.1',
        # A public address written to look like a hostname: 134744072 is 8.8.8.8. `urlparse`
        # hands it over as it stands, unlike `new URL`, and the all-digit guard catches it.
        'http://134744072/',
        # A host written with a percent: `urlparse` reads one label with no dot in it, and
        # `urllib.request` decodes it before it connects — to the public host it names.
        'http://evil%2Ecom',
        'http://8%2e8%2e8%2e8',
        'http://evil%2ecom:8080/certimens',
        'https://monespace%2ecertimens.fr',
        # Not addresses to follow at all. `urlopen` would read the file and speak ftp.
        'javascript:alert(1)',
        'file:///etc/passwd',
        'ftp://files.univ-exemple.fr',
        'data:text/html,<script>1</script>',
        # Not a URL, or not one with a host.
        'monespace.certimens.fr',
        'https://',
        '',
        '   ',
    )

    def test_allowed(self):
        for url in self.ALLOWED:
            with self.subTest(url=url):
                self.assertTrue(engine_module.engine_url_allowed(url))

    def test_refused(self):
        for url in self.REFUSED:
            with self.subTest(url=url):
                self.assertFalse(engine_module.engine_url_allowed(url))

    def test_the_client_refuses_to_call_one_of_the_others(self):
        # The window refuses it earlier and with a sentence on screen; this is the floor under
        # it, and the only check an address stored before the rule existed ever meets.
        agent = Engine(os.path.join(tempfile.mkdtemp(), 'certimens.json'))
        with self.assertRaises(HttpError) as refused:
            agent.start_pairing('http://engine.example.fr')
        self.assertEqual(refused.exception.code, 'engine_url_refused')

    def test_and_nothing_reaches_the_network_through_urlopen(self):
        # The scheme used to be the only thing checked here, and it was checked right before
        # `urlopen`: the noqa on that line still says so. The rule replaced it, in the same
        # place, so there is no second door.
        source = (pathlib.Path(__file__).parent.parent / 'src' / 'pythonpath'
                  / 'certimens_agent' / 'engine.py').read_text(encoding='utf-8')
        self.assertIn('if not engine_url_allowed(url):', source)
        self.assertNotIn('urllib.request.urlopen(', source)


class UpdateNoticeTest(unittest.TestCase):
    """"Certimens has been updated", and the version the profile remembers.

    The same rule as in the other agents (browser/tests/update.test.mjs,
    word/tests/agent.test.mjs, vscode/tests/panel.test.mjs), with the same trap: a profile that
    has never written the key has just installed the agent, and reading that as an update would
    tell every student already running the extension, the day this ships, that they moved to the
    version they have been running for a month.
    """

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.path = os.path.join(self.dir, 'certimens.json')

    def test_a_fresh_profile_says_nothing_and_remembers(self):
        engine = Engine(self.path)
        self.assertEqual(engine.updated_version('1.5.0'), '')
        self.assertEqual(Engine(self.path).state['seenVersion'], '1.5.0')

    def test_the_version_that_changed_is_announced_once(self):
        engine = Engine(self.path)
        engine.updated_version('1.4.0')
        self.assertEqual(engine.updated_version('1.5.0'), '1.5.0')
        # Shared by every document of the session: the first window says it, the others do not.
        self.assertEqual(engine.updated_version('1.5.0'), '')

    def test_no_version_says_nothing_and_writes_nothing(self):
        engine = Engine(self.path)
        engine.updated_version('1.4.0')
        self.assertEqual(engine.updated_version(''), '')
        self.assertEqual(engine.state['seenVersion'], '1.4.0')

    def test_a_checkout_has_no_version_to_announce(self):
        """src/description.xml still holds the {{VERSION}} the build replaces.

        Of the five agents this is the only one whose code cannot see its own version: it reads
        the package manifest sitting two folders above it. Run from a checkout, that manifest is
        a template — and a template is not a version.
        """
        self.assertEqual(engine_module.installed_version(), '')

    def test_the_built_package_announces_its_version(self):
        """What `installed_version` reads is the manifest of the installed extension."""
        root = os.path.join(self.dir, 'pythonpath', 'certimens_agent')
        os.makedirs(root)
        with open(os.path.join(self.dir, 'description.xml'), 'w', encoding='utf-8') as f:
            f.write('<description><version value="1.5.0"/></description>')
        module = os.path.join(root, 'engine.py')
        with open(module, 'w', encoding='utf-8') as f:
            f.write('')
        # The function reads `__file__`, which is what places it inside the package.
        original = engine_module.__file__
        engine_module.__file__ = module
        self.addCleanup(setattr, engine_module, '__file__', original)
        # Read once per LibreOffice session: forgotten here, and again once the test is over.
        engine_module._installed_version = None
        self.addCleanup(setattr, engine_module, '_installed_version', None)
        self.assertEqual(engine_module.installed_version(), '1.5.0')



class ReportTest(unittest.TestCase):
    """« Signaler un problème »: the link to the engine's help form and the block it carries.

    The contract is docs/moteur.md, « Signaler un problème »; the other agents hold the
    same rules in their own suites, and `make check` compares REPORT_FRAGMENT and REPORT_KEYS.
    """

    T0 = 1_795_617_127  # 2026-11-25T14:32:07Z

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.engine = Engine(os.path.join(self.dir, 'certimens.json'))
        i18n.set_language('fr')

    def signed_in(self):
        """A student paired and writing, with everything the block must never say in reach."""
        self.engine.state['config'] = {'engineUrl': 'https://moteur.univ.fr', 'token': 'tok-SECRET-42',
                                       'tokenId': 'tid-SECRET', 'email': 'etudiante@univ.fr',
                                       'displayName': 'Camille Martin', 'language': 'fr'}
        self.engine.state['engineIds']['doc-identity-1'] = 'engine-doc-77'
        self.engine.state['titles']['doc-identity-1'] = 'Mémoire confidentiel'
        for seq in range(3):
            self.engine.enqueue('doc-identity-1', 'Mémoire confidentiel', SESSION, window(seq),
                                'file:///home/camille/M%C3%A9moire.odt')

    def details(self, url):
        query = url.split('#report?', 1)[1]
        params = urllib.parse.parse_qs(query, keep_blank_values=True)
        self.assertEqual(list(params), ['kind', 'details'])
        self.assertEqual(params['kind'], ['problem'])
        return params['details'][0]

    def lines(self, url):
        return dict(line.split(': ', 1) for line in self.details(url).split('\n'))

    def test_the_keys_are_the_contract_s_in_its_order(self):
        self.assertEqual(engine_module.REPORT_FRAGMENT, '#report')
        self.assertEqual(engine_module.REPORT_KEYS, ('agent', 'host', 'os', 'language', 'engine', 'signed_in',
                                                     'paused', 'status', 'queued', 'counters', 'at'))

    def test_shape_and_order_of_the_link(self):
        self.signed_in()
        self.engine.state['status'] = {'state': 'offline', 'reached': True}
        self.engine.count('error.runtime', 2)
        self.engine.count('network.failure', 5)
        self.engine.set_paused(True)
        url = self.engine.report_url('7.4.7.2', now=self.T0)
        self.assertTrue(url.startswith('https://moteur.univ.fr/#report?kind=problem&details='), url)
        block = self.details(url)
        self.assertEqual([line.split(': ', 1)[0] for line in block.split('\n')], list(engine_module.REPORT_KEYS))
        lines = self.lines(url)
        self.assertEqual(lines['agent'], engine_module.agent_declaration())
        self.assertEqual(lines['host'], 'LibreOffice 7.4.7.2')
        self.assertEqual(lines['os'], ('%s %s' % (platform.system(), platform.machine())).strip())
        self.assertEqual(lines['language'], 'fr')
        self.assertEqual(lines['engine'], 'https://moteur.univ.fr')
        self.assertEqual(lines['signed_in'], 'yes')
        self.assertEqual(lines['paused'], 'yes')
        self.assertEqual(lines['status'], 'offline (reached)')
        self.assertEqual(lines['queued'], '3')
        # The vocabulary's order, not the order of counting.
        self.assertEqual(lines['counters'], 'error.runtime=2 network.failure=5')
        self.assertEqual(lines['at'], '2026-11-25T14:32:07Z')

    def test_status_words(self):
        for status, said in (({'state': 'offline', 'reached': False}, 'offline (unreachable)'),
                             ({'state': 'offline'}, 'offline (unreachable)'),
                             ({'state': 'synced'}, 'synced'), ({'state': 'auth_error'}, 'auth_error'),
                             ({'state': 'whatever the file says\nqueued: 0'}, 'unknown'), ({}, 'unknown')):
            with self.subTest(status=status):
                self.engine.state['status'] = status
                self.assertEqual(self.lines(self.engine.report_url('7.4'))['status'], said)

    def test_what_is_not_known_is_said_unknown_and_no_line_is_left_out(self):
        url = self.engine.report_url('', now=self.T0)
        lines = self.lines(url)
        self.assertEqual(list(lines), list(engine_module.REPORT_KEYS))
        self.assertEqual(lines['host'], 'unknown')
        self.assertEqual(lines['signed_in'], 'no')
        self.assertEqual(lines['paused'], 'no')
        self.assertEqual(lines['queued'], '0')
        self.assertEqual(lines['counters'], 'none')
        self.assertEqual(lines['status'], 'idle')
        # No agent version in a checkout (see installed_version): the kind alone, as the header.
        self.assertEqual(lines['agent'], 'libreoffice')
        self.assertEqual(engine_module.report_block({}).split('\n'),
                         ['%s: unknown' % key for key in engine_module.REPORT_KEYS])

    def test_never_the_token_the_email_nor_a_document(self):
        self.signed_in()
        self.engine.state['config']['engineUrl'] = 'https://user:motdepasse@moteur.univ.fr/chemin?q=1'
        url = self.engine.report_url('7.4.7.2')
        block = self.details(url)
        for secret in ('tok-SECRET-42', 'tid-SECRET', 'etudiante', 'univ.fr/chemin', 'Camille', 'Martin',
                       'Mémoire', 'confidentiel', 'doc-identity-1', 'engine-doc-77', 'camille', 'odt', 'motdepasse',
                       'user', 'chemin', SESSION):
            self.assertNotIn(secret, block)
            self.assertNotIn(secret, url)
        self.assertEqual(self.lines(url)['engine'], 'https://moteur.univ.fr')

    def test_a_refused_engine_falls_back_to_the_default_one(self):
        # The link is opened on the default engine; the `engine` line says what was configured —
        # what the support needs to read — as long as it is an http(s) address at all, like the
        # other agents. Anything else is no address to report: `unknown`.
        for refused, line in (('http://moteur.univ.fr', 'http://moteur.univ.fr'),
                              ('ftp://moteur.univ.fr', 'unknown'), ('javascript:alert(1)', 'unknown'),
                              ('pas une adresse', 'unknown')):
            with self.subTest(refused=refused):
                self.engine.state['config']['engineUrl'] = refused
                url = self.engine.report_url('7.4')
                self.assertTrue(url.startswith(engine_module.DEFAULT_ENGINE_URL + '/#report?'), url)
                self.assertEqual(self.lines(url)['engine'], line)
        # A local engine in http is one the agent calls: it is the one reported to.
        self.engine.state['config']['engineUrl'] = 'http://localhost:8000/'
        self.assertTrue(self.engine.report_url('7.4').startswith('http://localhost:8000/#report?'))

    def test_the_address_the_login_window_is_about_to_use(self):
        url = self.engine.report_url('7.4', engine_url='https://moteur.univ.fr/')
        self.assertTrue(url.startswith('https://moteur.univ.fr/#report?'), url)
        url = self.engine.report_url('7.4', engine_url='http://moteur.univ.fr')
        self.assertTrue(url.startswith(engine_module.DEFAULT_ENGINE_URL + '/#report?'), url)

    def test_quoted_whole_as_one_component(self):
        url = self.engine.report_url('7.4 & co=1#x?y/z', now=self.T0)
        query = url.split('#report?', 1)[1]
        # One fragment, two parameters: nothing in the block opens a third or ends the fragment.
        self.assertEqual(url.count('#'), 1)
        self.assertEqual(query.count('&'), 1)
        self.assertNotIn(' ', url)
        self.assertNotIn('\n', url)
        details = query.split('&details=', 1)[1]
        self.assertEqual(urllib.parse.unquote(details), engine_module.report_block(
            self.engine.report_values('7.4 & co=1#x?y/z', now=self.T0)))
        self.assertIn('%0A', details)
        self.assertNotIn('/', details)
        self.assertEqual(self.lines(url)['host'], 'LibreOffice 7.4 & co=1#x?y/z')

    def test_a_value_never_spans_two_lines(self):
        url = self.engine.report_url('7.4\nqueued: 999\r\nat: 1970 x')
        self.assertEqual(len(self.details(url).split('\n')), len(engine_module.REPORT_KEYS))
        self.assertEqual(self.lines(url)['host'], 'LibreOffice 7.4 queued: 999 at: 1970 x')

    def test_capped_at_1500_characters_on_a_line_boundary(self):
        block = engine_module.report_block({'agent': 'libreoffice/1.0.0', 'host': 'LibreOffice ' + 'x' * 700,
                                            'os': 'y' * 800, 'language': 'fr'})
        self.assertLessEqual(len(block), engine_module.REPORT_MAX)
        self.assertEqual([line.split(': ', 1)[0] for line in block.split('\n')], ['agent', 'host'])
        self.assertTrue(block.endswith('x'))
        # Exactly at the cap, the line fits.
        exact = engine_module.report_block({'agent': 'a' * (engine_module.REPORT_MAX - len('agent: '))})
        self.assertEqual(len(exact), engine_module.REPORT_MAX)
        self.assertEqual(exact.split('\n')[0], 'agent: ' + 'a' * (engine_module.REPORT_MAX - len('agent: ')))
        self.assertEqual(len(exact.split('\n')), 1)

    def test_the_language_of_the_interface(self):
        i18n.set_language('en')
        self.addCleanup(i18n.set_language, 'fr')
        self.assertEqual(self.lines(self.engine.report_url('7.4'))['language'], 'en')

    def test_reading_the_state_writes_nothing_and_calls_nothing(self):
        self.signed_in()
        path = self.engine.path
        before = os.stat(path).st_mtime_ns
        opened = []
        original = engine_module.OPENER.open
        engine_module.OPENER.open = lambda *args, **kwargs: opened.append(args)
        self.addCleanup(setattr, engine_module.OPENER, 'open', original)
        self.engine.report_url('7.4')
        self.assertEqual(opened, [])
        self.assertEqual(os.stat(path).st_mtime_ns, before)


def free_port():
    """A port nothing listens on: a call there gets no answer at all."""
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class TelemetryTest(unittest.TestCase):
    """What the agent says about itself: counters of a closed vocabulary, and when they leave.

    The contract is docs/moteur.md, « Ce que l'agent dit de lui-même »; the other agents
    hold the same rules in their own suites.
    """

    setUp = EngineTest.setUp
    tearDown = EngineTest.tearDown
    pair = EngineTest.pair

    T0 = 2_000_000_000.0

    def counts(self, engine=None):
        return dict((engine or self.engine).state['telemetry']['counts'])

    def reports(self):
        return list(FakeEngine.telemetry)

    def sent_values(self, n=0):
        """The counters of the n-th report, as the receiver read them."""
        return json.loads(self.reports()[n][0])['measurements'][0]['values']

    def paired(self):
        """Paired, with the pairing's own counts (none, against this fake) out of the way."""
        self.pair()
        self.engine.state['telemetry']['counts'] = {}

    def test_an_answer_that_is_not_http_is_no_fault_of_this_agent(self):
        """`_request` reads it as no answer; left to escape here, it was counted as a fault of
        this extension's own code at every send."""
        self.engine.count('error.engine')
        with mock.patch.object(engine_module.OPENER, 'open', side_effect=http.client.BadStatusLine('garbage')):
            self.assertEqual(self.engine.flush_telemetry(), 0)
        self.assertEqual(self.counts(), {'error.engine': 1})

    # --- what is counted ---
    def test_the_vocabulary_is_the_contract_s_in_its_order(self):
        self.assertEqual(engine_module.TELEMETRY_EVENTS, (
            'installed', 'updated', 'started',
            'error.runtime', 'error.engine', 'error.rejected', 'error.auth', 'error.rate_limited',
            'error.not_json',
            'network.failure', 'network.timeout', 'network.dns', 'network.tls', 'network.refused',
            'queue.dropped', 'queue.backlog_10', 'queue.backlog_100', 'queue.stale_1h', 'queue.stale_1d',
            'window.rejected.future', 'window.rejected.overlap', 'window.rejected.too_long',
            'window.rejected.outdated', 'window.rejected.seq_conflict', 'window.rejected.too_large',
            'window.rejected.invalid',
            'clock.ahead_1m', 'clock.ahead_5m', 'clock.behind_5m',
            'sensor.unavailable'))
        self.assertEqual(engine_module.TELEMETRY_FLUSH_S, 900)
        self.assertEqual(engine_module.TELEMETRY_MAX_COUNT, 10000)
        with self.assertRaises(ValueError):
            self.engine.count('error.something formed at run time')

    def test_a_count_stops_at_the_cap(self):
        self.engine.count('error.runtime', 9999)
        self.engine.count('error.runtime')
        self.engine.count('error.runtime')
        self.engine.count('started', 50000)
        self.assertEqual(self.counts(), {'error.runtime': 10000, 'started': 10000})

    def test_counts_survive_a_restart_beside_the_queue(self):
        self.engine.count('error.engine', 2)
        self.engine.record_start('1.5.0')
        again = Engine(self.engine.path)
        self.assertEqual(self.counts(again), {'error.engine': 2, 'installed': 1, 'started': 1})
        # The state file holds the token: telemetry does not loosen how it is created.
        self.assertEqual(os.stat(self.engine.path).st_mode & 0o077, 0)

    def test_a_state_file_edited_by_hand_sends_only_known_words_in_range(self):
        with open(self.engine.path, 'w', encoding='utf-8') as f:
            json.dump({'telemetry': {'counts': {'started': 3, 'password': 'x', 'updated': -2,
                                                'error.auth': True, 'error.engine': 10 ** 9},
                                     'sentAt': 'yesterday'}}, f)
        loaded = Engine(self.engine.path).state['telemetry']
        self.assertEqual(loaded['counts'], {'started': 3, 'error.engine': 10000})
        self.assertEqual(loaded['sentAt'], 0)

    def test_installed_updated_and_started(self):
        cases = [
            # (version the profile holds, its notice's version, the build that starts, counted)
            ('', '', '1.5.0', {'installed': 1, 'started': 1}),
            ('1.5.0', '', '1.5.0', {'started': 1}),
            ('1.4.0', '', '1.5.0', {'updated': 1, 'started': 1}),
            # A profile from before these counters: its update notice knew the previous build.
            ('', '1.4.0', '1.5.0', {'updated': 1, 'started': 1}),
            # A checkout knows no version: it starts, and says nothing else.
            ('', '', '', {'started': 1}),
        ]
        for held, seen, build, expected in cases:
            with self.subTest(held=held, seen=seen, build=build):
                engine = Engine(os.path.join(tempfile.mkdtemp(dir=self.dir), 'certimens.json'))
                engine.state['telemetry']['version'] = held
                if seen:
                    engine.state['seenVersion'] = seen
                engine.record_start(build)
                self.assertEqual(self.counts(engine), expected)
                if build:
                    self.assertEqual(engine.state['telemetry']['version'], build)
                # The update notice still has its own say: it reads another key.
                self.assertEqual(engine.state.get('seenVersion', ''), seen)

    def test_failures_of_the_agent_s_work_are_counted_by_class(self):
        self.paired()
        cases = [
            (lambda: setattr(FakeEngine, 'failing', True), 'error.engine'),
            (lambda: setattr(FakeEngine, 'down', True), 'network.failure'),
            (lambda: setattr(FakeEngine, 'put_error', (401, {'error': 'revoked'})), 'error.auth'),
            (lambda: setattr(FakeEngine, 'put_error', (403, {'error': 'no'})), 'error.rejected'),
            (lambda: setattr(FakeEngine, 'put_error', (429, {'error': 'slow down'})), 'error.rate_limited'),
        ]
        for arrange, event in cases:
            with self.subTest(event=event):
                FakeEngine.down, FakeEngine.failing, FakeEngine.put_error = False, False, None
                self.engine.state['telemetry']['counts'] = {}
                arrange()
                with self.assertRaises(HttpError):
                    self.engine.api('PUT', '/api/documents/f1', {'name': 'x'})
                # A dropped connection also says how it failed: cut.
                detail = {'network.refused': 1} if event == 'network.failure' else {}
                self.assertEqual(self.counts(), {event: 1, **detail})

    def test_a_window_the_engine_refuses_is_counted(self):
        self.paired()
        FakeEngine.metrics_error = {'error': 'refused'}
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        # The answer, and the window it let go.
        self.assertEqual(self.counts(), {'error.rejected': 1, 'window.rejected.invalid': 1})

    def test_no_answer_is_a_network_failure(self):
        self.paired()
        self.engine.state['config']['engineUrl'] = f'http://127.0.0.1:{free_port()}'
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        # Nobody listens on the port: the connection is refused, and Python says so.
        self.assertEqual(self.counts(), {'network.failure': 1, 'network.refused': 1})
        self.assertEqual(self.engine.status()[0]['state'], 'offline')

    def test_an_answer_that_is_not_http_is_a_network_failure_and_not_json_is_said(self):
        """Left to escape as a ValueError or an HTTPException, it was counted as a fault of this
        agent at every drain, and the status stayed on "synced" over a queue that was not
        leaving. A page where JSON was announced is somebody else's answer: error.not_json, and
        no answer from the engine (status 0), like a wall in front of it."""
        self.paired()

        def not_json(handler):
            return handler._page(200, 'application/json', b'<html>Bad gateway</html>')

        def not_http(handler):
            # No status line: http.client raises BadStatusLine, which is not an OSError.
            handler.wfile.write(b'SSH-2.0-OpenSSH_9.6\r\n\r\n')
            return True

        for name, reply, status, word in (('not JSON', not_json, 0, 'error.not_json'),
                                          ('not HTTP', not_http, 0, 'network.failure')):
            with self.subTest(answer=name):
                self.engine.state['telemetry']['counts'] = {}
                FakeEngine.raw_reply = staticmethod(reply)
                with self.assertRaises(HttpError) as failed:
                    self.engine.api('PUT', '/api/documents/f1', {'name': 'x'})
                self.assertEqual(failed.exception.status, status)
                self.assertEqual(self.counts(), {word: 1})

    def test_the_ordinary_answers_are_not_failures(self):
        # A pairing nobody has confirmed yet, or asked about too often: keep waiting.
        FakeEngine.device_pending = True
        pairing = self.engine.start_pairing(self.url)
        self.engine.poll_pairing(pairing)
        FakeEngine.device_pending = False
        FakeEngine.device_error = (429, {'error': 'too many'})
        self.engine.poll_pairing(pairing)
        FakeEngine.device_error = None
        self.assertEqual(self.counts(), {})
        # A file that names somebody else's document, or one since deleted.
        self.paired()
        FakeEngine.document_error = (403, {'error': 'forbidden'})
        self.assertIsNone(self.engine.resume_engine_document('doc1', 'f9', 'Mémoire'))
        FakeEngine.document_error = None
        self.assertIsNone(self.engine.resume_engine_document('doc1', 'f9', 'Mémoire'))
        self.assertEqual(self.counts(), {})

    def test_a_full_queue_counts_what_it_lets_go(self):
        original = engine_module.MAX_QUEUE
        engine_module.MAX_QUEUE = 3
        self.addCleanup(setattr, engine_module, 'MAX_QUEUE', original)
        self.paired()
        FakeEngine.down = True
        for seq in range(5):
            self.engine.enqueue('doc1', 'Mémoire', SESSION, window(seq))
        self.assertEqual(self.counts(), {'queue.dropped': 2})

    def test_a_runtime_error_is_counted_without_its_text_and_never_raises(self):
        self.engine.runtime_error('touche', RuntimeError('the student wrote "secret"'))
        self.assertEqual(self.counts(), {'error.runtime': 1})
        self.assertNotIn('secret', json.dumps(self.engine.state['telemetry']))

    # --- where the code broke ---
    @staticmethod
    def raised(fn, *args):
        try:
            fn(*args)
        except Exception as err:
            return err
        raise AssertionError('nothing raised')

    def test_a_fault_is_our_frames_innermost_first_never_a_directory_or_the_message(self):
        err = self.raised(engine_module.whole, 'the student wrote "secret"')
        fault = engine_module.fault_of(err)
        self.assertEqual(fault['type'], 'TypeError')
        # This test's own frame is not the extension's: only engine.py is kept, as a bare name.
        self.assertEqual(len(fault['frames']), 1)
        self.assertRegex(fault['frames'][0], r'^whole@engine\.py:[1-9][0-9]*$')
        self.assertNotIn('secret', json.dumps(fault))
        self.assertNotIn(os.sep, json.dumps(fault))

    def test_frames_of_the_standard_library_are_not_ours(self):
        err = self.raised(json.loads, '{"essai": "le texte de l\'étudiant"')
        fault = engine_module.fault_of(err)
        self.assertEqual(fault, {'type': 'JSONDecodeError', 'frames': []})

    def test_a_type_that_is_no_name_is_other_and_frames_stop_at_twelve(self):
        odd = type('Not a name!', (Exception,), {})
        self.assertEqual(engine_module.fault_of(odd())['type'], 'Other')

        def deep(n):
            if n == 0:
                raise ValueError('x')
            deep(n - 1)
        err = self.raised(deep, 20)
        here = os.path.dirname(os.path.realpath(__file__))
        fault = engine_module.fault_of(err, (os.path.normcase(here),))
        self.assertEqual(len(fault['frames']), engine_module.TELEMETRY_MAX_FRAMES)
        self.assertTrue(all(f.startswith('deep@test_engine.py:') for f in fault['frames']))

    def test_a_runtime_error_is_kept_as_a_fault_once_with_its_count_ten_at_most(self):
        err = self.raised(engine_module.whole, 'x')
        self.engine.runtime_error('touche', err)
        self.engine.runtime_error('touche', err)
        faults = self.engine.state['telemetry']['faults']
        self.assertEqual(len(faults), 1)
        self.assertEqual(faults[0]['count'], 2)
        self.assertEqual(self.counts(), {'error.runtime': 2})
        for n in range(12):
            self.engine.runtime_error('touche', type('Fault%d' % n, (Exception,), {})())
        self.assertEqual(len(self.engine.state['telemetry']['faults']), engine_module.TELEMETRY_MAX_FAULTS)
        self.assertEqual(self.counts(), {'error.runtime': 14})

    def test_a_state_file_edited_by_hand_keeps_only_faults_of_the_right_shape(self):
        good = {'type': 'KeyError', 'frames': ['flush@engine.py:12', '<module>@certimens.py:3'], 'count': 2}
        with open(self.engine.path, 'w', encoding='utf-8') as f:
            json.dump({'telemetry': {'faults': [
                good,
                {'type': 'KeyError', 'frames': ['/home/alice/engine.py:12'], 'count': 1},
                {'type': 'KeyError', 'frames': ['the student wrote'], 'count': 1},
                {'type': 'Not a name', 'frames': [], 'count': 1},
                {'type': 'KeyError', 'frames': [], 'count': 0},
                'nonsense',
            ]}}, f)
        self.assertEqual(Engine(self.engine.path).state['telemetry']['faults'], [good])

    def test_faults_leave_with_the_counts_and_are_forgotten_with_them(self):
        self.paired()
        err = self.raised(engine_module.whole, 'x')
        self.engine.runtime_error('touche', err)
        fault = engine_module.fault_of(err)

        self.assertEqual(self.engine.flush_telemetry(self.T0), 202)

        (raw, _), = self.reports()
        body = json.loads(raw)
        self.assertEqual(body['measurements'][0]['values'], {'error.runtime': 1})
        # The stored `function@file.py:line` becomes a Faro frame; the value is always empty and
        # the count travels as text.
        function, place = fault['frames'][0].split('@')
        filename, line = place.split(':')
        self.assertEqual(body['exceptions'], [{
            'type': 'TypeError', 'value': '',
            'stacktrace': {'frames': [{'function': function, 'filename': filename, 'lineno': int(line)}]},
            'context': {'count': '1'}}])
        self.assertEqual(self.engine.state['telemetry']['faults'], [])

    def test_a_stored_frame_becomes_a_faro_frame(self):
        self.assertEqual(engine_module.faro_frame('flush@engine.py:1866'),
                         {'function': 'flush', 'filename': 'engine.py', 'lineno': 1866})
        # No function name, no `function` key.
        self.assertEqual(engine_module.faro_frame('certimens.py:12'),
                         {'filename': 'certimens.py', 'lineno': 12})
        self.assertEqual(engine_module.faro_frame('<module>@agent.py:7'),
                         {'function': '<module>', 'filename': 'agent.py', 'lineno': 7})
        body = engine_module.telemetry_body({'error.runtime': 2}, [
            {'type': 'KeyError', 'frames': ['a@engine.py:1', 'sensor.py:2'], 'count': 2}])
        self.assertEqual(body['exceptions'][0]['stacktrace']['frames'],
                         [{'function': 'a', 'filename': 'engine.py', 'lineno': 1},
                          {'filename': 'sensor.py', 'lineno': 2}])
        self.assertEqual(body['exceptions'][0]['context'], {'count': '2'})

    def test_the_host_context_is_a_software_name_reduced_and_left_out_when_unknown(self):
        self.assertEqual(engine_module.host_context('LibreOffice', '7.4.7.2', 'linux'),
                         {'host': 'LibreOffice', 'host_version': '7.4.7.2', 'os': 'linux'})
        self.assertEqual(engine_module.host_context('Collabora Office', '24.04', 'win32'),
                         {'host': 'Collabora Office', 'host_version': '24.04', 'os': 'windows'})
        self.assertEqual(engine_module.host_context('', '', 'darwin'), {'os': 'macos'})
        # A family the contract does not name, and values that cannot be read: left out.
        self.assertEqual(engine_module.host_context('', None, 'freebsd14'), {})
        self.assertEqual(engine_module.host_context('Office/1;<b>"x"</b>\n', 'v' * 100, 'linux2'),
                         {'host': 'Office1bxb', 'host_version': 'v' * 64, 'os': 'linux'})
        self.assertEqual(engine_module.os_family('cygwin'), '')

    def test_the_host_context_leaves_with_the_counters(self):
        self.paired()
        self.engine.host = engine_module.host_context('LibreOffice', '7.4.7.2', 'linux')
        self.engine.count('started')
        self.assertEqual(self.engine.flush_telemetry(self.T0), 202)
        (raw, _), = self.reports()
        self.assertEqual(json.loads(raw)['measurements'][0]['context'],
                         {'host': 'LibreOffice', 'host_version': '7.4.7.2', 'os': 'linux'})

    def test_faults_are_kept_for_next_time_when_nothing_answers(self):
        self.paired()
        self.engine.runtime_error('touche', self.raised(engine_module.whole, 'x'))
        FakeEngine.failing = True
        self.assertEqual(self.engine.flush_telemetry(self.T0), 503)
        self.assertEqual(len(self.engine.state['telemetry']['faults']), 1)

    # --- when it leaves ---
    def test_the_report_is_a_compact_faro_body_with_the_token_but_no_agent_header(self):
        self.paired()
        self.engine.host = {'os': 'linux'}
        self.engine.count('error.runtime')
        self.engine.count('started', 3)

        with mock.patch.object(engine_module, 'installed_version', return_value='1.5.0'):
            self.assertEqual(self.engine.flush_telemetry(self.T0), 202)

        (raw, headers), = self.reports()
        # The order of the vocabulary, no space, and nothing but counts; no `exceptions` without
        # a fault; nothing in `meta` but who speaks.
        self.assertEqual(raw, (
            b'{"meta":{"sdk":{"name":"certimens-agent","version":"1"},'
            b'"app":{"name":"libreoffice","namespace":"certimens-agents","version":"1.5.0"}},'
            b'"measurements":[{"type":"agent.counters","values":{"started":3,"error.runtime":1},'
            b'"context":{"os":"linux"}}]}'))
        # The agent's token goes in the header, which the engine checks then strips; it is never
        # in the body, and the agent's declaration does not travel — who speaks is in `meta.app`.
        self.assertEqual(headers['Authorization'], 'Bearer ' + self.engine.config()['token'])
        self.assertNotIn('X-Certimens-Agent', headers)
        self.assertNotIn(self.engine.config()['token'], raw.decode())
        self.assertEqual(headers['Content-Type'], 'application/json')
        self.assertEqual(self.counts(), {})

    def test_it_goes_through_the_one_opener(self):
        source = (pathlib.Path(__file__).parent.parent / 'src' / 'pythonpath'
                  / 'certimens_agent' / 'engine.py').read_text(encoding='utf-8')
        sender = source[source.index('def _send_telemetry'):source.index('def _run')]
        self.assertIn('OPENER.open(', sender)
        self.assertIn('engine_url_allowed(url)', sender)

    def test_unpaired_it_goes_to_the_anonymous_door_with_no_token(self):
        """An install that never pairs, or fails before it does, is heard of all the same — with
        nothing that names it: no Authorization, no agent header, the same body."""
        self.engine.state['config']['engineUrl'] = self.url
        self.engine.record_start('1.5.0')
        self.assertEqual(self.engine.flush_telemetry(self.T0), 202)
        (raw, headers), = self.reports()
        self.assertEqual(FakeEngine.calls[-1][1], '/faro/agents/anonymous')
        self.assertNotIn('Authorization', headers)
        self.assertNotIn('X-Certimens-Agent', headers)
        self.assertNotIn('Cookie', headers)
        self.assertEqual(list(json.loads(raw)['meta']), ['sdk', 'app'])
        self.assertEqual(self.sent_values(), {'installed': 1, 'started': 1})
        self.assertEqual(self.counts(), {})

    def test_paired_it_goes_to_the_token_door(self):
        self.paired()
        self.engine.count('started')
        self.assertEqual(self.engine.flush_telemetry(self.T0), 202)
        self.assertEqual(FakeEngine.calls[-1][1], '/faro/agents')
        self.assertEqual(FakeEngine.calls[-1][3], 'Bearer ' + self.engine.config()['token'])

    def test_unpaired_an_address_refused_gets_nothing_and_the_counts_wait(self):
        self.engine.state['config']['engineUrl'] = 'http://engine.example.fr'
        self.engine.count('installed')
        self.assertEqual(self.engine.flush_telemetry(self.T0), 0)
        self.assertEqual(self.reports(), [])
        self.assertEqual(self.counts(), {'installed': 1})

    def test_unpaired_a_pairing_answer_s_clock_leaves_anonymously(self):
        self.engine.state['config']['engineUrl'] = self.url
        self.engine.start_pairing(self.url)
        self.engine.state['telemetry']['counts'] = {}
        # The fake engine is on this machine's clock: an offset as a far one would read.
        self.engine.clock_offset = 600
        self.assertEqual(self.engine.flush_telemetry(self.T0), 202)
        self.assertEqual(FakeEngine.calls[-1][1], '/faro/agents/anonymous')
        self.assertEqual(self.sent_values(), {'clock.ahead_5m': 1})

    def test_nothing_to_say_sends_nothing(self):
        self.paired()
        self.assertIsNone(self.engine.flush_telemetry(self.T0))
        self.assertEqual(self.reports(), [])

    def test_at_most_once_every_fifteen_minutes(self):
        self.paired()
        self.engine.count('started')
        self.assertEqual(self.engine.flush_telemetry(self.T0), 202)
        self.engine.count('started')
        self.assertIsNone(self.engine.flush_telemetry(self.T0 + 60))
        self.assertIsNone(self.engine.flush_telemetry(self.T0 + 899))
        self.assertEqual(self.engine.flush_telemetry(self.T0 + 900), 202)
        self.assertEqual(len(self.reports()), 2)
        # A clock set back does not hold the report for ever.
        self.engine.count('started')
        self.assertEqual(self.engine.flush_telemetry(self.T0 - 3600), 202)

    def test_the_throttle_survives_a_restart(self):
        self.paired()
        self.engine.count('started')
        self.engine.flush_telemetry(self.T0)
        again = Engine(self.engine.path)
        again.count('started')
        self.assertIsNone(again.flush_telemetry(self.T0 + 60))

    def test_what_is_counted_during_the_send_stays_for_the_next(self):
        self.paired()
        self.engine.count('started', 2)
        FakeEngine.telemetry_during = lambda: (self.engine.count('started'),
                                               self.engine.count('error.runtime'))
        self.assertEqual(self.engine.flush_telemetry(self.T0), 202)
        self.assertEqual(self.counts(), {'started': 1, 'error.runtime': 1})

    def test_kept_when_nothing_answers_or_the_engine_fails(self):
        self.paired()
        self.engine.count('started', 2)
        engine_url = self.engine.state['config']['engineUrl']
        self.engine.state['config']['engineUrl'] = f'http://127.0.0.1:{free_port()}'
        self.assertEqual(self.engine.flush_telemetry(self.T0), 0)
        self.engine.state['config']['engineUrl'] = engine_url
        FakeEngine.failing = True
        self.assertEqual(self.engine.flush_telemetry(self.T0 + 900), 503)
        # Kept — and the report's own failures are not counted: an engine out of reach would
        # otherwise grow the counter that says it is out of reach.
        self.assertEqual(self.counts(), {'started': 2})

    def test_let_go_when_it_arrived_or_the_body_is_refused(self):
        self.paired()
        for at, status in enumerate((200, 202, 204, 400, 413)):
            with self.subTest(status=status):
                self.engine.count('started')
                FakeEngine.telemetry_status = status
                self.assertEqual(self.engine.flush_telemetry(self.T0 + at * 900), status)
                self.assertEqual(self.counts(), {})

    def test_the_token_is_the_one_held_at_send_time(self):
        self.paired()
        self.engine.count('started')
        self.engine.state['config']['token'] = 'api-renewed'
        self.assertEqual(self.engine.flush_telemetry(self.T0), 202)
        (_, headers), = self.reports()
        self.assertEqual(headers['Authorization'], 'Bearer api-renewed')

    def test_a_401_keeps_the_counts_and_neither_counts_nor_signs_out(self):
        self.paired()
        self.engine.count('started', 2)
        token = self.engine.config()['token']
        FakeEngine.telemetry_status = 401
        self.assertEqual(self.engine.flush_telemetry(self.T0), 401)
        # Kept, not counted as error.auth, and still paired: the next API call will find out.
        self.assertEqual(self.counts(), {'started': 2})
        self.assertTrue(self.engine.logged_in())
        self.assertEqual(self.engine.config()['token'], token)
        # And it leaves on the next turn once the receiver takes it.
        FakeEngine.telemetry_status = 202
        self.assertEqual(self.engine.flush_telemetry(self.T0 + 900), 202)
        self.assertEqual(self.counts(), {})

    def test_kept_on_any_other_answer(self):
        self.paired()
        for at, status in enumerate((401, 404, 429, 500, 503)):
            with self.subTest(status=status):
                self.engine.count('started')
                FakeEngine.telemetry_status = status
                self.assertEqual(self.engine.flush_telemetry(self.T0 + at * 900), status)
        self.assertEqual(self.counts(), {'started': 5})

    # --- what a refusal, a failure and the state of the queue say (the detailed words) ---
    def test_a_window_let_go_is_counted_by_a_closed_table_never_by_the_code_itself(self):
        event = engine_module.rejected_window_event
        cases = {
            (400, 'metric_period_future'): 'window.rejected.future',
            (400, 'metric_period_overlap'): 'window.rejected.overlap',
            (400, 'metric_period_too_long'): 'window.rejected.too_long',
            (400, 'field_unknown'): 'window.rejected.outdated',
            (400, 'body_shape_unknown'): 'window.rejected.outdated',
            (400, 'metric_type_unknown'): 'window.rejected.outdated',
            (400, 'metric_period_invalid'): 'window.rejected.invalid',
            (400, ''): 'window.rejected.invalid',
            (400, 'a_code_from_a_newer_engine'): 'window.rejected.invalid',
            # The status wins over the code for these two.
            (409, 'metric_period_future'): 'window.rejected.seq_conflict',
            (413, ''): 'window.rejected.too_large',
        }
        for (status, code), word in cases.items():
            with self.subTest(status=status, code=code):
                self.assertEqual(event(status, code), word)
                self.assertIn(word, engine_module.TELEMETRY_EVENTS)

    def test_windows_let_go_are_counted_under_the_code_that_let_them_go(self):
        self.paired()
        for seq, (code, word) in enumerate((('metric_period_future', 'window.rejected.future'),
                                            ('field_unknown', 'window.rejected.outdated'),
                                            ('metric_period_overlap', 'window.rejected.overlap'))):
            with self.subTest(code=code):
                self.engine.state['telemetry']['counts'] = {}
                FakeEngine.metrics_error = {'code': code, 'error': 'refused'}
                self.engine.enqueue('doc1', 'Mémoire', SESSION, window(seq))
                self.engine.drain()
                self.assertEqual(self.counts(), {'error.rejected': 1, word: 1})
                self.assertEqual(self.engine.status()[1], 0)

    def test_a_failure_without_an_answer_says_which_when_python_can(self):
        event = engine_module.network_event
        url_error = urllib.error.URLError
        cases = [
            (url_error(socket.timeout('timed out')), 'network.timeout'),
            (socket.timeout('timed out'), 'network.timeout'),
            (TimeoutError(), 'network.timeout'),
            (url_error(socket.gaierror(-2, 'Name or service not known')), 'network.dns'),
            (url_error(ssl.SSLCertVerificationError(1, 'certificate verify failed')), 'network.tls'),
            (url_error(ssl.SSLError(1, 'wrong version number')), 'network.tls'),
            (url_error(ConnectionRefusedError(111, 'Connection refused')), 'network.refused'),
            (ConnectionResetError(104, 'Connection reset by peer'), 'network.refused'),
            (http.client.RemoteDisconnected('closed'), 'network.refused'),
            # What the error does not say is not guessed: network.failure alone.
            (url_error('unknown url type'), None),
            (OSError(28, 'No space left on device'), None),
        ]
        for err, word in cases:
            with self.subTest(err=repr(err)):
                self.assertEqual(event(err), word)

    def test_a_call_that_times_out_says_so(self):
        self.paired()
        self.addCleanup(setattr, engine_module, 'TIMEOUT_S', engine_module.TIMEOUT_S)
        engine_module.TIMEOUT_S = 0.05

        def slow(handler):
            # Answers nothing, then hangs up: the client has given up by then.
            time.sleep(0.2)
            handler.close_connection = True
            return True
        FakeEngine.raw_reply = staticmethod(slow)
        with self.assertRaises(HttpError) as failed:
            self.engine.api('PUT', '/api/documents/f1', {'name': 'x'})
        self.assertEqual(failed.exception.status, 0)
        self.assertEqual(self.counts(), {'network.failure': 1, 'network.timeout': 1})

    def test_an_answer_that_is_not_the_engine_s_is_not_json_instead_of_its_status(self):
        """A captive portal, a proxy, a gateway: they answer where the engine would have, in
        HTML. Counted as error.not_json, never as what their status would have said."""
        self.paired()

        def page(status, content_type='text/html', content=b'<html>portal</html>', only='/api/auth/me'):
            return staticmethod(lambda handler: handler._page(status, content_type, content)
                                if handler.path == only else None)
        cases = [
            ('a page to a read', page(200)),
            ('JSON of another shape', page(200, 'application/json', b'[1, 2]')),
            ('a gateway that failed', page(502)),
            ('a login page that refuses', page(401)),
        ]
        for name, reply in cases:
            with self.subTest(answer=name):
                self.engine.state['telemetry']['counts'] = {}
                FakeEngine.raw_reply = reply
                with self.assertRaises(HttpError):
                    self.engine.assignments()
                self.assertEqual(self.counts(), {'error.not_json': 1})
        # A 429 is read first, whatever its body: the layer in front of the engine answers it
        # in plain text or in HTML. And a refusal without a body is read by its status.
        for name, reply, word in (('a limiter that answers in HTML', page(429), 'error.rate_limited'),
                                  ('a limiter that answers in text', page(429, 'text/plain', b'Too Many Requests'),
                                   'error.rate_limited'),
                                  ('a refusal without a body', page(503, 'text/plain', b''), 'error.engine')):
            with self.subTest(answer=name):
                self.engine.state['telemetry']['counts'] = {}
                FakeEngine.raw_reply = reply
                with self.assertRaises(HttpError):
                    self.engine.assignments()
                self.assertEqual(self.counts(), {word: 1})
        # An ordinary answer is not counted, whatever its body.
        self.engine.state['telemetry']['counts'] = {}
        FakeEngine.raw_reply = page(404, only='/api/documents/f9')
        with self.assertRaises(HttpError):  # and it is not the engine saying the document is gone
            self.engine.resume_engine_document('doc1', 'f9', 'Mémoire')
        self.assertEqual(self.counts(), {})

    def test_a_metrics_answer_that_is_not_the_engine_s_201_is_not_json_and_the_window_waits(self):
        self.paired()
        FakeEngine.raw_reply = staticmethod(
            lambda handler: handler._page(200, 'text/html', b'<html>login</html>')
            if handler.path.endswith('/metrics') else None)
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(0))
        self.engine.drain()
        self.assertEqual(self.counts(), {'error.not_json': 1})
        self.assertEqual(self.engine.status()[1], 1)
        # A portal is no answer from the engine: the next window is stamped offline.
        self.assertFalse(self.engine.status()[0]['reached'])
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(1))
        self.assertTrue(self.engine.state['queue'][-1]['window'].get('offline'))
        # A 201 that carries no JSON is the engine's acknowledgement: success, nothing counted.
        FakeEngine.raw_reply = None
        self.engine.state['telemetry']['counts'] = {}
        self.engine.drain()
        self.assertEqual((self.counts(), self.engine.status()[1]), ({}, 0))

    def test_a_page_in_2xx_is_no_answer_even_where_no_body_is_read(self):
        self.paired()
        FakeEngine.raw_reply = staticmethod(
            lambda handler: handler._page(202, 'text/html', b'<html>portal</html>'))
        with self.assertRaises(HttpError) as failed:
            self.engine.api('PUT', '/api/documents/f1', {'name': 'x'})
        self.assertEqual(failed.exception.status, 0)
        self.assertEqual(self.counts(), {'error.not_json': 1})

    def test_a_400_or_409_the_engine_did_not_write_keeps_the_window_a_413_page_drops_it(self):
        self.paired()
        for status in (400, 409):
            with self.subTest(status=status):
                FakeEngine.raw_reply = staticmethod(
                    lambda handler, status=status: handler._page(status, 'text/html', b'<html>proxy</html>')
                    if handler.path.endswith('/metrics') else None)
                self.engine.state['telemetry']['counts'] = {}
                self.engine.enqueue('doc1', 'Mémoire', SESSION, window(status))
                self.engine.drain()
                self.assertEqual(self.counts(), {'error.not_json': 1})
                self.assertEqual(self.engine.status()[1], 1)
                self.assertEqual(self.engine.status()[0]['state'], 'offline')
                FakeEngine.raw_reply = None
                self.engine.drain()
                self.assertEqual(self.engine.status()[1], 0)
        FakeEngine.raw_reply = staticmethod(
            lambda handler: handler._page(413, 'text/html', b'<html>too large</html>')
            if handler.path.endswith('/metrics') else None)
        self.engine.state['telemetry']['counts'] = {}
        self.engine.enqueue('doc1', 'Mémoire', SESSION, window(500))
        self.engine.drain()
        self.assertEqual(self.engine.status()[1], 0)
        self.assertEqual(self.counts(), {'error.not_json': 1, 'window.rejected.too_large': 1})

    def test_an_exam_whose_time_is_up_is_reworded_and_stays_a_refusal(self):
        """The same door as `deadline_passed`, said the same way and counted the same way."""
        self.paired()
        FakeEngine.put_error = (403, {'code': 'exam_time_over', 'error': 'exam time is over'})
        with self.assertRaises(HttpError) as refused:
            self.engine.submit('f1', 'a1')
        self.assertEqual(refused.exception.code, 'exam_time_over')
        self.assertEqual(refused.exception.message, i18n.t('error.examTimeOver'))
        self.assertEqual(self.counts(), {'error.rejected': 1})

    def test_an_exam_that_holds_a_copy_is_said_in_a_sentence_and_is_not_counted(self):
        """Locked, paused, not started: a 403 each on a write, and a state of the sitting — not a
        refusal to count, unlike the door above."""
        self.paired()
        for code, sentence in (('exam_locked', 'votre copie est verrouillée : votre enseignant doit la débloquer'),
                               ('exam_paused', 'l’épreuve est en pause'),
                               ('exam_not_started', 'l’épreuve n’a pas encore commencé')):
            with self.subTest(code=code):
                FakeEngine.put_error = (403, {'code': code, 'error': 'refused in English'})
                with self.assertRaises(HttpError) as refused:
                    self.engine.submit('f1', 'a1')
                self.assertEqual(refused.exception.code, code)
                self.assertEqual(refused.exception.message, sentence)
                self.assertEqual(self.counts(), {})

    def test_the_readings_are_one_band_of_each_family(self):
        read = engine_module.readings
        self.assertEqual(read(0, None, None), [])
        self.assertEqual(read(9, 3599, 59.9), [])
        self.assertEqual(read(10, 3600, 60), ['queue.backlog_10', 'queue.stale_1h', 'clock.ahead_1m'])
        self.assertEqual(read(99, 86399, 299.9), ['queue.backlog_10', 'queue.stale_1h', 'clock.ahead_1m'])
        self.assertEqual(read(100, 86400, 300), ['queue.backlog_100', 'queue.stale_1d', 'clock.ahead_5m'])
        self.assertEqual(read(5000, 10 ** 9, -300), ['queue.backlog_100', 'queue.stale_1d', 'clock.behind_5m'])
        self.assertEqual(read(0, None, -299.9), [])

    def test_the_engine_s_clock_is_the_date_of_its_answers(self):
        self.assertEqual(engine_module.response_date({'Date': 'Thu, 10 Dec 2026 12:00:00 GMT'}),
                         datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc).timestamp())
        for unreadable in ({}, {'Date': ''}, {'Date': 'yesterday'}, None):
            with self.subTest(headers=unreadable):
                self.assertIsNone(engine_module.response_date(unreadable))
        # Every answer of the API is read for it — the fake engine is on this machine's clock.
        self.engine.clock_offset = None
        self.pair()
        self.assertLess(abs(self.engine.clock_offset), 5)

    def test_the_queue_and_the_clock_are_read_once_when_the_counters_leave(self):
        self.paired()
        for seq in range(10):
            self.engine.enqueue('doc1', 'Mémoire', SESSION, window(seq))
        self.engine.state['telemetry']['counts'] = {}
        # window(0) was sealed at 1,000,000 ms: two hours later, the oldest has waited two hours.
        now = 1000 + 2 * 3600
        self.engine.clock_offset = 120
        self.assertEqual(self.engine.flush_telemetry(now), 202)
        self.assertEqual(self.sent_values(), {'queue.backlog_10': 1, 'queue.stale_1h': 1,
                                              'clock.ahead_1m': 1})
        self.assertEqual(self.counts(), {})
        # The answer is forgotten once read: the next send does not count it again.
        self.assertIsNone(self.engine.clock_offset)
        # Not due: nothing is read, and nothing piles up between two sends.
        self.assertIsNone(self.engine.flush_telemetry(now + 60))
        self.assertEqual(self.counts(), {})
        self.assertEqual(self.engine.flush_telemetry(now + 900), 202)
        self.assertEqual(self.sent_values(1), {'queue.backlog_10': 1, 'queue.stale_1h': 1})

    def test_a_reading_replaces_the_one_a_report_that_did_not_leave_kept(self):
        self.paired()
        for seq in range(10):
            self.engine.enqueue('doc1', 'Mémoire', SESSION, window(seq))
        self.engine.state['telemetry']['counts'] = {'started': 1, 'queue.backlog_100': 3, 'clock.ahead_5m': 2}
        FakeEngine.telemetry_status = 503
        now = 1000 + 2 * 3600
        self.assertEqual(self.engine.flush_telemetry(now), 503)
        expected = {'started': 1, 'queue.backlog_10': 1, 'queue.stale_1h': 1}
        self.assertEqual(self.counts(), expected)
        # The next report that is due reads the state again: still 1, never 2.
        self.assertEqual(self.engine.flush_telemetry(now + 900), 503)
        self.assertEqual(self.counts(), expected)
        self.assertEqual(self.sent_values(1), expected)

    def test_nothing_is_read_when_the_counters_cannot_leave(self):
        """Signed out or refused, the counters wait — and the readings with them, or a queue
        stuck behind a dead token would be counted at every turn of the loop."""
        self.paired()
        for seq in range(10):
            self.engine.enqueue('doc1', 'Mémoire', SESSION, window(seq))
        self.engine.state['telemetry']['counts'] = {}
        self.engine._set_status({'state': 'auth_error'})
        for minute in range(3):
            self.assertIsNone(self.engine.flush_telemetry(1000 + 7200 + minute * 60))
        self.assertEqual(self.counts(), {})

    def test_the_assignments_are_sorted_by_instant_and_unusable_entries_left_out(self):
        self.paired()
        listed = [
            # 11:00 UTC, written in another offset.
            {'id': 'first', 'title': 'B', 'deadline': '2026-12-10T12:00:00+01:00'},
            {'id': 'none', 'title': 'C', 'deadline': None},
            # Later than "first" as an instant, earlier as a string; nine digits of fraction.
            {'id': 'second', 'title': 'A', 'deadline': '2026-12-10T11:30:00.123456789Z'},
            {'title': 'no id'},
            'not an assignment',
        ]

        def assignments(handler):
            if handler.path != '/api/assignments':
                return None
            return handler._page(200, 'application/json', json.dumps(listed).encode())
        FakeEngine.raw_reply = staticmethod(assignments)
        self.assertEqual([a['id'] for a in self.engine.assignments()], ['first', 'second', 'none'])


if __name__ == '__main__':
    unittest.main()
