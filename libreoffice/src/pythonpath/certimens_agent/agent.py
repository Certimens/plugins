"""Agent startup inside LibreOffice: one per session, regardless of how many documents are
open. At launch (Jobs.xcu) it starts the thread that sends to the engine and attaches to every
Writer document, already open or opened later, via LibreOffice's global event broadcaster.
"""

import os
import threading

import uno
import unohelper
from com.sun.star.document import XDocumentEventListener

from .dialogs import office_product
from .engine import Engine, host_context, installed_version
from .i18n import office_language, set_language
from .log import warn
from .sensor import DocumentSensor, is_writer

_lock = threading.Lock()
_agent = None


class Agent(unohelper.Base, XDocumentEventListener):
    def __init__(self, ctx):
        self.ctx = ctx
        subst = ctx.ServiceManager.createInstanceWithContext('com.sun.star.util.PathSubstitution', ctx)
        profile = uno.fileUrlToSystemPath(subst.substituteVariables('$(user)', True))
        self.engine = Engine(os.path.join(profile, 'certimens.json'))
        self.sensors = {}
        # The documents a sensor could not hook onto, by RuntimeUID: said once each.
        self.unattached = set()
        # The statement window open beside a document, by RuntimeUID (dialogs.open_statement):
        # it is not modal, so it is this agent that closes it with its document or its account.
        self.statements = {}
        # Signing out seals what every open document still holds, so it leaves under the token
        # that measured it.
        self.engine.before_logout.append(self.seal_all)
        # And what one account was shown is not left on screen for the next.
        self.engine.before_logout.append(self.close_statements)

    def seal_all(self):
        for sensor in list(self.sensors.values()):
            sensor.guarded('logout', sensor.flush, 'logout')

    def close_statements(self):
        for window in list(self.statements.values()):
            window.close()

    def start(self):
        # The account's language if the student is already logged in, LibreOffice's otherwise.
        set_language(self.engine.config().get('language'), office_language(self.ctx))
        # What the agent runs in, for its own report: the suite's name and version, read here
        # through UNO since engine.py stays free of it.
        self.engine.host = host_context(*office_product(self.ctx))
        # Once per LibreOffice session: `get` builds a single agent. Counted before the sending
        # thread starts, so its first turn already has something to report.
        try:
            self.engine.record_start(installed_version())
        except OSError as err:
            # A profile that cannot be written — a full disk, a read-only home — costs the
            # counters, not the agent: the measurement still starts.
            warn('state not written', err)
        self.engine.start()
        broadcaster = self.ctx.getValueByName('/singletons/com.sun.star.frame.theGlobalEventBroadcaster')
        broadcaster.addDocumentEventListener(self)
        # documents already open before the agent started
        desktop = self.ctx.ServiceManager.createInstanceWithContext('com.sun.star.frame.Desktop', self.ctx)
        components = desktop.getComponents().createEnumeration()
        while components.hasMoreElements():
            doc = components.nextElement()
            # One document that cannot be attached must not cost the ones after it.
            try:
                if is_writer(doc) and doc.getCurrentController():
                    self.attach(doc, doc.getCurrentController())
            except Exception as err:
                self.engine.runtime_error('document not listed', err)

    def attach(self, doc, controller):
        """Hooks the document's sensor onto one of its views. A view the sensor cannot hook onto
        is a document measured by nobody: counted as `sensor.unavailable`, once per document,
        beside the fault that says where (error.runtime)."""
        try:
            self.sensor(doc).attach_view(controller)
        except Exception as err:
            self.engine.runtime_error('document not attached', err)
            try:
                key = doc.getPropertyValue('RuntimeUID')
            except Exception:  # a document the bridge no longer answers for
                key = None
            if key not in self.unattached:
                self.unattached.add(key)
                self.engine.count('sensor.unavailable')

    def sensor(self, doc):
        key = doc.getPropertyValue('RuntimeUID')
        if key not in self.sensors:
            self.sensors[key] = DocumentSensor(self.ctx, self.engine, doc)
        return self.sensors[key]

    def documentEventOccured(self, event):
        doc = event.Source
        if not is_writer(doc):
            return
        try:
            if event.EventName == 'OnViewCreated' and event.ViewController:
                self.attach(doc, event.ViewController)
            elif event.EventName == 'OnUnload':
                key = doc.getPropertyValue('RuntimeUID')
                self.unattached.discard(key)
                statement = self.statements.pop(key, None)
                if statement:
                    statement.close()
                sensor = self.sensors.pop(key, None)
                if sensor:
                    sensor.detach()
        except Exception as err:
            self.engine.runtime_error('document event', err)

    def disposing(self, source):
        pass


def runtime_error(where, err):
    """An exception of this extension caught at an entry point that has no agent in hand.

    Counted when the agent exists; said only when it is the agent itself that failed to start.
    """
    if _agent is not None:
        _agent.engine.runtime_error(where, err)
    else:
        warn(where, err)


def get(ctx):
    """The session's agent, started on the first call."""
    global _agent
    with _lock:
        if _agent is None:
            _agent = Agent(ctx)
            _agent.start()
        return _agent
