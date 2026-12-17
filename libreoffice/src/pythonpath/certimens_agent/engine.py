"""Sending to the Certimens engine (the equivalent of browser/background.js), without LibreOffice.

Each document is tied to an engine document (created on the first send via POST /api/documents,
then remembered). Measurements go out to POST /api/documents/:id/metrics as the windows of a
session, numbered by the sensor that sealed them (measure.py), authenticating as the student
with an API token (Bearer) obtained by pairing and kept in place of a password, which is never
asked for. There is one body and the engine either reads it or refuses it: nothing here adapts
a window to the engine that answers. When offline, they stay in a queue (a JSON file in the LibreOffice
profile) that is retried every minute. Sending happens on a dedicated thread: the LibreOffice
UI never waits on the network. The same file and the same thread carry the counters the agent
keeps about itself (TELEMETRY_EVENTS), sent at most every TELEMETRY_FLUSH_S.
"""

import base64
import http.client
import json
import os
import platform
import re
import socket
import ssl
import sys
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from numbers import Real

from .i18n import language, set_language, t
from .log import warn
from .statement import STATEMENT_MAX_BYTES, statement_of, valid_statement_id

DEFAULT_ENGINE_URL = 'https://monespace.certimens.fr'
# What changed, for the student who finds the agent different from yesterday. Declared by each
# agent in its own engine client, and compared by `make check`.
RELEASE_NOTES_URL = 'https://github.com/certimens/plugins/releases'
RETRY_S = 60
# Added to the pairing interval each time the engine answers "too often" (RFC 8628 slow_down, or
# the rate limiter in front of it): asking at the same pace would only be refused again.
SLOW_DOWN_S = 5
# What the engine says of its own pairing, bounded: (lowest, highest), in seconds.
PAIRING_INTERVAL_S = (1, 60)
PAIRING_EXPIRES_S = (30, 1800)
# The token is warned about this many days before it expires: long enough to pair again between
# two sessions, short enough that the line is not there from the first day. The five agents
# hold the same number.
TOKEN_EXPIRY_WARN_DAYS = 14
# The longest wait a Retry-After is believed for. The header is a string from whatever answered:
# past this, it is somebody holding the queue of a student, not a server asking for room. In
# seconds like the rest of this agent's constants: it is the JavaScript agents'
# RETRY_AFTER_MAX_MS.
RETRY_AFTER_MAX_S = 15 * 60
# The answers whose Retry-After holds the queue: "too often", and "not now".
RETRY_AFTER_STATUSES = (429, 503)
MAX_QUEUE = 5000
TIMEOUT_S = 30
# How much of an answer is read. Nothing the engine sends an agent comes near the first — the
# largest is the read of a document — and a refusal is a sentence and a code. What answers past
# them is not the engine: a portal's page, a download served in its place, a body that never
# ends. Read whole, it was held in memory whole, on the thread that sends the measurements.
RESPONSE_MAX_BYTES = 4 * 1024 * 1024
REFUSAL_MAX_BYTES = 64 * 1024
# What adopt_token raises when the token it was handed could not be written to the profile: the
# caller revokes it, since nothing here will hold it past this session.
STATE_UNWRITTEN = 'state_unwritten'
# The engine caps a request body at 25 MiB; in base64 the .docx grows by a third.
MAX_UPLOAD_BASE64 = 24 * 1024 * 1024
# The shape of an engine document id, as it goes into an API path. Every other id this agent
# handles was handed to it by the engine; this one is read out of the document, where whoever
# produced or last held the file could have written anything. A slash or a `..` in it would no
# longer be an id: it would be another route, called with the student's token. The agents that
# read one share this shape, and `make check` compares them.
ENGINE_ID = re.compile(r'^[A-Za-z0-9_-]{1,64}$')
# How many windows one request may carry. A window pushed live leaves alone; only a queue that
# waited offline is caught up in batches, one session at a time.
BATCH_MAX_WINDOWS = 64
# The refusals that are about the window itself: sending it again would be refused again, and
# would hold everything queued behind it. 400 is a body the engine does not read; 409 is a
# number the engine already holds for this session with another instant or another duration;
# 413 a body past the engine's cap — a batch is then sent again window by window, and a window
# that is too large on its own is let go rather than held at the head of the queue for ever.
# A 400 or a 409 whose body is not the engine's JSON (`not_json`) is somebody else answering,
# and says nothing of the window: it waits. A 413 is final whatever its body — the front of the
# engine bounds a body's size, and answers it in HTML too.
REFUSED_FOR_GOOD = (400, 409, 413)
# How an engine that does not take a sign-out from an agent refuses it: the token still lives.
OLDER_ENGINE = 'agent_scope_forbidden'
# The answers that say a file names no engine document this account could go on with.
NOT_TAKEN_BACK = (400, 403, 404)
# The keys of a window, in the order they are sent, and those of its blocks. The order is the
# contract at every level but `counts`, and a key the window does not have is left out.
WINDOW_INSTANTS = ('seq', 'at', 'mono', 'ms')
# `rewrites` is the one a window may not have: the sensor leaves it out of a window in which it
# could not read what was removed, and a window queued by an earlier build never had it.
COUNTS = ('corrections', 'reformulations', 'revisions', 'jumps', 'exits', 'back_keys', 'back_chars',
          'rewrites')
TEXT_SPAN = ('since', 'at', 'cut', 'add')
SUM = ('keys', 'chars', 'pastes')
# How many values a run has, by kind: n keystrokes over a duration, a gesture and its quantity,
# or a silence and its length.
RUN_SIZES = {'type': 3, 'erase': 3, 'nav': 3, 'other': 3,
             'move': 2, 'click': 2, 'paste': 2, 'self': 2, 'copy': 2, 'undo': 2, 'fix': 2,
             'gap': 2}

# --- WHAT THIS AGENT SAYS ABOUT ITSELF ---
#
# Counters of a closed vocabulary, kept in the state file beside the queue and sent to the Grafana
# Faro receiver the engine serves beside its API (POST /faro/agents with the agent's token, or its
# anonymous door before pairing), so
# that the people maintaining the agents see a regression before a student reports it (docs/moteur.md,
# "Ce que l'agent dit de lui-même"). What leaves is an object of counts, plus where this
# extension's own code broke (`fault_of`): never a message, a URL or a document name — the text
# of an exception raised in a writing tool can quote what the student wrote. What is counted is
# one of these words, never a string formed at run time.
#
# The five agents declare the same words in the same order, the same cap and the same period;
# `make check` compares them with each other and with the table of docs/moteur.md. This one
# counts in seconds, like the rest of its constants: TELEMETRY_FLUSH_S is the JavaScript
# agents' TELEMETRY_FLUSH_MS.
TELEMETRY_EVENTS = (
    'installed', 'updated', 'started',
    'error.runtime', 'error.engine', 'error.rejected', 'error.auth', 'error.rate_limited', 'error.not_json',
    'network.failure', 'network.timeout', 'network.dns', 'network.tls', 'network.refused',
    'queue.dropped', 'queue.backlog_10', 'queue.backlog_100', 'queue.stale_1h', 'queue.stale_1d',
    'window.rejected.future', 'window.rejected.overlap', 'window.rejected.too_long',
    'window.rejected.outdated', 'window.rejected.seq_conflict', 'window.rejected.too_large',
    'window.rejected.invalid',
    'clock.ahead_1m', 'clock.ahead_5m', 'clock.behind_5m',
    'sensor.unavailable',
)
# The words that read a state rather than count an event (`readings`): worth 1 at most in a
# report, and replaced — not added to — by the next sample.
TELEMETRY_SAMPLED = tuple(name for name in TELEMETRY_EVENTS
                          if name.startswith(('queue.backlog_', 'queue.stale_', 'clock.')))
TELEMETRY_FLUSH_S = 15 * 60
# Each count stops here: the engine would clip it anyway, and a loop that fails on every key
# must not grow a number without end.
TELEMETRY_MAX_COUNT = 10000
# The Faro receiver: the agent's token (Bearer), which the engine checks then strips before writing
# the report, and no agent header — who speaks is in the body's `meta.app`. The JSON is written
# here by hand, it is the whole protocol (no Faro SDK, standard library only).
TELEMETRY_PATH = '/faro/agents'
# Its door for an agent that holds no token: the same body, no Authorization. The engine keeps
# only the agents' counters and faults there, apart from the paired reports.
TELEMETRY_ANONYMOUS_PATH = '/faro/agents/anonymous'
TELEMETRY_SDK = {'name': 'certimens-agent', 'version': '1'}
TELEMETRY_NAMESPACE = 'certimens-agents'
TELEMETRY_MEASUREMENT = 'agent.counters'
# What the host context may hold: a software name, never a user-agent string, a path or a machine
# name. Reduced to these characters and this length, and left out when empty.
HOST_VALUE_DROPPED = re.compile(r'[^A-Za-z0-9 ._()+-]')
HOST_VALUE_MAX = 64
# Where the code broke, beside the counts: at most this many distinct faults are kept between two
# sends (a fault past them is still counted as error.runtime, just not located — the first ten of
# a broken build say where it breaks), each with at most this many frames, innermost first.
TELEMETRY_MAX_FAULTS = 10
TELEMETRY_MAX_FRAMES = 12
FAULT_TYPE = re.compile(r'^[A-Za-z][A-Za-z0-9]{0,47}$')
FAULT_FILE = re.compile(r'^[A-Za-z0-9_-]{1,64}\.py$')
FAULT_FUNCTION = re.compile(r'^[A-Za-z_$<][A-Za-z0-9_$.<>]{0,79}$')
FAULT_FRAME = re.compile(r'^(?:([A-Za-z_$<][A-Za-z0-9_$.<>]{0,79})@)?([A-Za-z0-9_-]{1,64}\.py):([1-9][0-9]{0,6})$')
# The directories whose files are this extension's: this package, and the one holding the
# registered component (src/certimens.py, two levels up). A frame anywhere else — the standard
# library, LibreOffice's own Python, another extension in the same interpreter — is not ours.
_HERE = os.path.dirname(os.path.realpath(__file__))
OWN_DIRS = tuple({os.path.normcase(_HERE), os.path.normcase(os.path.dirname(os.path.dirname(_HERE)))})
# The answers that let the counts go without being sent again: 400 and 413 say the body is wrong
# and sending it again will not fix it. Only a 2xx means they arrived (the receiver answers 202);
# anything else — 401, 429, 5xx, the 404 of an engine without a receiver — keeps them.
# A 401 here is not error.auth and does not sign the agent out: the next API call will find out.
TELEMETRY_ABANDONED = (400, 413)
# A window let go after a refusal, by the engine's code: a closed table, so that a code this
# build does not know falls into `invalid` and never becomes a word of its own. 409 and 413 are
# read off the status, whatever their code.
WINDOW_REJECTED = {
    'metric_period_future': 'window.rejected.future',
    'metric_period_overlap': 'window.rejected.overlap',
    'metric_period_too_long': 'window.rejected.too_long',
    'field_unknown': 'window.rejected.outdated',
    'body_shape_unknown': 'window.rejected.outdated',
    'metric_type_unknown': 'window.rejected.outdated',
}
# The readings taken when the counters are about to leave, in seconds: how much waits, how long
# the oldest window has waited, and how far this machine's clock is from the engine's (the Date
# of the last answer). Each family counts at most one of its exclusive bands per send.
QUEUE_BACKLOG = ((100, 'queue.backlog_100'), (10, 'queue.backlog_10'))
QUEUE_STALE_S = ((24 * 3600, 'queue.stale_1d'), (3600, 'queue.stale_1h'))
CLOCK_AHEAD_S = ((300, 'clock.ahead_5m'), (60, 'clock.ahead_1m'))
CLOCK_BEHIND_S = 300


def rejected_window_event(status, code):
    """The word a window let go after this refusal is counted under (WINDOW_REJECTED)."""
    if status == 409:
        return 'window.rejected.seq_conflict'
    if status == 413:
        return 'window.rejected.too_large'
    return WINDOW_REJECTED.get(code, 'window.rejected.invalid')


def network_event(err):
    """What a call that got no answer can say of why, as one of the detailed `network.*` words —
    or None when the error does not say.

    urllib wraps what failed while connecting in a URLError, whose `reason` is the socket's own
    error; what fails once connected (a read that times out) arrives bare. socket.timeout is a
    TimeoutError from Python 3.10 on, and a sibling of it before: both are named.
    """
    reason = err.reason if isinstance(err, urllib.error.URLError) else err
    if isinstance(reason, (socket.timeout, TimeoutError)):
        return 'network.timeout'
    if isinstance(reason, socket.gaierror):
        return 'network.dns'
    if isinstance(reason, ssl.SSLError):
        return 'network.tls'
    if isinstance(reason, (ConnectionRefusedError, ConnectionResetError)):
        return 'network.refused'
    return None


def readings(queued, oldest_age_s, clock_offset_s):
    """The `queue.*` and `clock.*` words that hold at the moment the counters leave: at most one
    band of each family. `oldest_age_s` is None when nothing waits, `clock_offset_s` (this
    machine's clock minus the engine's) None when no answer was dated since the last send."""
    words = []
    words += [word for floor, word in QUEUE_BACKLOG if queued >= floor][:1]
    if oldest_age_s is not None:
        words += [word for floor, word in QUEUE_STALE_S if oldest_age_s >= floor][:1]
    if clock_offset_s is not None:
        words += [word for floor, word in CLOCK_AHEAD_S if clock_offset_s >= floor][:1]
        if clock_offset_s <= -CLOCK_BEHIND_S:
            words.append('clock.behind_5m')
    return words


def response_date(headers):
    """The engine's clock as an answer's Date header gives it, in seconds since the epoch — or
    None when the header is absent or unreadable."""
    try:
        moment = parsedate_to_datetime(headers.get('Date')) if headers else None
        if moment is None:
            return None
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=timezone.utc)
        return moment.timestamp()
    except (TypeError, ValueError, IndexError, OverflowError):
        return None


def valid_engine_id(value):
    """Whether a value may be used as an engine document id."""
    return isinstance(value, str) and ENGINE_ID.fullmatch(value) is not None


def whole(value):
    """A number as the engine expects to read it: a whole one is never written `20.0`, and
    nothing that is not a number passes for one."""
    if isinstance(value, bool) or not isinstance(value, Real):
        raise TypeError('not a number')
    return int(value) if isinstance(value, float) and value.is_integer() else value


def count(value):
    """A whole number, zero or more — an instant, a duration, a quantity."""
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError('not a count')
    return value


def wire_window(stored):
    """A queued window as it is sent: every key in the order of the contract.

    The window was built in that order by the sensor, but it comes back from the profile on
    disk, and the order its keys come back in is the file's, not this code's: every level is
    rebuilt key by key. A block the window does not have is left out, never sent empty;
    `offline` sits between the reason and the effective time, and only when it is true.

    Raises when the entry is not a window of this shape — a profile left by another build of
    the agent, or a file somebody edited. Such an entry is dropped, never sent or repaired
    (see Engine._load).
    """
    window = {name: count(stored[name]) for name in WINDOW_INSTANTS}
    if not isinstance(stored['why'], str):
        raise TypeError('a window that does not say why it was sealed')
    window['why'] = stored['why']
    if stored.get('offline'):
        window['offline'] = True
    window['active'] = count(stored['active'])
    runs = []
    for run in stored['runs']:
        kind = run[0]
        if len(run) != RUN_SIZES[kind]:
            raise ValueError('a run that does not have the shape of its kind')
        runs.append([kind, *(count(value) for value in run[1:])])
    if not runs:
        raise ValueError('a window without a timeline')
    window['runs'] = runs
    # The one level whose order the contract leaves free: it is written in one order all the
    # same, so that two sendings of one window are the same bytes.
    window['counts'] = {name: count(stored['counts'][name]) for name in COUNTS
                        if name in stored['counts']}
    if 'flight' in stored:
        flight = stored['flight']
        window['flight'] = {'med': whole(flight['med']), 'mad': whole(flight['mad']),
                            'bins': [count(value) for value in flight['bins']]}
    if 'dwell' in stored:
        dwell = stored['dwell']
        window['dwell'] = {'bins': [count(value) for value in dwell['bins']],
                           'rollover': count(dwell['rollover'])}
    if 'text' in stored:
        text = stored['text']
        window['text'] = {'len': count(text['len'])}
        # A span is whole or absent: the engine refuses a part of one.
        if 'since' in text:
            for name in TEXT_SPAN:
                window['text'][name] = count(text[name])
            if 'kept' in text:
                window['text']['kept'] = count(text['kept'])
    window['sum'] = {name: count(stored['sum'][name]) for name in SUM}
    return window


def queued_window(item):
    """Whether a queue entry is a window this agent can send."""
    try:
        # `id` is what the drain counts on to know which windows left: an entry without one
        # was pushed, then stopped the drain before the cursor moved — every minute, for good.
        if not (isinstance(item['id'], str) and isinstance(item['documentId'], str)
                and isinstance(item['documentName'], str) and isinstance(item['session'], str)):
            return False
        wire_window(item['window'])
    except (KeyError, IndexError, TypeError, ValueError):
        return False
    return True


def installed_version():
    """The version of the installed extension, read from the description.xml beside us.

    Of the five agents this is the only one whose version its own code cannot see: a browser
    hands its manifest over, VS Code hands over its packageJSON, the Word pane is served with
    its build written into the page. Here, the number lives in the package manifest two folders
    up — `pythonpath/certimens_agent/` is inside the extension — and build.py is what writes it
    in.

    A checkout, where that manifest still holds the `{{VERSION}}` placeholder, has no version to
    speak of and says '': nothing is announced to whoever is running the agent from source.
    """
    global _installed_version
    # Read once: every call to the engine declares it, and the manifest does not change under a
    # running LibreOffice.
    if _installed_version is None:
        try:
            manifest = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'description.xml')
            with open(manifest, encoding='utf-8') as f:
                found = re.search(r'<version value="([^"]+)"', f.read())
            version = found.group(1) if found else ''
        except OSError:
            version = ''
        _installed_version = '' if '{' in version else version
    return _installed_version


_installed_version = None


# --- HOW THIS AGENT NAMES ITSELF ---
#
# Every call to the engine carries `X-Certimens-Agent: <kind>/<version>`. The engine stores it
# beside each measurement — so whoever reads the copy is told it was written in Writer and with
# which build of this extension — and flags a push that names nothing, because every agent speaks
# up.
#
# It proves nothing, and is not meant to: this extension ships as readable Python, so the header
# can be copied out of it. What it buys is **precision** the transport signature cannot give
# (that one says "a Python client", never which build), and what keeps it honest is that the
# engine checks the two against each other.
#
# The four other agents make the same declaration, with the same header and the same shape;
# `make check` compares the five.
AGENT_HEADER = 'X-Certimens-Agent'
AGENT_KIND = 'libreoffice'
# The charset the engine accepts for a build label, applied here rather than trusted: a version
# outside it makes the whole declaration unreadable.
AGENT_VERSION_MAX = 32
AGENT_VERSION_ALLOWED = re.compile(r'[^A-Za-z0-9._+-]')


def agent_declaration():
    """The declaration this agent sends: its kind, and its build when it can read one.

    A checkout cannot (see installed_version) and sends its kind alone, which the engine accepts:
    refusing the whole declaration over the part the agent does not know would throw away the
    part that is true.
    """
    label = AGENT_VERSION_ALLOWED.sub('', installed_version())[:AGENT_VERSION_MAX]
    return AGENT_KIND + '/' + label if label else AGENT_KIND


# How the engine says a statement cannot be read, which is an answer and not a failure: the
# assignment has not started or is gone (404), or an agent is not let in — an older engine, an
# exam not started (403).
STATEMENT_GONE = (403, 404)


class HttpError(Exception):
    def __init__(self, status, message, code='', retry_after=None):
        super().__init__(message)
        self.status = status
        self.message = message
        # The engine names the rule that refused the request ({"code", "error"}).
        self.code = code
        # Set when what failed is the creation of a document, not what was to be sent to it.
        self.creation = False
        # How long the answer asked to wait, in seconds and already clamped (retry_after_s), or
        # None when it asked for nothing readable.
        self.retry_after = retry_after
        # Set when the refusal's body is not the engine's JSON: a captive portal, a proxy
        # answering in its place (`error.not_json`). Such a refusal says nothing of a window.
        self.not_json = False
        # Set when the refusal is written the way the engine writes one. Only then does a 401 say
        # the token is dead, or a 404 that a document is gone: a proxy answers both, of its own.
        self.by_engine = False


def lasting_refusal(err):
    """Whether asking again would be answered the same: the engine refused this very thing. A
    token refused, a limiter, a failure, no answer or somebody else's answer do not say that."""
    return 400 <= err.status < 500 and err.status not in (401, 408, 429) and not err.not_json


def closed_refusal(err):
    """Whether the engine says the author closed the document. The author of a personal document
    closes it to read its report: from then on it takes neither a window nor a deposit, for good.
    Nothing of a window (REFUSED_FOR_GOOD): the document is over, with all that waits for it."""
    return err.status == 409 and err.code == 'document_closed'


def token_refused(err):
    """Whether the engine itself says it does not take this token."""
    return err.status == 401 and err.by_engine


INSTANT = re.compile(r'^(\d{4})-(\d\d)-(\d\d)[Tt ](\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?([Zz]|[+-]\d\d:\d\d)$')


def read_instant(raw):
    """An RFC 3339 instant the engine sent, as an aware datetime — or None for anything else.

    Read by hand rather than by `datetime.fromisoformat`: the Python LibreOffice ships can be
    older than the one that reads a `Z` or nine digits of fraction, which is what the engine
    writes. Nothing here is trusted: a string of another shape, a 31st of February or a value
    that is not a string at all is "no date", never an exception.
    """
    found = INSTANT.match(raw) if isinstance(raw, str) else None
    if not found:
        return None
    year, month, day, hour, minute, second, fraction, zone = found.groups()
    try:
        if zone in 'Zz':
            offset = timezone.utc
        else:
            sign = -1 if zone[0] == '-' else 1
            offset = timezone(sign * timedelta(hours=int(zone[1:3]), minutes=int(zone[4:6])))
        return datetime(int(year), int(month), int(day), int(hour), int(minute), int(second),
                        int((fraction or '0').ljust(6, '0')[:6]), offset)
    except (ValueError, OverflowError):
        return None


def retry_after_s(value, now=None):
    """What a Retry-After header asks for, in seconds from now — or None when it cannot be read.

    Whole seconds, or an HTTP date (RFC 9110 allows both). Clamped to [1 s, RETRY_AFTER_MAX_S]
    and never trusted beyond that: a date already past is the shortest wait, a year is the
    longest one. A 429 from the layer in front of the engine may carry no header at all, and
    the caller then keeps its own pace.
    """
    if not isinstance(value, str):
        return None
    value = value.strip()
    if re.fullmatch(r'[0-9]{1,12}', value):
        seconds = int(value)
    else:
        try:
            moment = parsedate_to_datetime(value)
        except (TypeError, ValueError, IndexError):
            return None
        if moment is None:
            return None
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=timezone.utc)
        try:
            seconds = moment.timestamp() - (time.time() if now is None else now)
        except (ValueError, OverflowError):
            return None
    return min(max(seconds, 1), RETRY_AFTER_MAX_S)


def local_moment(moment, now=None, dated=False):
    """An instant as the student reads it on their own clock: the time alone for today, the
    date and the time otherwise — or always, when `dated`."""
    local = moment.astimezone()
    today = (datetime.now(timezone.utc) if now is None else now).astimezone().date()
    if local.date() == today and not dated:
        return local.strftime('%H:%M')
    return local.strftime(t('assignment.dateFormat') + ' %H:%M')


def last_received(file):
    """The end of the latest measurement the engine says it holds for a document, as an aware
    datetime: the greatest readable `end` of `recent_metrics`. None when the read carries none
    — an engine that does not send them, a document nothing was measured in, or an answer of
    another shape."""
    metrics = file.get('recent_metrics') if isinstance(file, dict) else None
    if not isinstance(metrics, list):
        return None
    ends = [read_instant(metric.get('end')) for metric in metrics if isinstance(metric, dict)]
    return max((end for end in ends if end is not None), default=None)


def archived(file):
    """Whether the engine says this document is archived: an `archived_at` that is a date."""
    return isinstance(file, dict) and read_instant(file.get('archived_at')) is not None


def document_notes(file):
    """What the document read says beyond the document itself, as the two sentences the
    Certimens window shows ('' for one that does not apply): when the engine last received a
    measurement, and whether the document is archived. Nothing is asked for: only what the
    read already returned."""
    received = last_received(file)
    return (t('doc.lastReceived', date=local_moment(received, dated=True)) if received else '',
            t('doc.archived') if archived(file) else '')


def token_expiry(tokens, token_id):
    """The `expires_at` of this agent's own token in the list the engine returned, as the
    string it sent — '' for a token that does not expire, that is not in the list, or whose date
    cannot be read."""
    if not token_id or not isinstance(tokens, list):
        return ''
    for entry in tokens:
        if isinstance(entry, dict) and entry.get('id') == token_id:
            expires = entry.get('expires_at')
            return expires if read_instant(expires) is not None else ''
    return ''


# The longest name the engine takes for a document.
DOCUMENT_NAME_MAX = 255


def newest_token_id(tokens):
    """The id of the token a pairing has just been given. The engine never returns a raw token
    twice, so it is found by being the newest one, which the engine lists first."""
    token_id = tokens[0].get('id') if isinstance(tokens, list) and tokens and isinstance(tokens[0], dict) else ''
    return token_id if isinstance(token_id, str) else ''


def same_account(previous, user_id, email):
    """Whether two sign-ins are one account's: by the engine's id for it, since an e-mail can
    change hands. The e-mail only answers for a session kept before the id was, or an engine
    that gives none — and when neither can tell, it is another account."""
    if previous.get('userId') and user_id:
        return previous['userId'] == user_id
    return bool(email) and previous.get('email') == email


def free_name(name, now=None):
    """A name the account does not hold yet, made from one it does: the name, and the second
    the document was created at. The engine keeps one living document per name and per account,
    and a document created from a sealed window is created with nobody watching — the name is
    then the agent's to choose, so the agent chooses one that is free."""
    stamp = (now or datetime.now()).strftime(' (%Y-%m-%d %H.%M.%S)')
    return name[:DOCUMENT_NAME_MAX - len(stamp)] + stamp


def clamp(value, bounds, fallback):
    """`value` within `bounds`, or `fallback` when it is not a number at all."""
    if isinstance(value, bool) or not isinstance(value, Real) or value != value:
        value = fallback
    return min(max(value, bounds[0]), bounds[1])


def trim_url(url):
    return url.rstrip('/')


# Refuses to open a symbolic link, which is how a file of ours could be made to write somewhere
# else entirely. Windows has neither the flag nor the trick, and `getattr` is what keeps this
# module importable there: 0 adds nothing to the mode.
O_NOFOLLOW = getattr(os, 'O_NOFOLLOW', 0)


# --- WHERE THE TOKEN MAY TRAVEL ---
#
# The student can point the agent at another engine, and that address decides where an API token
# **that lives for 180 days** is sent. Over `http:` it crosses the network in the clear, and a token
# read once is a token kept. Refusing `http:` outright would break the deployment it exists for
# — an establishment serving its engine on its own intranet — so the rule is about the host:
# plain `http:` is accepted exactly where the request cannot leave the building. A single label
# (`moteur`), but not an all-digit one; localhost and `127.0.0.0/8` or `::1`; `*.local`; the
# private ranges and IPv6 unique local. Everything else must be `https:`.
#
# **The five agents hold this pattern character for character** — `browser/src/constants.js`
# carries the long version of this comment, and `make check` compares the five.
LOCAL_ENGINE_HOST = re.compile(r'^(?:(?!\d+$)[^.:]+|(?:.+\.)?local|(?:.+\.)?localhost|127\.\d+\.\d+\.\d+|::1|10\.\d+\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+|f[cd][0-9a-f]{2}:.*)$', re.IGNORECASE)  # noqa: E501 — one line, because `make check` compares it to the four other agents character for character; wrapped, it would be five patterns that only look alike


def engine_url_allowed(raw_url):
    """Whether an engine address may be used at all: https anywhere, http only on a local host.

    The three JavaScript agents hand the address to `new URL`, which refuses what is not one;
    `urlparse` accepts almost anything and leaves `hostname` empty, so emptiness is the refusal
    here. It raises on control characters in the authority, which is a refusal too.

    `fullmatch` and not `match`: in Python a trailing `$` also matches before a final newline,
    and the pattern is shared with JavaScript, where it does not.
    """
    try:
        parsed = urllib.parse.urlparse(str(raw_url or '').strip())
    except ValueError:
        return False
    if not parsed.hostname:
        return False
    # `urlparse` hands a percent-encoded host over as written, and `urllib.request` decodes it
    # before it connects: `evil%2Ecom` has no `.` in it, passed for a single label like
    # `moteur`, and was then called as the public host it names — in the clear. `new URL`
    # decodes before the pattern sees the host; here a host is simply never written that way.
    # Around the pattern and not in it: the pattern is the five agents' own.
    if '%' in parsed.hostname:
        return False
    if parsed.scheme == 'https':
        return True
    if parsed.scheme != 'http':
        return False
    # Read as the resolver will read it: a full stop of another script (`moteur\u3002com`) has no
    # `.` in it, passed for a single label, and named a public host all the same.
    try:
        host = parsed.hostname if ':' in parsed.hostname else parsed.hostname.encode('idna').decode('ascii')
    except UnicodeError:
        return False
    # `new URL` rewrites `0x08080808` as 8.8.8.8 before the pattern sees it; `urlparse` hands it
    # over as written, where it is a single label like `moteur` — and the resolver then reads
    # it as the public address it is. A single label that is a number in any base is refused
    # here, which is what the other agents get from their parser.
    if '.' not in host and ':' not in host:
        try:
            socket.inet_aton(host)
            return False
        except OSError:
            pass
    return bool(LOCAL_ENGINE_HOST.fullmatch(host))


class SafeRedirect(urllib.request.HTTPRedirectHandler):
    """Drops the Authorization header when a redirect leaves the origin it was meant for.

    `fetch` does this of its own accord, which is why the three JavaScript agents never had to
    think about it. `urllib` does not: its redirect handler copies every header but
    Content-Length and Content-Type onto the new request, so a redirect — to another host, or
    from https down to plain http — carries the student's API token with it. That token
    lives for 180 days, so one that leaks is one somebody keeps.

    The redirect itself is still followed; only the credential stays behind.
    """

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is None:
            return None
        before = urllib.parse.urlparse(req.full_url)
        after = urllib.parse.urlparse(newurl)
        # urllib follows a redirect to ftp: as readily as one to https:, and the opener still
        # carries the handler that would open it. The engine is spoken to over http(s) only.
        if after.scheme not in ('http', 'https'):
            raise urllib.error.HTTPError(newurl, code, 'redirect refused', headers, fp)
        if (before.scheme, before.netloc) != (after.scheme, after.netloc):
            # add_header capitalizes what it stores, so the key is 'Authorization'.
            new.headers.pop('Authorization', None)
        return new


# One opener for every call this agent makes, so the rule above cannot be bypassed by reaching
# for urlopen.
OPENER = urllib.request.build_opener(SafeRedirect)


def new_request(method, url, data, token):
    """A request to the engine with the headers every call carries: its body type, the agent's
    declaration, and the token when there is one — in the Authorization header and nowhere else.

    The caller has already checked the address with engine_url_allowed (hence the noqa).
    """
    req = urllib.request.Request(url, data=data, method=method)  # noqa: S310
    req.add_header('Content-Type', 'application/json')
    req.add_header(AGENT_HEADER, agent_declaration())
    if token:
        req.add_header('Authorization', 'Bearer ' + token)
    return req


def loaded_telemetry(stored):
    """The counters as read back from the state file: known words with counts in range, and
    nothing else. The file is the student's to edit, and what it holds is sent."""
    stored = stored if isinstance(stored, dict) else {}
    counts = stored.get('counts') if isinstance(stored.get('counts'), dict) else {}
    sent_at = stored.get('sentAt')
    version = stored.get('version')
    return {
        'counts': {name: min(TELEMETRY_MAX_COUNT, value) for name, value in counts.items()
                   if name in TELEMETRY_EVENTS and isinstance(value, int)
                   and not isinstance(value, bool) and value > 0},
        'sentAt': sent_at if isinstance(sent_at, (int, float)) and not isinstance(sent_at, bool) else 0,
        'version': version if isinstance(version, str) else '',
        'faults': loaded_faults(stored.get('faults')),
    }


def host_value(value):
    """One value of the host context, reduced to the characters and the length it may have, or
    '' when nothing is left."""
    return HOST_VALUE_DROPPED.sub('', value if isinstance(value, str) else '')[:HOST_VALUE_MAX].strip()


def os_family(platform_name=None):
    """The system's family as the contract names it, or '' for one it does not name."""
    name = sys.platform if platform_name is None else platform_name
    if name == 'win32':
        return 'windows'
    if name == 'darwin':
        return 'macos'
    if name.startswith('linux'):
        return 'linux'
    return ''


def host_context(product='', version='', platform_name=None):
    """What the agent runs in: the office suite's name and version as its configuration states
    them (LibreOffice, Collabora Office, OpenOffice…), and the system's family. Each value is
    reduced (host_value) and left out when unknown.

    The suite is read through UNO by the agent (engine.py stays free of `uno`) and handed here.
    """
    values = {'host': host_value(product), 'host_version': host_value(version),
              'os': os_family(platform_name)}
    return {name: value for name, value in values.items() if value}


def faro_frame(frame):
    """A stored `function@file.py:line` as a Faro frame: `function` (absent without a name),
    `filename`, `lineno`. Only frames that passed FAULT_FRAME are ever stored."""
    found = FAULT_FRAME.match(frame)
    if found is None:
        return None
    function, filename, line = found.groups()
    out = {'function': function} if function else {}
    out.update(filename=filename, lineno=int(line))
    return out


def telemetry_body(events, faults=(), host=None, version=''):
    """The Faro payload: who speaks (`meta.app`), one `agent.counters` measurement with the host
    context, and one exception per fault — its value always empty, its count as text."""
    app = {'name': AGENT_KIND, 'namespace': TELEMETRY_NAMESPACE}
    label = AGENT_VERSION_ALLOWED.sub('', version or '')[:AGENT_VERSION_MAX]
    if label:
        app['version'] = label
    measurement = {'type': TELEMETRY_MEASUREMENT, 'values': dict(events)}
    if host:
        measurement['context'] = dict(host)
    body = {'meta': {'sdk': dict(TELEMETRY_SDK), 'app': app}, 'measurements': [measurement]}
    exceptions = [{'type': fault['type'], 'value': '',
                   'stacktrace': {'frames': [f for f in map(faro_frame, fault['frames']) if f]},
                   'context': {'count': str(fault['count'])}} for fault in faults]
    if exceptions:
        body['exceptions'] = exceptions
    return body


def fault_of(err, own_dirs=OWN_DIRS):
    """Where this extension's own code broke: the exception's type and the frames of its traceback
    that are this extension's files, innermost first, as `function@file.py:line`.

    **Never the message**, which can quote what the student wrote, and **never a directory**: the
    path of an installed extension names the student's account. The extension is not compiled or
    minified, so a file, a line and a function name are a position in the published source of
    this build and nothing else.
    """
    name = type(err).__name__
    frames = []
    for frame in reversed(traceback.extract_tb(getattr(err, '__traceback__', None))):
        if len(frames) >= TELEMETRY_MAX_FRAMES:
            break
        path = os.path.realpath(frame.filename or '')
        folder, file = os.path.split(path)
        if os.path.normcase(folder) not in own_dirs or not FAULT_FILE.match(file):
            continue
        function = frame.name if FAULT_FUNCTION.match(frame.name or '') else ''
        frames.append('%s%s:%d' % (function + '@' if function else '', file, frame.lineno or 1))
    return {'type': name if FAULT_TYPE.match(name) else 'Other', 'frames': frames}


def fault_key(fault):
    """What makes two faults the same one: the type and the frames."""
    return (fault['type'], tuple(fault['frames']))


def loaded_faults(stored):
    """The faults as read back from the state file: the shape `fault_of` makes, and nothing else.
    The file is the student's to edit, and what it holds is sent."""
    faults = []
    for fault in stored if isinstance(stored, list) else []:
        if not isinstance(fault, dict):
            continue
        kind, frames, n = fault.get('type'), fault.get('frames'), fault.get('count')
        if not (isinstance(kind, str) and FAULT_TYPE.match(kind) and isinstance(frames, list)
                and len(frames) <= TELEMETRY_MAX_FRAMES
                and all(isinstance(f, str) and FAULT_FRAME.match(f) for f in frames)
                and isinstance(n, int) and not isinstance(n, bool) and n > 0):
            continue
        faults.append({'type': kind, 'frames': list(frames), 'count': min(n, TELEMETRY_MAX_COUNT)})
        if len(faults) >= TELEMETRY_MAX_FAULTS:
            break
    return faults


def url_origin(url):
    """(scheme, host, port) of an http(s) address, the default port written out — or None for
    anything that is not one."""
    try:
        parsed = urllib.parse.urlparse(url if isinstance(url, str) else '')
        port = parsed.port
    except ValueError:
        return None
    if parsed.scheme not in ('http', 'https') or not parsed.hostname:
        return None
    return parsed.scheme, parsed.hostname, port or (443 if parsed.scheme == 'https' else 80)


def verification_uri(value, engine_url):
    """The address the engine says to open, kept only when it is on the engine's own origin —
    same scheme, same host, same port.

    It is a string from a server whose address the student is free to change, and the other
    agents put it in an `href` or in the editor's `openExternal`. This one only ever shows it as
    text — but a sentence that tells the student where to go and type a code is followed all the
    same, so the rule is the five agents': the page that confirms a pairing is the engine's, and
    an address anywhere else is not one the student is sent to.

    A refusal falls back to the engine's own device page: the pairing is still valid, only the
    shortcut is lost.
    """
    origin = url_origin(value)
    if origin is not None and origin == url_origin(engine_url):
        return value
    return engine_url + '/device'


# What a poll of the pairing answers while it is still alive: "keep waiting", in the engine's
# words or in those of the rate limiter in front of it. Not a refusal, so not counted.
PAIRING_WAIT = ('device_authorization_pending', 'device_slow_down', 429)


# Refusals the agent words itself instead of passing on the engine's sentence. The engine names
# the rule it applied and answers in English — the only language its fallback messages have — so
# a code it can act on is reworded here, once, for every call that may meet it.
# What a write on an exam copy is answered while the sitting holds it — a 403 each, and a
# **state of the exam**, not a failure of this agent nor a refusal to investigate: said to the
# student, and never counted (`error.rejected`).
EXAM_HOLD = frozenset(('exam_locked', 'exam_paused', 'exam_not_started'))

REWORDED = {
    'deadline_passed': 'error.deadlinePassed',
    # A timed exam whose time is up: the same door as the deadline, said the same way. A copy
    # past both delays receives `deadline_passed`, the wider one.
    'exam_time_over': 'error.examTimeOver',
    # The three states of an exam that hold a copy without closing it: its author is locked
    # out, the room's clock is paused, or it has not been started (EXAM_HOLD).
    'exam_locked': 'error.examLocked',
    'exam_paused': 'error.examPaused',
    'exam_not_started': 'error.examNotStarted',
    # A name the student chose, and already gave to another of their documents: said, never
    # worked around — renaming behind somebody is how two documents end up with names nobody
    # chose. A document created with nobody watching takes a free name instead (`free_name`).
    'document_name_taken': 'error.nameTaken',
    # Closed by its author: nothing goes into it any more, and nothing reopens it.
    'document_closed': 'error.documentClosed',
    # The two ends of a pairing that will not complete. Passed on as they come, the student would
    # read the engine's English sentence at the one moment they are waiting on a screen.
    'device_code_expired': 'pair.expired',
    'device_denied': 'pair.denied',
}


# « Signaler un problème » (docs/moteur.md): a link to the engine's own help form, opened in the
# browser, prefilled with a block the student reads before sending it. The agent sends nothing
# itself. The keys are fixed and in English, in this order, and `make check` compares the
# fragment and the list across the agents: keep each on one line.
REPORT_FRAGMENT = '#report'
REPORT_KEYS = ('agent', 'host', 'os', 'language', 'engine', 'signed_in', 'paused', 'status', 'queued', 'counters', 'at')
# Before encoding: the engine bounds the whole message at 5,000, and the rest is the student's.
REPORT_MAX = 1500
# The states `_set_status` writes. The file is the student's to edit: a word outside them is
# reported as unknown rather than copied into a block that is meant to be a closed vocabulary.
REPORT_STATES = ('idle', 'synced', 'offline', 'auth_error', 'unconfigured')
REPORT_CONTROL = re.compile(r'[\x00-\x1f\x7f\u2028\u2029]+')


def report_origin(raw_url, fallback=True):
    """scheme://host[:port] of an engine address.

    The origin and nothing else: a path is not the engine's address, and credentials written in
    the authority (`https://user:secret@…`) must never reach a block the student pastes in.

    `fallback`: the default engine when the address is refused — what the link is opened on, since
    a link is not opened in the clear towards a public host. The `engine` line of the block takes
    the address as configured instead, refused or not, like the other agents: it is what
    tells the support what the student actually typed. Anything that is not http(s) is '' there.
    """
    url = str(raw_url or '').strip()
    if not engine_url_allowed(url):
        if fallback:
            url = DEFAULT_ENGINE_URL
        elif urllib.parse.urlparse(url).scheme not in ('http', 'https'):
            return ''
    parsed = urllib.parse.urlparse(url)
    return '%s://%s' % (parsed.scheme, parsed.netloc.rpartition('@')[2])


def report_block(values):
    """The `key: value` lines, in REPORT_KEYS order, cut at REPORT_MAX on a line boundary.

    A missing or empty value is `unknown` — a line is never left out, so two reports read line
    by line — and a value never spans two lines.
    """
    lines = []
    size = 0
    for key in REPORT_KEYS:
        value = REPORT_CONTROL.sub(' ', str(values.get(key) if values.get(key) is not None else '')).strip()
        line = '%s: %s' % (key, value or 'unknown')
        added = len(line) + (1 if lines else 0)
        if size + added > REPORT_MAX:
            break
        lines.append(line)
        size += added
    return '\n'.join(lines)


def _file_exists(url):
    """Whether a file URL still names something on disk. A URL this agent cannot read as a path
    is treated as present, so a document on a remote share is never silently re-bound."""
    if not url.startswith('file://'):
        return True
    try:
        return os.path.exists(urllib.request.url2pathname(urllib.parse.urlparse(url).path))
    except Exception:  # an unreadable URL is not a reason to split a record
        return True


# The state is written beside its destination under such a name, then renamed over it.
TMP_PREFIX, TMP_SUFFIX = '.certimens-', '.tmp'
# The keys of `config` that hold a string — the token among them — as `_load` checks them.
CONFIG_STRINGS = ('engineUrl', 'userId', 'email', 'token', 'tokenId', 'language', 'displayName', 'tokenExpiresAt')


class Engine:
    def __init__(self, state_path):
        self.path = state_path
        self.lock = threading.RLock()
        # The Certimens window and the sending thread can both create the file for the same
        # document: one at a time, otherwise the engine would end up with two.
        self.create_lock = threading.Lock()
        # One drain at a time: the sending thread's, or the one a sign-out makes before it
        # clears the queue. Two of them took the same windows from the head and each moved the
        # cursor by what it had sent — every other window was skipped, and never left.
        self.drain_lock = threading.Lock()
        self.wake = threading.Event()
        # Called before a sign-out clears anything, so the windows still open are sealed and
        # sent under the token that measured them (the agent registers its sensors here).
        self.before_logout = []
        # The engine document each open file names in its own properties, by local identity:
        # asked for before a document is created in its place (see _ensure_document).
        self.carried = {}
        # The file a document was saved under since its windows were queued, by local identity,
        # while no engine document records one yet: a creation already on its way read the old
        # file from the head of the queue, and records this one instead (see `rebind`).
        self.moved = {}
        # Whether something in memory is waiting for the next write of the state — a counter
        # (see `count`), which never pays for a write of its own.
        self.dirty = False
        # How many windows at the head of the queue have already reached the engine, since the
        # last full write of the state. See `_save_cursor`.
        self.queue_sent = 0
        # Moves each time measuring may have started over — a suspension set or lifted, a
        # pairing, a sign-out. A sensor that sees it move starts a new session (sensor.py).
        self.epoch = 0
        # Moves when an account ends here: a sign-out, or another one paired in its place. A
        # window measured before belongs to nobody after, where one measured before a suspension
        # is still its student's: hence a number of its own.
        self.account = 0
        self._remove_leftovers()
        self.state = self._load()
        # Whether a counter is being sent right now, so two threads never send the same counts.
        self.telemetry_sending = False
        # This machine's clock minus the engine's, in seconds, as the Date of the last answer
        # said it — None when no answer was dated since the counters last left. Memory only:
        # a reading is taken once (flush_telemetry), never from a previous session.
        self.clock_offset = None
        # What the agent runs in, sent beside the counters (host_context). The system is known
        # here; the suite's name and version are read through UNO and set by the agent.
        self.host = host_context()
        # A cursor found at startup has just been folded into the queue: writing the state back
        # is what makes that permanent and clears it. Reading it twice would drop windows.
        if self._read_cursor():
            self._save()

    # --- 1. STORAGE ---
    def _load(self):
        state = {'config': {}, 'engineIds': {}, 'engineSources': {}, 'titles': {}, 'syncedTitles': {},
                 'closed': {}, 'queue': [], 'status': {'state': 'idle'}, 'paused': False}
        try:
            with open(self.path, encoding='utf-8') as f:
                stored = json.load(f)
        except OSError:
            stored = {}     # no state yet, or one that cannot be opened: nothing to keep
        except (ValueError, RecursionError):
            stored = {}
            self._set_aside_unreadable()
        # The file is the student's to edit, and a profile can come from anywhere: a key is
        # kept only when it holds what this agent would have written there. A `config` that is
        # not a dictionary otherwise stopped the agent from starting, in every session.
        if isinstance(stored, dict):
            for key, value in stored.items():
                if key not in state or type(value) is type(state[key]):
                    state[key] = value
        # A drain interrupted between two sends left its cursor beside the state: what it counts
        # has already reached the engine and must not be sent again.
        sent = self._read_cursor()
        if sent:
            state['queue'] = state['queue'][sent:]
        # The queue holds windows in the one shape the engine reads. An entry in any other —
        # the profile of another build, a file edited by hand — is dropped here: it could only
        # be refused, and would be refused again at every start. The cursor is applied first,
        # since it counts entries of the file as it was written.
        state['queue'] = [item for item in state['queue'] if queued_window(item)]
        state['telemetry'] = loaded_telemetry(state.get('telemetry'))
        # The same rule one level down: each key the agent reads is kept only in the type it
        # is written in. An address that is not a string stopped every call at `rstrip`, and
        # a version that is not one counted an update at every start.
        typed = [(state['config'], key, str) for key in CONFIG_STRINGS]
        typed += [(state['config'], 'exempt', bool), (state['status'], 'retryAt', int),
                  (state, 'seenVersion', str)]
        # Said again by the first drain, which asks again.
        state['status'].pop('refused', None)
        for holder, key, kind in typed:
            if key in holder and type(holder[key]) is not kind:
                del holder[key]
        # An engine id goes into the path of a call: one the engine could not have given is not
        # read back.
        state['engineIds'] = {key: value for key, value in state['engineIds'].items() if valid_engine_id(value)}
        for name in ('engineSources', 'titles', 'syncedTitles', 'closed'):
            state[name] = {key: value for key, value in state[name].items() if isinstance(value, str)}
        return state

    @property
    def _unreadable_path(self):
        return self.path + '.unreadable'

    def _set_aside_unreadable(self):
        """A state file that is there and cannot be read — cut short, or edited into something
        that is not JSON — is moved beside its place rather than written over by the next
        `_save`: it is the only copy of the queue and of the pairing, and what is in it may
        still be recovered by hand. One generation, under a fixed name, readable by its owner
        alone like the state itself; a sign-out removes it, since it may hold the token."""
        try:
            os.replace(self.path, self._unreadable_path)
            os.chmod(self._unreadable_path, 0o600)
            warn('state unreadable, set aside')
        except OSError as err:
            warn('state unreadable', err)

    def _remove_leftovers(self):
        """Removes the temporaries of a write that was cut short — LibreOffice killed, the power
        gone: each is a copy of the state, token included, that nothing would ever read again."""
        folder = os.path.dirname(self.path) or '.'
        try:
            left = [name for name in os.listdir(folder) if name.startswith(TMP_PREFIX) and name.endswith(TMP_SUFFIX)]
        except OSError:
            return
        for name in left:
            try:
                os.unlink(os.path.join(folder, name))
            except OSError:
                pass

    @property
    def _cursor_path(self):
        return self.path + '.sent'

    def _read_cursor(self):
        try:
            with open(self._cursor_path, encoding='utf-8') as f:
                return max(0, int(f.read().strip() or 0))
        except (OSError, ValueError):
            return 0

    def _save_cursor(self, sent):
        """Record how far the queue has been pushed, in a file of its own.

        The state is a single JSON document, so writing anything in it rewrites the queue along
        with it — a full queue is megabytes, and the drain used to pay that once per window: a
        day caught up offline wrote the whole file five thousand times over. This number is the
        one thing that has to be written *between* two sends — without it a window could be
        pushed twice — so it is the one thing that lives beside the state rather than inside it.

        It is only ever read at startup: `_save` compacts the queue and clears it.
        """
        self.queue_sent = sent
        fd = os.open(self._cursor_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write(str(sent))

    def _compact(self):
        """Drop what has already been pushed, and forget the cursor with it."""
        if self.queue_sent:
            self.state['queue'] = self.state['queue'][self.queue_sent:]
            self.queue_sent = 0

    def _save(self):
        # A full write is paid in full, so it is also where the queue is compacted.
        self._compact()
        # The file holds the student's API token: it is created 0600 up front, never chmod-ed
        # after the fact, so it is not briefly world-readable under the process umask. It is
        # written beside its destination and renamed over it, so a reader sees the old state or
        # the new one and never half of either.
        #
        # `mkstemp` rather than a `.tmp` of our own: it creates the file with O_EXCL, 0600 and a
        # name nobody can guess. A fixed name could be waiting there already — a symbolic link,
        # or a file somebody left 0666 — and O_CREAT alone opens what it finds without touching
        # its mode, which would put the token wherever the link points, or leave it readable by
        # everyone on the machine. The 0600 above would then have protected nothing.
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(self.path) or '.',
                                   prefix=TMP_PREFIX, suffix=TMP_SUFFIX)
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                # `dumps` then one write, not `dump`: `json.dump` encodes in pure Python, piece
                # by piece, and this runs with the lock held each time a window is sealed — a
                # queue that waited offline is megabytes. Without spaces for the same reason;
                # nothing reads the order or the spacing of this file (a window is rebuilt key
                # by key when it is sent, see wire_window).
                f.write(json.dumps(self.state, separators=(',', ':')))
                # On the disk before it takes the place of the state: renamed first, a power
                # cut left an empty file under the right name — no token, no queue, and a
                # suspension lifted without a word.
                f.flush()
                os.fsync(f.fileno())
            # The cursor goes before the state that makes it stale: stopped between the two,
            # the old state is read from its start and windows leave twice, which the engine
            # takes for the resend it is. The other order read the new, compacted queue from
            # the old cursor — and skipped windows that had never left.
            try:
                os.remove(self._cursor_path)
            except OSError:
                pass
            os.replace(tmp, self.path)
            self.dirty = False
        finally:
            # Nothing left after a rename; still there when the write threw, and a temporary
            # per failure would pile up in the profile of a student with a full disk.
            if os.path.exists(tmp):
                try:
                    os.unlink(tmp)
                except OSError:
                    pass

    def config(self):
        # token: API token (Bearer) obtained by pairing — no password is ever asked for, so none
        # is ever stored. tokenId: its identifier, used to revoke the token at logout.
        with self.lock:
            # language: the account's own, sent by the engine at login, so every window opens in
            # the language the student chose in their Certimens space.
            return {'engineUrl': DEFAULT_ENGINE_URL, 'email': '', 'token': '', 'tokenId': '',
                    'language': '', **self.state['config']}

    @staticmethod
    def _has_auth(config):
        return bool(config.get('token'))

    def _same_session(self, config):
        """Whether the session `config` was read in is still the one under way. An answer can
        arrive after a sign-out, or after another account paired: it is then nobody's to write
        down. Asked with self.lock held, by whoever writes in the same breath."""
        return self.state['config'].get('token') == config.get('token')

    def _check_session(self, config):
        """The same, as the refusal a call made with a dead token receives."""
        if not self._same_session(config):
            raise HttpError(401, t('error.credentials'))

    def status(self):
        with self.lock:
            # What is still waiting: the array keeps the windows already pushed at its head
            # until the next full write compacts it.
            return dict(self.state['status']), len(self.state['queue']) - self.queue_sent

    def logged_in(self):
        return self._has_auth(self.config()) and self.status()[0].get('state') != 'auth_error'

    # --- what the Certimens window says of the account and of the queue ---
    def exempt(self):
        """Whether the engine said this account is exempt from measurement (`measurement_exempt`
        of /api/auth/me, kept as of the last time it was read). The engine answers 201 to what
        such an account pushes and discards it: nothing is queued for it (see enqueue)."""
        with self.lock:
            return self.state['config'].get('exempt') is True

    def _note_me(self, me, token=None):
        """Keeps what an answer of /api/auth/me says of the exemption — every time one is read,
        and no call is made for it. Absent is false: it clears itself when the engine stops
        saying so. `token`: the one the question was asked with, so an answer that arrives
        after a sign-out or another pairing says nothing of the account now held."""
        # An answer of another shape says nothing either way: what is kept stays.
        if not isinstance(me, dict):
            return
        exempt = me.get('measurement_exempt') is True
        with self.lock:
            config = self.state['config']
            if not config.get('token') or (token is not None and config.get('token') != token):
                return
            if (config.get('exempt') is True) != exempt:
                config['exempt'] = exempt
                self._save()

    def token_expiry_known(self):
        """Whether the expiry of the token was ever read: '' is "it does not expire", an
        absent key is an installation paired before the agent kept it."""
        with self.lock:
            config = self.state['config']
            return not config.get('token') or not config.get('tokenId') or 'tokenExpiresAt' in config

    def read_token_expiry(self):
        """Asks the engine once when this agent's token expires, for an installation paired
        before the date was kept. Network: never on the UI thread. An answer is remembered
        whatever it says, so it is not asked again; no answer leaves the question open for the
        next time the window opens."""
        if self.token_expiry_known():
            return
        config = self.config()
        tokens = self._shaped(self.api('GET', '/api/auth/tokens', None, config), list)
        with self.lock:
            if self.state['config'].get('token') == config['token']:
                self.state['config']['tokenExpiresAt'] = token_expiry(tokens, config['tokenId'])
                self._save()

    def token_days_left(self, now=None):
        """How many days are left before the token expires, when that is within
        TOKEN_EXPIRY_WARN_DAYS — None otherwise, and for a token that does not expire.

        Counted on the calendar of this machine, not in spans of 24 hours: it is a date the
        student reads, and "tomorrow" is the day after today whatever the hour.
        """
        with self.lock:
            config = self.state['config']
            expires = read_instant(config.get('tokenExpiresAt')) if config.get('token') else None
        if expires is None:
            return None
        today = (datetime.now(timezone.utc) if now is None else now).astimezone().date()
        days = (expires.astimezone().date() - today).days
        return max(days, 0) if days <= TOKEN_EXPIRY_WARN_DAYS else None

    def account_notes(self, now=None):
        """The two lines of the Certimens window that stay for as long as they are true, as
        (expiry warning, exemption) — '' for the one that does not hold. Never the token."""
        days = self.token_days_left(now)
        if days is None:
            expiry = ''
        else:
            expiry = t('account.tokenExpiresSoon') if days <= 1 else t('account.tokenExpires', days=days)
        return expiry, t('account.exempt') if self.exempt() else ''

    def waiting(self):
        """How many windows wait, and the instant the oldest of them started (`at`, wall clock
        in milliseconds) — None when nothing waits. Not always the head of the queue: the windows
        of a document the engine refuses wait behind the others (`_set_aside`)."""
        with self.lock:
            waiting = self.state['queue'][self.queue_sent:]
            return len(waiting), min((item['window']['at'] for item in waiting), default=None)

    def retry_at(self, now=None):
        """The instant (wall clock, milliseconds) before which the engine asked not to be
        called again, or None. Read back from a file the student can edit, and against a clock
        that can be set back: an instant further away than the longest wait this agent accepts
        is not one it wrote, and holds nothing."""
        now_ms = (time.time() if now is None else now) * 1000
        with self.lock:
            at = self.state['status'].get('retryAt')
        if type(at) is not int or not now_ms < at <= now_ms + RETRY_AFTER_MAX_S * 1000:
            return None
        return at

    def sync_text(self, now=None):
        """The queue as the Certimens window says it: how many windows wait and since when,
        the retry the engine asked for, and the documents it refuses. '' when nothing waits and nothing is scheduled."""
        count, since = self.waiting()
        moment = None if now is None else datetime.fromtimestamp(now, timezone.utc)
        parts = []
        if count:
            try:
                oldest = local_moment(datetime.fromtimestamp(since / 1000, timezone.utc), moment)
            except (ValueError, OverflowError, OSError):
                oldest = '?'
            parts.append(t('sync.waitingSince', count=count, since=oldest))
        with self.lock:
            refused = self.state['status'].get('refused')
        if count and refused:
            parts.append(t('sync.documentsRefused', **refused))
        retry = self.retry_at(now)
        if retry is not None:
            parts.append(t('sync.retryAt', time=local_moment(
                datetime.fromtimestamp(retry / 1000, timezone.utc), moment)))
        return ' '.join(parts)

    def send_now(self):
        """« Envoyer maintenant »: the very drain the minute loop runs — same lock, same
        cursor, same refusal of a token the engine no longer takes — except that it does not
        wait out a Retry-After, because a person asked. Network: called off the UI thread.
        Returns the status the attempt left."""
        self.drain(asked=True)
        return self.status()[0]

    def measuring(self):
        """The one question every sensor handler asks before counting.

        Measurement belongs to a session. Signing out revokes the token, and what the student
        writes afterwards is nobody's to send: the queue would hold it for whichever account
        pairs next. A suspension and a sign-out stop the same thing for different reasons, and a
        handler that remembers only one of them is how both shipped.
        """
        return not self.paused() and self._has_auth(self.config())

    def paused(self):
        """Whether the measurement is suspended. Held here because it is shared by every open
        document, and persisted because a suspension that quietly lifted itself at the next start
        would be worse than none: the student would believe they are measured when they are not.

        It suspends the *measurement*, not the sending — the queue keeps draining, since what was
        measured before the pause is already the engine's."""
        with self.lock:
            return bool(self.state['paused'])

    def updated_version(self, version):
        """The version to announce, or '' when there is nothing to say.

        LibreOffice is the only host of the five that updates an extension **because the
        student asked it to**: the others do it in the background. The line is said all the
        same, and for the same reason — it carries the link to what changed, which no extension
        manager shows once the update is installed.

        **A profile that has never written the key has just installed the agent, not updated
        it**: the version is recorded in silence, and the first notice is the one after the
        *next* update. That also covers every student already running the extension the day
        this ships.
        """
        if not version:
            return ''
        with self.lock:
            seen = self.state.get('seenVersion', '')
            if seen == version:
                return ''
            self.state['seenVersion'] = version
            self._save()
        return version if seen else ''

    def set_paused(self, paused):
        with self.lock:
            self.state['paused'] = bool(paused)
            self.epoch += 1
            self._save()

    def engine_id(self, document_id):
        with self.lock:
            return self.state['engineIds'].get(document_id)

    def closed(self, document_id):
        """Whether the author closed this document's engine document. Kept beside the engine
        document it was read on, so that the one a deleted document is replaced by starts open."""
        with self.lock:
            engine_id = self.state['closed'].get(document_id)
            return bool(engine_id) and self.state['engineIds'].get(document_id) == engine_id

    def _mark_closed(self, document_id, engine_id):
        """What waited for the document goes with it, and its sensor stops at its next event
        (sensor._measuring)."""
        with self.lock:
            if self.state['engineIds'].get(document_id) != engine_id or self.closed(document_id):
                return
            self.state['closed'][document_id] = engine_id
            self.state['queue'] = [item for item in self.state['queue'][self.queue_sent:]
                                   if item['documentId'] != document_id]
            self.queue_sent = 0
            self._save()

    def _set_status(self, status):
        # Written only when it says something new, or when a counter is waiting for a write:
        # the loop comes through here every minute, and a write is the whole state on disk.
        with self.lock:
            if self.state['status'] != status or self.dirty:
                self.state['status'] = dict(status)
                self._save()

    # --- 2. ENGINE API ---
    def _request(self, method, url, body=None, token=None, compact=False, expected=(), only=0, raw=0):
        """One call of this agent's work — pairing, documents, measurements, assignments.

        Every failure is counted for the agent's own report (see TELEMETRY_EVENTS) except the
        answers named in `expected`, by status or by the engine's code: those are how the call
        says something ordinary — "nobody has confirmed the code yet", "this file is not yours to
        resume" — and counting them would bury the refusals that mean something.

        `only` is for the calls whose answer carries no body to check the shape of — the
        measurements, a sign-out: the one status that says it was done, from the address that
        was asked. A maintenance page, a proxy's block page or a redirect to a login form all answer 200, and
        read as "sent" they emptied the queue of windows nobody had taken.

        `raw` is for the one read whose answer is not JSON — a handout of an assignment: the
        bytes come back as they are, up to that many. A page in their place is still nobody's
        answer.
        """
        # The engine address is typed by the student, and urlopen would happily open a file://
        # path or speak ftp with it. The three JavaScript agents go through fetch, which cannot
        # leave http(s): this keeps the Python one on the same footing (hence the noqa in
        # new_request — the scheme is checked right here). It also refuses plain `http:` to a host outside
        # the building, which is where the token would travel in the clear; the window refuses
        # it earlier and with a sentence on screen, and this is the floor under it.
        if not engine_url_allowed(url):
            raise HttpError(0, t('error.engineUrlInsecure'), 'engine_url_refused')
        # A body of measurements is written without a space, which is part of its contract;
        # every other call keeps the spacing its serializer has always had.
        separators = (',', ':') if compact else None
        data = None if body is None else json.dumps(body, separators=separators).encode('utf-8')
        req = new_request(method, url, data, token)
        try:
            with OPENER.open(req, timeout=TIMEOUT_S) as res:
                self._note_date(res.headers)
                if only:
                    # A maintenance page, a proxy's block page or a redirect to a login form
                    # all answer 200, never the engine's 201 or 204.
                    if res.status != only or res.geturl() != url:
                        raise self._not_json()
                    return None
                # A page is never the engine's answer, whatever its status — even where no
                # body is read.
                if 'text/html' in res.headers.get('Content-Type', ''):
                    raise self._not_json()
                if raw:
                    # Refused on what the answer declares, before a byte of it is read; and
                    # read one byte past the bound, for the answer that declared nothing.
                    declared = res.headers.get('Content-Length') or ''
                    content = None if declared.isdigit() and int(declared) > raw else res.read(raw + 1)
                    if content is None or len(content) > raw:
                        raise HttpError(413, t('statement.tooLarge'))
                    return content
                # The 201 of a measurement answers a plain-text body, and a deletion
                # nothing: only JSON is read. A read (GET) of this API always answers
                # JSON, so a page of another type in its place is somebody else's answer.
                if 'application/json' not in res.headers.get('Content-Type', ''):
                    if method == 'GET':
                        raise self._not_json()
                    return None
                raw = res.read(RESPONSE_MAX_BYTES + 1)
                # Longer than anything the engine answers: somebody else's body, and not one
                # to hold in memory to find that out.
                if len(raw) > RESPONSE_MAX_BYTES:
                    raise self._not_json()
        except urllib.error.HTTPError as err:
            self._note_date(err.headers)
            message, code, foreign, by_engine = err.reason, '', False, False
            try:
                raw = err.read(REFUSAL_MAX_BYTES + 1)
                # A refusal of the engine is a sentence and a code: a body past that is a page.
                if len(raw) > REFUSAL_MAX_BYTES:
                    raise ValueError('a refusal too long to be the engine\'s')
                refusal = json.loads(raw.decode('utf-8')) if raw.strip() else None
                # Read only in the shape the engine gives a refusal: anything else is the body
                # of whatever answered in its place.
                if isinstance(refusal, dict):
                    by_engine = True
                    message = refusal.get('error') or message
                    code = refusal.get('code') if isinstance(refusal.get('code'), str) else ''
                elif refusal is not None:
                    foreign = True
            except (OSError, http.client.HTTPException):
                pass
            except ValueError:
                # A page — a proxy's, a captive portal's, a gateway's — where the engine
                # answers JSON: counted as such, instead of what its status would have said.
                foreign = True
            if code in REWORDED:
                message = t(REWORDED[code])
            # The header is read here, where the answer still has its headers: a string from
            # whatever answered, clamped before anything paces itself on it.
            refused = HttpError(err.code, str(message), code,
                                retry_after_s(err.headers.get('Retry-After') if err.headers else None))
            # A 429 is the exception: the limiter in front of the engine answers it in plain
            # text, and what it says — slow down — is what it is (`_count_refusal`).
            refused.not_json = foreign and err.code != 429
            refused.by_engine = by_engine
            if err.code not in expected and code not in expected and code not in EXAM_HOLD:
                self._count_refusal(err.code, foreign)
            raise refused from err
        except (urllib.error.URLError, OSError) as err:
            # No answer at all: offline, DNS, TLS, a timeout — and, when the error says which,
            # which one, beside the failure itself.
            self.count('network.failure')
            detail = network_event(err)
            if detail:
                self.count(detail)
            raise HttpError(0, str(getattr(err, 'reason', err))) from err
        except http.client.HTTPException as err:
            # Something answered that does not speak HTTP. Not a fault of this code: left to
            # escape, it was counted as one every minute, and the status stayed on "synced" over
            # a queue that was not leaving.
            self.count('network.failure')
            raise HttpError(0, t('error.unknown')) from err
        try:
            return json.loads(raw.decode('utf-8'))
        except ValueError as err:
            # JSON announced, something else sent: the page of whatever answered in its place.
            raise self._not_json() from err

    def _not_json(self):
        """A 2xx that is not the engine's answer — a captive portal's or a proxy's page where
        JSON was due. Counted as `error.not_json`, and returned as **no answer** (status 0):
        the engine was not reached, the window stays queued, and the next one is stamped
        offline, as it is behind any other wall."""
        self.count('error.not_json')
        return HttpError(0, t('error.unknown'))

    def _shaped(self, value, kind):
        """`value`, which the engine answered where a `kind` was expected — or a refusal.

        A 200 that is not what was asked for is a proxy's page, a maintenance notice, an engine
        that is not one: read as it came, it surfaced as a TypeError three calls later, and left
        the sending status saying everything had gone through. Counted as `error.not_json`.
        """
        if not isinstance(value, kind):
            raise self._not_json()
        return value

    def _note_date(self, headers):
        """Keeps how far this machine's clock is from the engine's, as the Date of this answer
        says — in memory only, read and cleared when the counters leave (flush_telemetry)."""
        engine_now = response_date(headers)
        if engine_now is not None:
            with self.lock:
                self.clock_offset = time.time() - engine_now

    def _count_refusal(self, status, foreign=False):
        """Counts an answer of the engine that was not the one asked for. In this order, the
        five agents': a 429 first — the layer in front of the engine often answers it in plain
        text —, then a body that is not the engine's JSON, then the status's class."""
        if status == 429:
            self.count('error.rate_limited')
        elif foreign:
            self.count('error.not_json')
        elif status == 401:
            self.count('error.auth')
        elif status >= 500:
            self.count('error.engine')
        elif status >= 400:
            self.count('error.rejected')

    def api(self, method, path, body=None, config=None, compact=False, expected=(), only=0, raw=0):
        config = config or self.config()
        return self._request(method, trim_url(config['engineUrl']) + path, body, config['token'], compact,
                             expected, only, raw)

    def start_pairing(self, engine_url):
        """Open an authorization and return what to show, plus what to poll with.

        No password is asked for, here or in the window. An account that signs in through
        Google, through its establishment's provider or from a Moodle launch has none at all,
        and a password box inside an office extension is the exact shape a counterfeit agent
        would take. The student reads a short code, confirms it in their Certimens space, and
        this agent is handed an API token.
        """
        url = trim_url(engine_url or DEFAULT_ENGINE_URL)
        res = self._shaped(self._request('POST', url + '/api/auth/device', {'client': t('pair.clientWriter')}), dict)
        return {
            'engineUrl': url,
            'deviceCode': res['device_code'],
            'userCode': res['user_code'],
            'verificationUri': verification_uri(res.get('verification_uri'), url),
            # Clamped before they pace a loop: an interval of a millisecond would turn the poll
            # into a flood, a validity of a year into a poll for a year.
            'expiresAt': time.time() + clamp(res.get('expires_in'), PAIRING_EXPIRES_S, 600),
            'interval': clamp(res.get('interval'), PAIRING_INTERVAL_S, 5),
        }

    def poll_pairing(self, pairing):
        """Ask once. Returns the API token, or None while nobody has confirmed yet.

        Every other refusal is raised: an expired code and a refused one each mean something the
        student has to be told, and a window that treated them as "keep waiting" would spin
        until the end of time.
        """
        try:
            res = self._request('POST', trim_url(pairing['engineUrl']) + '/api/auth/device/token',
                                {'device_code': pairing['deviceCode']}, expected=PAIRING_WAIT)
        except HttpError as err:
            # Nobody has confirmed yet, or we asked again too soon: both are "keep waiting". A
            # 429 says the same thing from the layer in front of the engine — the exchange is
            # alive on the other side, and this machine is one caller too many on this address.
            # Either way the next attempt waits five seconds longer, as RFC 8628 has it.
            if err.status == 429 and err.retry_after is not None:
                # The limiter said how long: the next poll waits that, once, instead of the
                # interval (see pairing_wait). The interval itself is left as the engine set it.
                pairing['retryAfter'] = err.retry_after
                return None
            if err.code == 'device_slow_down' or err.status == 429:
                pairing['interval'] += SLOW_DOWN_S
                return None
            if err.code == 'device_authorization_pending':
                return None
            raise
        res = self._shaped(res, dict)
        # Which token this is, and whose: an engine older than these two ids leaves them out.
        for key, sent in (('tokenId', 'token_id'), ('userId', 'user_id')):
            pairing[key] = res[sent] if isinstance(res.get(sent), str) else ''
        return res.get('token')

    @staticmethod
    def pairing_wait(pairing):
        """How long to wait before the next poll of a pairing, in seconds: what the last 429
        asked for when it said so (used once), the pairing's interval otherwise."""
        asked = pairing.pop('retryAfter', None)
        return asked if asked is not None else pairing['interval']

    def adopt_token(self, engine_url, token, wanted=lambda: True, token_id='', user_id=''):
        """Complete a pairing: read who the token belongs to, and keep it in place of a password.

        `wanted` is asked at the last moment, under the lock: a window closed while the engine
        was answering must not sign the student in. None is then returned, and the token is the
        caller's to revoke (`revoke`): nobody else holds it. The same goes for a profile that
        cannot be written, which is raised (STATE_UNWRITTEN) with nobody signed in. `token_id` and `user_id` are what
        the pairing answer said of the token, when it did (`poll_pairing`).
        """
        url = trim_url(engine_url or DEFAULT_ENGINE_URL)
        me = self._shaped(self._request('GET', url + '/api/auth/me', None, token), dict)
        tokens = self._shaped(self._request('GET', url + '/api/auth/tokens', None, token), list)
        # The id of this very token, so signing out revokes it.
        token_id = token_id or newest_token_id(tokens)
        user_id = me.get('id') or user_id
        email = me.get('email') or ''
        with self.lock:
            if not wanted():
                return None
            # What is about to be replaced, should the profile refuse the write below. Every
            # key is replaced whole from here on, never changed in place, so this is enough.
            before = (dict(self.state), self.queue_sent, self.epoch, self.account)
            # Signing in again as somebody else — another account, or the same address on another
            # engine — without signing out first, leaves exactly the residue a sign-out would
            # have cleared, and no gesture forbids it. Same door. Kept only for an account proven
            # to be the same (`same_account`).
            previous = self.config()
            same = trim_url(previous['engineUrl']) == url and same_account(previous, user_id, email)
            if self._has_auth(previous) and not same:
                self._clear_account_state()
            # displayName: the engine computes it, falling back to the e-mail when the account
            # carries no name. An engine too old to send it leaves it empty, and the window
            # falls back to the e-mail on its own.
            self.state['config'] = {'engineUrl': url,
                                    'userId': user_id, 'email': email, 'token': token,
                                    'displayName': me.get('display_name') or '',
                                    'tokenId': token_id, 'language': me.get('language') or '',
                                    # Not a credential: the date this token stops working, so
                                    # the window can say it before the measurement stops ('' for
                                    # one that does not expire), and what the engine says of the
                                    # account's exemption.
                                    'tokenExpiresAt': token_expiry(tokens, token_id),
                                    'exempt': me.get('measurement_exempt') is True}
            # Clears any auth_error before the next send, and a wait the engine asked for.
            self.state['status'] = {'state': 'idle'}
            # What is measured from here on is a new session.
            self.epoch += 1
            try:
                self._save()
            except OSError as err:
                # A full disk, a profile that lost its rights: the token is in no file, so this
                # session would be signed in until LibreOffice closes and never again — with a
                # token alive at the engine that nobody here could name. Nobody is signed in:
                # what was there is put back, and the caller revokes the token it was handed.
                self.state, self.queue_sent, self.epoch, self.account = before
                raise HttpError(0, t('error.stateUnwritten'), STATE_UNWRITTEN) from err
        # From here on every window speaks the account's language, not the editor's.
        set_language(me.get('language'))
        self.wake.set()
        return me

    def revoke(self, config, just_given=False):
        """Whether the engine really destroyed the credential, rather than whether we tried: a
        student told their token was revoked when it is still live has been told the one thing
        that would have made them act. Only its 204 says so; a proxy's page, a limiter or no
        answer leaves the token alive as far as anybody here knows.

        `just_given`: the token comes from a pairing given up while the engine was handing it
        out, and is therefore the newest one when its id is not known."""
        if not config.get('token'):
            return False
        try:
            self.api('POST', '/api/auth/logout', None, config, expected=(OLDER_ENGINE,), only=204)
            return True
        except HttpError as err:
            if err.status != 403 or err.code != OLDER_ENGINE:
                return False
        return self._revoke_by_id(config, just_given)

    def _revoke_by_id(self, config, just_given):
        """The same, on an engine that does not let an agent end its own session: the token is
        revoked by its id, then the engine is asked whether it still takes it — which also
        answers for the id, found by its place in a list another agent may have headed."""
        try:
            token_id = config.get('tokenId')
            if not token_id and just_given:
                token_id = newest_token_id(self.api('GET', '/api/auth/tokens', None, config))
            # It goes into a path, and comes from an answer or from the profile, which the
            # student can edit: only in the shape of an id, like a document's.
            if not valid_engine_id(token_id):
                return False
            self.api('DELETE', '/api/auth/tokens/%s' % token_id, config=config, expected=(404,))
        except HttpError as err:
            if token_refused(err):
                return True
            # 404: no such token any more. Anything else, and it was not revoked.
            if err.status != 404 or not err.by_engine:
                return False
        try:
            self.api('GET', '/api/auth/me', None, config, expected=(401,))
        except HttpError as err:
            return token_refused(err)
        return False

    def logout(self):
        """Ends the session, here whatever the engine says. Returns (revoked, written): whether
        the token is dead at the engine, and whether this machine's own file says so too."""
        config = self.config()
        # The windows still open belong to the session that is ending: they are sealed and sent
        # while the token that measured them is still valid, because what is cleared below is
        # cleared for good. One left in the queue would otherwise be sent under the next
        # account's bearer, towards this account's documents.
        for seal in list(self.before_logout):
            try:
                seal()
            except Exception as err:  # a sensor that cannot seal must not keep the token alive
                self.runtime_error('logout', err)
        try:
            # The last chance of what is queued, and a person asked: a Retry-After is not
            # waited out here.
            self.drain(asked=True)
        except Exception:  # offline, or the engine refused: nothing must outlive the token
            pass
        revoked = self.revoke(config)
        # No drain between the two: the sending thread waits, and cannot then write its cursor
        # back over a queue that has just been cleared.
        with self.drain_lock, self.lock:
            self._clear_account_state()
            self.state['config'] = {'engineUrl': config['engineUrl'],
                                    'language': config.get('language', '')}
            self.state['status'] = {'state': 'unconfigured'}
            self.epoch += 1
            return revoked, self._write_or_remove()

    def _write_or_remove(self):
        """Writes a state that no longer holds the token — or, on a disk that takes no more,
        removes the file that still does. Whether one of the two was possible: the session is
        over in memory either way, and never ends halfway because of a write."""
        # A state set aside as unreadable may hold a token too: it goes with the session.
        try:
            os.unlink(self._unreadable_path)
        except OSError:
            pass
        try:
            self._save()
            return True
        except OSError:
            pass
        try:
            os.unlink(self.path)
            return True
        except FileNotFoundError:
            return True
        except OSError:
            return False

    def carry(self, document_id, engine_id, name):
        """Notes the engine document an open file names (sensor.py reads it out of the file)."""
        if document_id and valid_engine_id(engine_id):
            with self.lock:
                self.carried[document_id] = (engine_id, name)

    def _clear_account_state(self):
        """Everything the revoked token authorised on this installation, as opposed to the token
        itself.

        Revoking ends what the credential can do at the engine; this ends what it left behind
        here. The map, the titles it synced and a queued window all outlive it otherwise, and the
        next account to pair inherits them and sends them under its own bearer — towards the
        previous student's engine documents, under the new student's own credential, with
        neither of them told.

        `config` is not cleared here: its engine address and language are kept, so the next
        pairing starts where this one did rather than from nothing. Nor are the telemetry
        counters: they describe this installation, not an account, and the engine keeps no
        account with them. The caller writes the state, with what it puts in its place.
        """
        with self.lock:
            self.account += 1
            self.state['engineIds'] = {}
            self.state['engineSources'] = {}
            self.state['titles'] = {}
            self.state['syncedTitles'] = {}
            self.state['closed'] = {}
            self.state['queue'] = []
            # A suspension is one student's choice about their own measurement. The next account
            # must not start silently suspended by it.
            self.state['paused'] = False
            self.queue_sent = 0

    def _create_document(self, config, name, chosen):
        """POST /api/documents, under `name` — or under a free name made from it when the
        account already holds one called that (409 `document_name_taken`) and nobody chose it.

        `chosen` is a name typed in the Certimens window: its collision is said to the student,
        never worked around. Read as a refusal of the window, that 409 threw away every
        measurement of the second file called « Mémoire », for good and without a word.
        """
        clipped = name[:DOCUMENT_NAME_MAX]
        try:
            return self._post_document(config, clipped)
        except HttpError as err:
            if chosen or err.code != 'document_name_taken':
                raise
        return self._post_document(config, free_name(clipped))

    def _post_document(self, config, name):
        file = self._shaped(self.api('POST', '/api/documents', {'name': name}, config), dict)
        if not valid_engine_id(file.get('id')):
            raise self._not_json()
        return file

    def _ensure_document(self, config, document_id, document_name, editor_title=None, source='',
                         chosen=False):
        """Creates the document's engine document if needed. editor_title is the document's name in
        LibreOffice at that moment: it serves as the baseline for detecting a later rename.
        source is the file the identity was read from, recorded so that no other file can later
        present the same identity and be handed this engine document."""
        with self.create_lock:
            existing = self.engine_id(document_id)
            if existing:
                return existing
            try:
                # The file may name the document it already feeds: taken back rather than
                # doubled. Asked here, where the document would otherwise be created, because
                # this is the one moment that cannot be missed — the take-back made when the
                # file opens is skipped when nobody is signed in yet, and lost when the engine
                # is out of reach; the first window then opened a second record, and the file
                # was re-stamped with it. A question that cannot be asked is raised: nothing is
                # created on an answer nobody gave.
                with self.lock:
                    carried = self.carried.get(document_id)
                if carried and self._take_back(config, document_id, carried[0], carried[1], source):
                    return carried[0]
                file = self._create_document(config, document_name, chosen)
            except HttpError as err:
                # Whatever it is, it says nothing of the window waiting for this document.
                err.creation = True
                raise
            with self.lock:
                self._check_session(config)
                self.state['engineIds'][document_id] = file['id']
                source = self.moved.pop(document_id, source)
                if source:
                    self.state.setdefault('engineSources', {})[document_id] = source
                self.state['syncedTitles'][document_id] = editor_title or document_name
                self._save()
            return file['id']

    def binds(self, document_id, source):
        """Whether this identity may be used for this file.

        The identity travels inside the document, so two files can carry the same one with no
        attacker anywhere: a copy kept beside the original, a version saved under another name, a
        draft a corrector edited and sent back. Nothing in the engine can see the collision —
        the creation call carries a name and the local identity never crosses the wire — so the
        refusal has to live here, and the caller mints a fresh identity for the second file so
        that the link prompt is offered rather than skipped.

        A document that has never been saved has no file to bind to — and when the identity it
        carries is another file's, still there, it was made from that file (a template), and is
        a document of its own. An identity nothing has mapped yet binds to whichever file
        presents it first. A mapping made before this rule
        existed has no recorded file either: the first document to open after the update claims
        it, which is the only migration that does not re-link everything a student already has.
        """
        with self.lock:
            if document_id not in self.state['engineIds']:
                return True
            sources = self.state.setdefault('engineSources', {})
            bound = sources.get(document_id)
            if bound == source:
                return True
            if not source:
                return not bound or not _file_exists(bound)
            if not bound or not _file_exists(bound):
                # Either the mapping predates this rule, or the file it was created for is no
                # longer where it was: a rename or a move, which must keep one record rather
                # than split it in two.
                sources[document_id] = source
                self._save()
                return True
            return False

    def rebind(self, document_id, source):
        """The document was saved under another file (*Save As*) and goes on in it: the
        identity is bound to that file from now on.

        The document open in Writer is the one the student carries on writing, so it keeps its
        identity and its record; the file it was read from stays behind on disk, carrying the
        same identity — a version left behind, which `binds` refuses at its next opening and
        which gets a fresh identity of its own. Without this, the windows written after the
        save went on to the old file's binding, and the next opening of the new file found the
        old one still on disk, minted a new identity and split the record in two.

        Three places name the file, and all three move: the binding of an engine document that
        exists; the windows still waiting in the queue, from which a document not created yet
        will take its file; and, for a creation already on its way with the old file read from
        the queue, `moved`, which it records instead. Under self.lock alone — no network — so
        it may be called from the UI thread; the creation path records its file under the same
        lock, so one of the two orders always wins with the new file.
        """
        if not document_id or not source:
            return
        with self.lock:
            changed = False
            if document_id in self.state['engineIds']:
                sources = self.state.setdefault('engineSources', {})
                if sources.get(document_id) != source:
                    sources[document_id] = source
                    changed = True
                self.moved.pop(document_id, None)
            else:
                self.moved[document_id] = source
            for item in self.state['queue'][self.queue_sent:]:
                if item.get('documentId') == document_id and item.get('documentSource') != source:
                    item['documentSource'] = source
                    changed = True
            if changed:
                self._save()

    def create_file(self, document_id, name, editor_title, source=''):
        """Explicit creation (Certimens window); no effect if the file already exists."""
        existed = bool(self.engine_id(document_id))
        return self._ensure_document(self.config(), document_id, name, editor_title, source,
                                     chosen=True), existed

    def resume_engine_document(self, document_id, engine_id, name, source=''):
        """Takes back the engine document a file names, instead of opening a second one.

        The file carries the id of its engine document in its own properties, so the same .odt
        or .docx opened in another editor, or on another machine, goes on filling the record it
        already has rather than starting an empty one beside it. Nothing read there is trusted:
        the shape is checked before the id reaches a path, the engine answers 404 or 403 for a
        document this account may not read, and one it may read — a public document — is only
        taken back when it is its own.

        **Nor when that document is already another file's here** (`_bound_elsewhere`): the
        engine cannot tell the two files apart, since both are this student's.

        **Only a student resumes.** A teacher opening a copy handed in to them is allowed to
        read that document, so the engine would answer 200 here: their own keystrokes would
        then be measured into their student's record.

        Returns the engine document taken back, or None when there is none to take — which is
        the ordinary case, and says nothing to the student.
        """
        if not valid_engine_id(engine_id):
            return None
        config = self.config()
        if not config.get('token'):
            return None
        # The same lock the creation path holds: a window measured while this answer is on its
        # way must not open a second record beside the one being taken back.
        with self.create_lock:
            if self.engine_id(document_id):
                return None
            return self._take_back(config, document_id, engine_id, name, source)

    def _bound_elsewhere(self, document_id, engine_id, source):
        """Whether that engine document already receives the measurements of another file. Two
        files never share a record: a file that names one bound elsewhere on this machine — a
        copy, or a file somebody prepared with an id read in one of this student's — is a file
        with nothing to take back. An identity whose file is gone, or is this very one, is this
        file moved or given a new identity, and not another. Asked with self.lock held."""
        sources = self.state.setdefault('engineSources', {})
        for other, mapped in self.state['engineIds'].items():
            if other == document_id or mapped != engine_id:
                continue
            bound = sources.get(other)
            if not bound or (bound != source and _file_exists(bound)):
                return True
        return False

    def _take_back(self, config, document_id, engine_id, name, source):
        """The take-back itself, with create_lock held. Returns the engine document, or None
        when there is none to take; raises when the engine did not answer."""
        with self.lock:
            taken = self._bound_elsewhere(document_id, engine_id, self.moved.get(document_id, source))
        file = None if taken else self._own_document(config, engine_id)
        with self.lock:
            self._check_session(config)
            # Answered, one way or the other: not asked again for this file.
            self.carried.pop(document_id, None)
            if file is None:
                return None
            self.state['engineIds'][document_id] = engine_id
            source = self.moved.pop(document_id, source)
            if source:
                self.state.setdefault('engineSources', {})[document_id] = source
            # The name the engine holds, not the one this file carries: a document renamed
            # in Writer since it was last sent must still be seen as a rename and
            # propagated.
            self.state['syncedTitles'][document_id] = file.get('name') or name
            self._save()
        return file

    def _own_document(self, config, engine_id):
        """The engine document by that id when it is this student's own, None when it is not one
        they may write to."""
        me = self._shaped(self.api('GET', '/api/auth/me', None, config), dict)
        self._note_me(me, config.get('token'))
        if me.get('role') != 'student':
            return None
        try:
            # These refusals are the ordinary case, not a failure worth counting.
            file = self._shaped(self.api('GET', f'/api/documents/{engine_id}', None, config,
                                         expected=NOT_TAKEN_BACK), dict)
        except HttpError as err:
            # 404: the document was deleted. 403: it belongs to somebody else — a file a
            # classmate sent, which is a file like any other and gets its own record here. 400:
            # an id of the right shape that is not one of the engine's; asked again, it held the
            # queue for ever. Written by anybody but the engine, none of them says that.
            if err.status in NOT_TAKEN_BACK and err.by_engine:
                return None
            raise
        # A public document is readable by everybody, and written by its owner alone.
        if me.get('id') and file.get('user_id') != me['id']:
            return None
        return file

    def doc_info(self, document_id):
        """Engine file linked to a document (None if not yet created or deleted)."""
        engine_id = self.engine_id(document_id)
        if not engine_id:
            return None
        try:
            file = self._shaped(self.api('GET', f'/api/documents/{engine_id}'), dict)
            if file.get('closed_at'):
                self._mark_closed(document_id, engine_id)
            return file
        except HttpError as err:
            if err.status != 404 or not err.by_engine:
                raise
            # A 404 is also what a token that died answers here: this read serves public
            # documents, so the engine takes a caller it cannot name for a stranger rather than
            # refusing them. Forgetting the document on that word alone opened a second one at
            # the next pairing. A call that does require the token says which it is, and its
            # 401 is raised as it comes.
            config = self.config()
            self._note_me(self.api('GET', '/api/auth/me', None, config), config.get('token'))
            self._forget_document(config, document_id, engine_id)
            return None

    def _forget_document(self, config, document_id, engine_id):
        """The engine document was deleted: the next window opens another."""
        with self.lock:
            self._check_session(config)
            if self.state['engineIds'].get(document_id) == engine_id:
                del self.state['engineIds'][document_id]
                self.state['closed'].pop(document_id, None)
                self._save()

    def assignments(self):
        """The student's assignments; none for other roles (only students submit)."""
        config = self.config()
        me = self._shaped(self.api('GET', '/api/auth/me', None, config), dict)
        self._note_me(me, config.get('token'))
        if me.get('role') != 'student':
            return []
        listed = self._shaped(self.api('GET', '/api/assignments', None, config) or [], list)
        # An entry the window could not show or hand in to is left out, not left to fail there.
        listed = [a for a in listed if isinstance(a, dict) and isinstance(a.get('id'), str)]

        # By the instant, not by the string: two offsets do not sort as text. An assignment
        # without a readable deadline sorts last: it is not one that is about to close.
        def by_deadline(assignment):
            deadline = read_instant(assignment.get('deadline'))
            return (deadline is None, deadline.timestamp() if deadline else 0)

        return sorted(listed, key=by_deadline)

    def read_statement(self, assignment_id):
        """The statement of an assignment — what the student is asked to write — as
        `statement_of` shapes it: the description as text, never as markup, and its handouts.

        A 404 says the assignment has not started yet, or is gone; a 403 that this engine does
        not let an agent read it. Both are answers (STATEMENT_GONE), raised as they come for the
        window to word, and not counted as refusals. A timed exam the teacher has not started
        answers without a description (`exam_waiting`): its handouts are not even asked for.
        Handouts the engine refuses to list leave a statement without them.
        """
        if not valid_statement_id(assignment_id):
            raise HttpError(404, t('error.unknown'))
        config = self.config()
        assignment = self._shaped(self.api('GET', f'/api/assignments/{assignment_id}', None, config,
                                           expected=STATEMENT_GONE), dict)
        attachments = []
        if assignment.get('exam_waiting') is not True:
            try:
                attachments = self._shaped(self.api('GET', f'/api/assignments/{assignment_id}/attachments', None,
                                                    config, expected=STATEMENT_GONE), list)
            except HttpError as err:
                if err.status not in STATEMENT_GONE:
                    raise
        return statement_of(assignment, attachments, read_instant)

    def read_attachment(self, assignment_id, attachment_id):
        """The bytes of a handout, read under the token. Both identifiers go into the path:
        each is taken only in the shape of one. Nothing larger than STATEMENT_MAX_BYTES is
        held: the engine lets a teacher attach less than that."""
        if not valid_statement_id(assignment_id) or not valid_statement_id(attachment_id):
            raise HttpError(404, t('error.unknown'))
        return self.api('GET', f'/api/assignments/{assignment_id}/attachments/{attachment_id}',
                        expected=STATEMENT_GONE, raw=STATEMENT_MAX_BYTES)

    def submit(self, engine_id, assignment_id):
        """The engine silently ignores an assignment the student is not attached to."""
        file = self._shaped(self.api('PUT', f'/api/documents/{engine_id}', {'assignment_id': assignment_id}),
                            dict)
        if file.get('assignment_id') != assignment_id:
            raise HttpError(403, t('error.notEnrolled'))
        return file

    def upload_docx(self, document_id, docx_bytes):
        """Sends the .docx to the engine document (replaces the document already sent)."""
        engine_id = self.engine_id(document_id)
        if not engine_id:
            raise HttpError(404, t('error.noFile'))
        document = base64.b64encode(docx_bytes).decode('ascii')
        if len(document) > MAX_UPLOAD_BASE64:
            raise HttpError(413, t('error.tooLarge'))
        try:
            return self.api('PUT', f'/api/documents/{engine_id}', {'document': document})
        except HttpError as err:
            if closed_refusal(err):
                self._mark_closed(document_id, engine_id)
            raise

    def note_title(self, document_id, title):
        with self.lock:
            if not document_id or self.state['titles'].get(document_id) == title:
                return
            self.state['titles'][document_id] = title
            self._save()
        self.wake.set()

    # --- 3. QUEUE ---
    def enqueue(self, document_id, document_name, session, window, source='', account=None):
        """Queues a sealed window: what measure.take returned, the session it belongs to and
        the window as it will be sent. Nothing else of the session is ever written. `account` is
        the one it was measured under (`self.account` then), when the caller holds one."""
        # Read once as it will be sent, here where a window of another shape is still somebody's
        # mistake to hear about: in the queue it would only be found at the next start.
        wire_window(window)
        with self.lock:
            # A window sealed after the session ended — the idle timer of a keystroke typed
            # while signing out — is nobody's to send: queued, it would wait for whichever
            # account pairs next.
            if not self._has_auth(self.config()):
                return
            # Nor is one measured under an account another has replaced since.
            if account is not None and account != self.account:
                return
            # An exempt account is not measured: the engine would answer 201 and discard the
            # window. Refused here, in the same manner, so nothing waits and nothing leaves.
            if self.exempt():
                return
            # Closed by its author: the engine takes nothing more for it, ever.
            if self.closed(document_id):
                return
            window = dict(window)
            # A window written while the engine was out of reach is stamped here, once, at the
            # moment it is queued — not when it finally leaves. What tells us is our own last
            # attempt; there is no "am I online" worth trusting from inside LibreOffice. **Out
            # of reach, not refused**: an engine that answered an error was there, and a window
            # that waits behind its refusal was not written offline (`reached`, see drain).
            status = self.state['status']
            if status.get('state') == 'offline' and not status.get('reached'):
                window['offline'] = True
            # A token the engine refused is not tried again at every window: the loop asks once
            # a minute, and pairing again clears the state.
            refused = status.get('state') == 'auth_error'
            item = {
                'id': str(uuid.uuid4()),
                'documentId': document_id,
                'documentName': document_name,
                # The file this identity was read from, so the engine document created for the
                # window is bound to it and no other file can later be handed the same one.
                'documentSource': source,
                'session': session,
                'window': window,
            }
            # Compacted before the cap applies, so the cap counts what is waiting and not what
            # has already left.
            self._compact()
            self.state['queue'].append(item)
            dropped = len(self.state['queue']) - MAX_QUEUE
            if dropped > 0:
                # The oldest windows go to make room: the queue is full.
                self.count('queue.dropped', dropped)
            self.state['queue'] = self.state['queue'][-MAX_QUEUE:]
            self._save()
        if not refused:
            self.wake.set()

    def _batch(self, alone):
        """The windows the next request carries, taken from the head of what is waiting.

        One window, unless the head of the queue waited offline: then the windows that follow
        it, of the same document and the same session, queued offline too and numbered
        upwards, up to BATCH_MAX_WINDOWS. A window that waited for another reason leaves alone
        — the engine reads several windows in one request as a queue caught up, and flags a
        batch that is not one. Windows of another session leave in another request. Called
        with self.lock held.
        """
        waiting = self.state['queue'][self.queue_sent:self.queue_sent + BATCH_MAX_WINDOWS]
        batch = waiting[:1]
        head = batch[0]
        if alone or not head['window'].get('offline'):
            return batch
        for item in waiting[1:]:
            if (not item['window'].get('offline') or item['documentId'] != head['documentId']
                    or item['session'] != head['session']
                    or item['window']['seq'] <= batch[-1]['window']['seq']):
                break
            batch.append(item)
        return batch

    def _push(self, config, items):
        """Sends the windows of one request, and returns how many of them left the queue."""
        head = items[0]
        # One attempt, and one more for a document recreated after a 404.
        for _ in range(2):
            engine_id = self._ensure_document(config, head['documentId'], head['documentName'],
                                              source=head.get('documentSource', ''))
            # `sent` is this attempt's, not the window's: the clock of this machine now, in
            # milliseconds, written again each time.
            body = {'session': head['session'], 'sent': int(time.time() * 1000),
                    'windows': [wire_window(item['window']) for item in items]}
            try:
                self.api('POST', f'/api/documents/{engine_id}/metrics', body, config, compact=True,
                         only=201)
                return len(items)
            except HttpError as err:
                if err.status != 404 or not err.by_engine:
                    raise
                # file deleted on the engine side: we recreate one for this document
                self._forget_document(config, head['documentId'], engine_id)
        # Both attempts were spent on a document that keeps disappearing: the window is let go
        # rather than held at the head of the queue for ever.
        return 1

    def _sync_titles(self, config):
        """Propagates renamed documents (saved under a different name) to the engine."""
        with self.lock:
            pending = [(document_id, title, self.state['engineIds'][document_id])
                       for document_id, title in self.state['titles'].items()
                       if document_id in self.state['engineIds']
                       and self.state['syncedTitles'].get(document_id) != title]
        for document_id, title, engine_id in pending:
            try:
                self.api('PUT', f'/api/documents/{engine_id}', {'name': title}, config)
            except HttpError as err:
                # A refusal of this very rename is final: a 404 is a file deleted, recreated on
                # the next send; `deadline_passed` a copy frozen; a 409 a name already taken.
                # Noting it as synced anyway is what stops it being retried at every drain, and
                # the sending status going red over a refusal nobody here can act on. A rename
                # made after the teacher pushes the deadline does go through; this one stays as
                # it was when the window shut. What is not final says nothing of the rename: no
                # answer, a token refused, a limiter, an engine that failed.
                if not lasting_refusal(err):
                    raise
            with self.lock:
                self._check_session(config)
                self.state['syncedTitles'][document_id] = title
                self._save()

    def drain(self, asked=False):
        """Sends what waits. `asked`: a person asked for it (« Envoyer maintenant », a
        sign-out) — the one case that does not wait out a Retry-After."""
        with self.drain_lock:
            self._drain(asked)

    def _set_aside(self, refused):
        """Puts the waiting windows of these documents behind the others, in their own order.
        Returns whether a window of another document is now at the head. With self.lock held."""
        waiting = self.state['queue'][self.queue_sent:]
        others = [item for item in waiting if item['documentId'] not in refused]
        if others and waiting[0]['documentId'] in refused:
            self.state['queue'] = others + [item for item in waiting if item['documentId'] in refused]
            self.queue_sent = 0
            # Now, and whole: a cursor counts entries of the queue as it is written.
            self._save()
        return bool(others)

    def _drain(self, asked=False):
        config = self.config()
        if not self._has_auth(config):
            self._set_status({'state': 'unconfigured'})
            return
        # The engine asked for room and said until when: the minute loop and the wake of a
        # window just queued both come through here, and both leave it alone until then. The
        # status is left as it is — it is what holds the instant.
        if not asked and self.retry_at() is not None:
            return
        try:
            # How many of the next windows leave one by one, after a batch was refused.
            alone = 0
            # The documents the engine refused during this drain. Their windows wait for the
            # next one: at the head of the queue, they held back those of every other document.
            # With the engine's word for each.
            refused = {}
            while True:
                with self.lock:
                    # A window queued since another account paired is not this token's to send.
                    self._check_session(config)
                    if not self._set_aside(refused):
                        break
                    batch = self._batch(alone > 0)
                try:
                    sent = self._push(config, batch)
                except HttpError as err:
                    # The document, not the window: everything that waits for it goes at once,
                    # and the other documents' windows go on leaving.
                    if closed_refusal(err) and not err.creation:
                        document_id = batch[0]['documentId']
                        self._mark_closed(document_id, self.engine_id(document_id))
                        alone = 0
                        continue
                    # Not when it is the *document* that could not be created: that says
                    # nothing of the window, which waits.
                    # Nor when the engine did not write it (`not_json`), save a 413.
                    final = err.status in REFUSED_FOR_GOOD and (err.status == 413 or not err.not_json)
                    if not final or err.creation:
                        if not lasting_refusal(err):
                            raise
                        # The document is what the engine refuses — its creation, or any window
                        # for it: a quota reached, an account that may not write.
                        refused[batch[0]['documentId']] = err.message
                        alone = 0
                        continue
                    if len(batch) > 1:
                        # The refusal does not say which window it is about: they are sent
                        # again one by one, so that only that one is lost.
                        alone = len(batch)
                        continue
                    # Refused by the engine: sending it again would be refused again and block
                    # the queue for ever, and there is no other body to send it in. The window
                    # is counted under the code that let it go: a loss the student does not see.
                    warn('measurement rejected', err)
                    self.count(rejected_window_event(err.status, err.code))
                    sent = 1
                alone = max(0, alone - sent)
                # The cursor moves before the next send, so nothing is ever pushed twice — and
                # it is a number in a file of its own, so this write does not carry the queue.
                with self.lock:
                    # Counted on what is still at the head: a queue that filled up meanwhile
                    # gave up its oldest windows — these very ones — and moving the cursor by
                    # what was sent would then step over windows that never left.
                    gone = {item['id'] for item in batch[:sent]}
                    head = self.state['queue'][self.queue_sent:self.queue_sent + sent]
                    self._save_cursor(self.queue_sent + sum(1 for item in head if item['id'] in gone))
            # Everything waiting has left: the state is written once, by the status below, which
            # compacts the queue and clears the cursor. On a failure, its status does the same.
            with self.lock:
                self.dirty = self.dirty or bool(self.queue_sent)
            self._sync_titles(config)
            # Not "everything was sent" while a refused document's windows wait.
            status = {'state': 'synced'}
            if refused:
                status = {'state': 'idle', 'refused': {'count': len(refused), 'message': next(iter(refused.values()))}}
        except HttpError as err:
            # `reached` says the engine answered, whatever it answered: it is what keeps a
            # refusal from being read as an outage when the next window is queued.
            reached = {'state': 'offline', 'reached': bool(err.status)}
            # A 401 the engine did not write — a proxy asking for its own sign-in — says nothing
            # of the token.
            status = {'state': 'auth_error'} if token_refused(err) else reached
            if err.status in RETRY_AFTER_STATUSES and err.retry_after is not None:
                # Wall clock, in milliseconds, like every instant this agent stores. A send that
                # goes through writes another status, and a new pairing too: both clear it.
                status['retryAt'] = int((time.time() + err.retry_after) * 1000)
        with self.lock:
            # What an ended session met says nothing of the one that followed it.
            if self._same_session(config):
                self._set_status(status)

    # --- 4. WHAT THE AGENT SAYS ABOUT ITSELF ---
    def count(self, event, n=1):
        """Adds n to one counter of the agent's own report, up to TELEMETRY_MAX_COUNT.

        In memory only: the count is written with the next write of the state, which the
        once-a-minute drain always makes (its status). A write per count would put the whole
        state on disk for each failing keystroke; what this costs instead is the last minute of
        counts when LibreOffice is killed.
        """
        if event not in TELEMETRY_EVENTS:
            raise ValueError('not a telemetry event: %s' % event)
        with self.lock:
            counts = self.state['telemetry']['counts']
            counts[event] = min(TELEMETRY_MAX_COUNT, counts.get(event, 0) + n)
            self.dirty = True

    def runtime_error(self, where, err):
        """An exception this extension's own code did not handle, caught at one of its entry points.

        LibreOffice runs every Python extension in one interpreter, so `sys.excepthook` is not
        ours to replace: what is counted is what reaches the catch-all of an entry point of this
        extension — a UNO listener, a dispatch, a window's button, a timer or a thread of ours.
        Never raises: it runs where the agent has already failed once.

        Counted as error.runtime, and kept as a fault (`fault_of`): one entry per distinct fault
        with its count, at most TELEMETRY_MAX_FAULTS of them, sent and forgotten with the counts.
        """
        warn(where, err)
        try:
            self.count('error.runtime')
            fault = fault_of(err)
            with self.lock:
                faults = self.state['telemetry']['faults']
                known = next((f for f in faults if fault_key(f) == fault_key(fault)), None)
                if known is not None:
                    known['count'] = min(TELEMETRY_MAX_COUNT, known['count'] + 1)
                elif len(faults) < TELEMETRY_MAX_FAULTS:
                    faults.append(dict(fault, count=1))
                self.dirty = True
        except Exception:
            pass

    def record_start(self, version):
        """The agent has been loaded in this LibreOffice session; and installed, or updated, when
        the build is not the last one this profile ran.

        A profile from before these counters has no version of its own for them, but may hold the
        one its "has been updated" notice last saw: that is an update, not an installation. A
        checkout has no version (see installed_version) and says neither.
        """
        with self.lock:
            telemetry = self.state['telemetry']
            if version:
                previous = telemetry.get('version') or self.state.get('seenVersion') or ''
                if not previous:
                    self.count('installed')
                elif previous != version:
                    self.count('updated')
                telemetry['version'] = version
            self.count('started')
            self._save()

    def flush_telemetry(self, now=None):
        """Sends the counters, at most once every TELEMETRY_FLUSH_S, and only when there is
        something to say. Returns the engine's status, 0 for no answer, None when
        nothing was sent.

        Reset on a 2xx and only on a 2xx, minus nothing counted meanwhile: what is subtracted is
        what was sent. Kept on no answer, a 401, a 429, a 5xx or any other refusal; let go on 400
        and 413 (TELEMETRY_ABANDONED). This call's own failures are not counted — an engine out of
        reach would otherwise grow the counter that says it is out of reach. A 401 is not counted
        as error.auth either, and does not sign the agent out: the next API call will find out,
        and the counters leave once the token is gone (anonymously) or with the next pairing's.

        Paired, with the token, read here at send time, to the engine the student signed in to.
        Unpaired, to the anonymous door of the configured address — the default one unless the
        student changed it — with no token: an install that never pairs, or that fails before it
        does, is otherwise never heard of. Nothing identifying is added for it — no install id,
        no machine name, no account —: the same body, and reports that cannot be linked to one
        another. The readings are taken either way, and say nothing unpaired unless there is
        something real: the queue is empty then by construction, and the clock is read only off
        an answer the engine gave — a pairing's.
        """
        now = time.time() if now is None else now
        with self.lock:
            telemetry = self.state['telemetry']
            # A clock set back is not a reason to wait for ever.
            elapsed = now - telemetry['sentAt']
            # A token the engine has already refused (auth_error) waits, readings included, as
            # it always did: it is either replaced by the next pairing or dropped at sign-out —
            # and the counters then leave with the new one, or anonymously.
            refused = self._has_auth(self.config()) and not self.logged_in()
            if self.telemetry_sending or 0 <= elapsed < TELEMETRY_FLUSH_S or refused:
                return None
            # The readings are taken here, once per send that is due, before asking whether
            # there is anything to send: a queue stuck for a day is worth a report of its own.
            # A reading is a state, worth 1 at most in a report: it replaces the one a report that
            # did not leave still holds, instead of adding to it.
            counts = telemetry['counts']
            words = self._readings(now)
            if any(counts.get(name) for name in TELEMETRY_SAMPLED) or words:
                for name in TELEMETRY_SAMPLED:
                    counts.pop(name, None)
                for name in words:
                    counts[name] = 1
                self.dirty = True
            events = {name: telemetry['counts'][name] for name in TELEMETRY_EVENTS
                      if telemetry['counts'].get(name)}
            if not events:
                return None
            faults = [dict(f, frames=list(f['frames'])) for f in telemetry['faults']]
            telemetry['sentAt'] = now
            self.telemetry_sending = True
            config = self.config()
            host = dict(self.host)
        try:
            status = self._send_telemetry(config, events, faults, host)
        finally:
            with self.lock:
                self.telemetry_sending = False
        if 200 <= status < 300 or status in TELEMETRY_ABANDONED:
            with self.lock:
                counts = self.state['telemetry']['counts']
                for name, sent in events.items():
                    left = counts.get(name, 0) - sent
                    if left > 0:
                        counts[name] = left
                    else:
                        counts.pop(name, None)
                # The faults the same way: what was sent comes off, what arrived meanwhile stays.
                sent = {fault_key(f): f['count'] for f in faults}
                kept = []
                for fault in self.state['telemetry']['faults']:
                    fault['count'] -= sent.get(fault_key(fault), 0)
                    if fault['count'] > 0:
                        kept.append(fault)
                self.state['telemetry']['faults'] = kept
                self._save()
        return status

    def _readings(self, now):
        """The state words of this send (`readings`): how much waits and since when, and how far
        the clock was from the engine's at the last answer — which is then forgotten, so that
        an answer is read once. Called with self.lock held."""
        waiting = self.state['queue'][self.queue_sent:]
        oldest = (now - waiting[0]['window']['at'] / 1000) if waiting else None
        offset, self.clock_offset = self.clock_offset, None
        return readings(len(waiting), oldest, offset)

    def _send_telemetry(self, config, events, faults=(), host=None):
        """POST the counters, and the faults when there are any, to the Faro receiver through the
        one OPENER, and say how it answered.

        Not through `_request`: that one counts its failures and acts on a 401, and this call must
        do neither. Nor through `new_request`: the token goes, but not the agent header — who
        speaks is in the body. The engine checks the token and strips it before writing the
        report, so what it keeps does not name the account. Without a token, the anonymous door,
        with no Authorization at all. An address the agent refuses gets nothing (0: kept).
        """
        token = config.get('token')
        url = trim_url(config['engineUrl']) + (TELEMETRY_PATH if token else TELEMETRY_ANONYMOUS_PATH)
        if not engine_url_allowed(url):
            return 0
        body = telemetry_body(events, faults, host, installed_version())
        data = json.dumps(body, separators=(',', ':')).encode('utf-8')
        headers = {'Content-Type': 'application/json'}
        if token:
            headers['Authorization'] = 'Bearer ' + token
        # The address has just been checked by engine_url_allowed (hence the noqa).
        req = urllib.request.Request(url, data=data, method='POST',  # noqa: S310
                                     headers=headers)
        try:
            with OPENER.open(req, timeout=TIMEOUT_S) as res:
                return res.status
        except urllib.error.HTTPError as err:
            err.close()
            return err.code
        except (urllib.error.URLError, OSError, http.client.HTTPException):
            # No answer, or one that does not speak HTTP: neither is a fault of this code
            # (`_request` reads them the same way), and the counters wait.
            return 0

    # --- 5. REPORTING A PROBLEM ---
    def report_values(self, office_version='', engine_url=None, now=None):
        """What the block says, from the same things the telemetry is made of: states, numbers
        and words of a closed vocabulary. Never the token, the e-mail, a document's name, file or
        identity, nor a character the student wrote — none of them is even read here.

        office_version is read through UNO by the window (engine.py stays free of `uno`);
        engine_url is the address the login window is about to use, when it has one.
        """
        config = self.config()
        status, queued = self.status()
        state = status.get('state')
        if state not in REPORT_STATES:
            state = 'unknown'
        elif state == 'offline':
            state += ' (reached)' if status.get('reached') else ' (unreachable)'
        with self.lock:
            counts = self.state['telemetry']['counts']
            counters = ' '.join('%s=%d' % (name, counts[name]) for name in TELEMETRY_EVENTS if counts.get(name))
        moment = datetime.fromtimestamp(time.time() if now is None else now, timezone.utc)
        return {
            'agent': agent_declaration(),
            'host': 'LibreOffice %s' % office_version if office_version else '',
            'os': ('%s %s' % (platform.system(), platform.machine())).strip(),
            'language': language(),
            'engine': report_origin(engine_url or config.get('engineUrl'), fallback=False),
            'signed_in': 'yes' if self.logged_in() else 'no',
            'paused': 'yes' if self.paused() else 'no',
            'status': state,
            'queued': str(queued),
            'counters': counters or 'none',
            'at': moment.strftime('%Y-%m-%dT%H:%M:%SZ'),
        }

    def report_url(self, office_version='', engine_url=None, now=None):
        """<engine origin>/#report?kind=problem&details=<block>, everything in the fragment: a
        browser never sends a fragment to the server, so the block reaches no log on the way."""
        values = self.report_values(office_version, engine_url, now)
        details = urllib.parse.quote(report_block(values), safe='')
        base = report_origin(engine_url or self.config().get('engineUrl'))
        return '%s/%s?kind=problem&details=%s' % (base, REPORT_FRAGMENT, details)

    def _run(self):
        while True:
            self.wake.wait(RETRY_S)
            self.wake.clear()
            try:
                self.drain()
            except Exception as err:  # the sending thread must never stop
                self.runtime_error('send loop', err)
            # On the same loop, and throttled there to TELEMETRY_FLUSH_S: most turns of it ask a
            # question that costs a lock and a clock reading.
            try:
                self.flush_telemetry()
            except Exception as err:
                self.runtime_error('telemetry', err)

    def start(self):
        threading.Thread(target=self._run, name='certimens-engine', daemon=True).start()
        self.wake.set()
