// Certimens — JetBrains plugin, the host: it translates the IDE's events into the calls of the
// sensors (src/core/…/Sensor.kt) and hands their sealed windows to the engine client
// (src/core/…/Engine.kt). No measurement rule lives here.
//
// One application service for the whole IDE: one account, one queue, one token, however many
// projects are open. One sensor per measured file.
//
// WHAT IS MEASURED. A file of the local disk, inside a content root of an open project, shown
// in a main editor, not excluded (core/Files.kt). Only **the file in front** is
// counted: a change to any other document — a rename refactoring reaching into ten files, a
// file reloaded from disk — is not the student writing in it.
//
// WHAT A BLOCK IS (docs/mesures.md, « Ce qui arrive d'un bloc »). The platform delivers
// document changes, not keys. For a change, the host says what it knows of the gesture behind
// it, and only a block reads the answer:
// - an undo or a redo, which the platform names;
// - a paste (`pasted = true`): the change happens while one of the editor's paste handlers
//   runs (`PasteHandler`), under an action whose id says paste, or during a drop;
// - the IDE's own doing (`pasted = false`, a `suggest` run): the change happens inside a
//   command that is none of the above — an accepted completion, a live template, an intention,
//   an assistant's inline completion, a generated method. All of them run as a command, which
//   is why none needs a listener of its own;
// - anything else (`pasted = null`) is not known, and not knowing is a `paste`.
// The clipboard is never read, and neither is a key: a change carries the text it inserted and
// the text it removed, which the sensor measures, compares in memory and drops.
//
// THREADS. Every sensor call is made on the event thread. Everything that may reach the
// network or the password store runs on one background thread (`worker`), in the order it was
// asked for.

package fr.certimens.jetbrains.ide

import com.intellij.DynamicBundle
import com.intellij.ide.BrowserUtil
import com.intellij.ide.plugins.PluginManagerCore
import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.AnActionResult
import com.intellij.openapi.actionSystem.ex.AnActionListener
import com.intellij.openapi.application.ApplicationActivationListener
import com.intellij.openapi.application.ApplicationInfo
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ApplicationNamesInfo
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.application.PathManager
import com.intellij.openapi.command.CommandProcessor
import com.intellij.openapi.command.undo.UndoManager
import com.intellij.openapi.components.Service
import com.intellij.openapi.editor.Document
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.editor.EditorKind
import com.intellij.openapi.editor.event.CaretEvent
import com.intellij.openapi.editor.event.CaretListener
import com.intellij.openapi.editor.event.DocumentEvent
import com.intellij.openapi.editor.event.DocumentListener
import com.intellij.openapi.editor.event.EditorFactoryEvent
import com.intellij.openapi.editor.event.EditorFactoryListener
import com.intellij.openapi.editor.event.EditorMouseEvent
import com.intellij.openapi.editor.event.EditorMouseListener
import com.intellij.openapi.editor.event.SelectionEvent
import com.intellij.openapi.editor.event.SelectionListener
import com.intellij.openapi.extensions.PluginId
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileDocumentManagerListener
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.project.Project
import com.intellij.openapi.project.ProjectManager
import com.intellij.openapi.roots.ProjectFileIndex
import com.intellij.openapi.util.Computable
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.vfs.VfsUtilCore
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.openapi.wm.IdeFrame
import com.intellij.openapi.wm.ToolWindowManager
import fr.certimens.jetbrains.core.Caret
import fr.certimens.jetbrains.core.Change
import fr.certimens.jetbrains.core.Engine
import fr.certimens.jetbrains.core.EngineHost
import fr.certimens.jetbrains.core.Exclusions
import fr.certimens.jetbrains.core.FileQueue
import fr.certimens.jetbrains.core.HttpError
import fr.certimens.jetbrains.core.HttpTransport
import fr.certimens.jetbrains.core.JsonFileStore
import fr.certimens.jetbrains.core.Messages
import fr.certimens.jetbrains.core.Pairing
import fr.certimens.jetbrains.core.RELEASE_NOTES_URL
import fr.certimens.jetbrains.core.RETRY_MS
import fr.certimens.jetbrains.core.SESSION_ID_BYTES
import fr.certimens.jetbrains.core.Sealed
import fr.certimens.jetbrains.core.Sensor
import fr.certimens.jetbrains.core.SensorHost
import fr.certimens.jetbrains.core.atEndOfText
import fr.certimens.jetbrains.core.errorMessage
import fr.certimens.jetbrains.core.escapeHtml
import fr.certimens.jetbrains.core.osFamily
import fr.certimens.jetbrains.core.pollDelay
import fr.certimens.jetbrains.core.statementPage
import java.awt.EventQueue
import java.awt.event.KeyEvent
import java.awt.event.MouseEvent
import java.nio.charset.StandardCharsets
import java.nio.file.Paths
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.HexFormat
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

const val PLUGIN_ID = "fr.certimens.jetbrains"
private const val NOTIFICATIONS = "Certimens"

// The tool window, as plugin.xml names it.
private const val TOOL_WINDOW = "Certimens"

/** A file as the engine knows it — `root` is the hash its id carries —, and what leaves it out. */
class Target(
    val project: Project, val root: String, val id: String, val name: String, val relative: String, val excludedBy: String?,
)

@Service(Service.Level.APP)
/**
 * The statement the tool window shows: for which file it was asked, the page — or the sentence
 * that says why there is none —, the assignment it is the statement of once that is known, and
 * whether it has handouts.
 */
class StatementShown(val documentId: String, val assignmentId: String?, val page: String, val handouts: Boolean)

class CertimensService : Disposable {
    private val dir = Paths.get(PathManager.getConfigPath(), "certimens")
    private val store = JsonFileStore(dir)
    private val exclusions = Exclusions(store)
    val version: String = PluginManagerCore.getPlugin(PluginId.getId(PLUGIN_ID))?.version ?: "0.0.0"

    // `Certimens-JetBrains/<version> (<IDE> <build>; Java <version>)`: the prefix is what the
    // engine recognizes this agent by. Printable ASCII only — it is a header.
    private val userAgent = ("Certimens-JetBrains/$version (" + ApplicationNamesInfo.getInstance().fullProductName + " " +
        ApplicationInfo.getInstance().build.asString() + "; Java " + System.getProperty("java.version") + ")")
        .replace(Regex("[^\\x20-\\x7E]"), "")
    private val hostLanguage: String = DynamicBundle.getLocale().toLanguageTag()

    // Kept, to be closed with the service: a call in flight must not outlast it (`dispose`).
    private val transport = HttpTransport()

    // The IDE and system the telemetry report names: the product, its version, the system's
    // family. Read here, where the platform is; the core only reduces and sends them.
    val engine = Engine(
        EngineHost(
            store, FileQueue(dir), PasswordSecrets(), transport, userAgent, version, hostLanguage,
            hostName = ApplicationNamesInfo.getInstance().fullProductName,
            hostVersion = ApplicationInfo.getInstance().fullVersion,
            os = osFamily(System.getProperty("os.name")),
        ),
    )

    // The one thread that talks to the engine and to the password store.
    private val worker: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { task ->
        Thread(task, "Certimens").apply { isDaemon = true }
    }
    private val started = AtomicBoolean(false)
    private val random = SecureRandom()
    private val listeners = CopyOnWriteArrayList<() -> Unit>()

    // The statement last asked for, or null: in memory only, and gone with the account.
    @Volatile
    var statement: StatementShown? = null
        private set

    // --- State of the event thread. Nothing below is touched from another one. ---
    private class Tracked(val sensor: Sensor, val target: Target)

    private val sensors = HashMap<Document, Tracked>()

    // The changes of the gesture in progress, per document: delivered as one event once the
    // IDE has finished handling it (see `deliver`).
    private class Batch(val tracked: Tracked, val wall: Long, val mono: Double, val reason: String, val pasted: Boolean?) {
        val changes = ArrayList<Change>()
    }

    private class Move(val editor: Editor, val kind: String, val wall: Long, val mono: Double)

    private val batches = LinkedHashMap<Document, Batch>()

    // The account the sensors were opened for (`followAccount`). Event thread only.
    private var measuredFor = 0
    private var move: Move? = null
    private var dragged: Editor? = null
    private var deliveryAsked = false

    // The instant of the event being delivered, on the monotonic clock: a gesture is dated
    // when it happened, not when its changes were handed over.
    private var frozen: Double? = null

    // The ids of the actions in progress, innermost last.
    private val actions = ArrayList<String>()

    /** The pairing in progress, and why the last one failed — shown by every tool window. */
    @Volatile
    var pairing: Pairing? = null
        private set

    @Volatile
    var pairingError: String = ""
        private set

    // --- 1. STARTING AND STOPPING ---
    /** Called at the first project opened. Registers every listener once, for the IDE's life. */
    fun start() {
        if (!started.compareAndSet(false, true)) return
        Messages.setLanguage(engine.config().language, hostLanguage)
        engine.onChange { changed() }

        val multicaster = EditorFactory.getInstance().eventMulticaster
        multicaster.addDocumentListener(object : DocumentListener {
            override fun documentChanged(event: DocumentEvent) = guarded { onDocumentChanged(event) }
        }, this)
        multicaster.addCaretListener(object : CaretListener {
            override fun caretPositionChanged(event: CaretEvent) = guarded {
                // The primary caret only: the others follow it.
                if (event.caret == event.editor.caretModel.primaryCaret) onMoved(event.editor)
            }
        }, this)
        multicaster.addSelectionListener(object : SelectionListener {
            override fun selectionChanged(event: SelectionEvent) = guarded { onMoved(event.editor) }
        }, this)
        multicaster.addEditorMouseListener(object : EditorMouseListener {
            // A drag is one move, told when the button is released.
            override fun mouseReleased(event: EditorMouseEvent) = guarded {
                val editor = dragged
                dragged = null
                if (editor != null && editor === event.editor) noteMove(editor, "mouse")
            }
        }, this)
        EditorFactory.getInstance().addEditorFactoryListener(object : EditorFactoryListener {
            override fun editorReleased(event: EditorFactoryEvent) = guarded { onEditorReleased(event.editor) }
        }, this)

        val bus = ApplicationManager.getApplication().messageBus.connect(this)
        bus.subscribe(AnActionListener.TOPIC, object : AnActionListener {
            override fun beforeActionPerformed(action: AnAction, event: AnActionEvent) {
                // Bounded: an action whose end is never told must not grow this for ever.
                if (actions.size > 32) actions.clear()
                actions.add(ActionManager.getInstance().getId(action) ?: "")
            }

            override fun afterActionPerformed(action: AnAction, event: AnActionEvent, result: AnActionResult) {
                if (actions.isNotEmpty()) actions.removeAt(actions.size - 1)
            }
        })
        bus.subscribe(ApplicationActivationListener.TOPIC, object : ApplicationActivationListener {
            override fun applicationDeactivated(ideFrame: IdeFrame) = guarded { onDeactivated() }

            override fun applicationActivated(ideFrame: IdeFrame) = guarded { onActivated() }
        })
        bus.subscribe(FileDocumentManagerListener.TOPIC, object : FileDocumentManagerListener {
            override fun beforeDocumentSaving(document: Document) = guarded {
                deliver()
                sensors[document]?.sensor?.flush("save")
            }
        })

        background {
            val updatedFrom = engine.noteStart()
            if (updatedFrom.isNotEmpty()) announceUpdate()
        }
        worker.scheduleWithFixedDelay(Runnable { engine.tick() }, 1000L, RETRY_MS.toLong(), TimeUnit.MILLISECONDS)
    }

    // The IDE is closing, or the plugin is being unloaded: what is in progress is sealed and
    // written to the queue file — not sent: the process may end before the engine answers, and
    // the next start sends it. A call already in flight is given up for the same reason: the
    // one thread that would wait for its answer is the one that writes the queue, and the
    // windows sealed behind it would never reach the disk in the two seconds left.
    override fun dispose() {
        try {
            flushAll("deactivate", send = false)
        } catch (ignored: RuntimeException) {
            // closing must not fail
        }
        worker.shutdown()
        transport.close()
        try {
            worker.awaitTermination(2, TimeUnit.SECONDS)
        } catch (interrupted: InterruptedException) {
            Thread.currentThread().interrupt()
        }
    }

    // --- 2. GUARDS ---
    // An exception of ours must never break the student's typing: it is counted — where it
    // broke, never what it said — and the event is given up.
    private fun guarded(task: () -> Unit) {
        try {
            task()
        } catch (cancelled: ProcessCanceledException) {
            throw cancelled
        } catch (err: Exception) {
            try {
                engine.countRuntime(err)
            } catch (ignored: Exception) {
                // nothing more to do about it
            }
        }
    }

    private fun background(task: () -> Unit) {
        try {
            worker.execute {
                try {
                    task()
                } catch (err: Exception) {
                    engine.countRuntime(err)
                }
            }
        } catch (ignored: RejectedExecutionException) {
            // the IDE is closing
        }
    }

    private fun later(task: () -> Unit) {
        ApplicationManager.getApplication().invokeLater({ guarded(task) }, ModalityState.any())
    }

    fun onChange(listener: () -> Unit, parent: Disposable) {
        listeners.add(listener)
        Disposer.register(parent) { listeners.remove(listener) }
    }

    // From any thread: the tool windows redraw on the event thread.
    private fun changed() {
        later {
            followAccount()
            dropClosed()
            for (listener in listeners) listener()
        }
    }

    // Another account since the sensors were opened: they end here, with their sessions, their
    // totals and what they remember of a copy. What was typed while a sign-out was still being
    // answered would otherwise go on under the next account. The windows they were in go
    // nowhere: `Engine.enqueue` refuses what was measured under another account.
    private fun followAccount() {
        if (engine.accountEpoch == measuredFor) return
        measuredFor = engine.accountEpoch
        batches.clear()
        move = null
        for (tracked in ArrayList(sensors.values)) tracked.sensor.flush("close")
        sensors.clear()
    }

    // The engine said a document is closed: its sensor ends here, and none is opened for it
    // again (`sensorFor`). The window it was in goes nowhere: `Engine.enqueue` refuses it.
    private fun dropClosed() {
        for ((document, tracked) in ArrayList(sensors.entries.map { it.key to it.value })) {
            if (!engine.closed(tracked.target.id)) continue
            batches.remove(document)
            tracked.sensor.flush("close")
            sensors.remove(document)
        }
    }

    // --- 3. WHO IS MEASURED ---
    fun paused(): Boolean = engine.paused()

    fun measuring(): Boolean = engine.measuring()

    // The engine's name for a file: `jetbrains:<8 hex of the root's hash>:<path in the root>`.
    // The root's address is hashed because it holds the student's account name; the path
    // inside the project is what the student would call the file.
    fun targetOf(file: VirtualFile): Target? {
        if (!file.isValid || file.isDirectory || !file.isInLocalFileSystem || file.fileType.isBinary) return null
        for (project in ProjectManager.getInstance().openProjects) {
            if (project.isDisposed) continue
            val root = ApplicationManager.getApplication().runReadAction(
                Computable { ProjectFileIndex.getInstance(project).getContentRootForFile(file) },
            ) ?: continue
            val relative = VfsUtilCore.getRelativePath(file, root, '/') ?: continue
            if (relative.isEmpty()) continue
            val digest = MessageDigest.getInstance("SHA-1").digest(root.url.toByteArray(StandardCharsets.UTF_8))
            val hash = HexFormat.of().formatHex(digest, 0, 4)
            return Target(
                project, hash, "jetbrains:$hash:$relative", root.name + "/" + relative, relative,
                exclusions.reason(hash, relative),
            )
        }
        return null
    }

    /** The file shown in front in `project`, as the engine knows it — null when none is ours. */
    fun frontTarget(project: Project): Target? {
        if (project.isDisposed) return null
        val editor = FileEditorManager.getInstance(project).selectedTextEditor ?: return null
        val file = FileDocumentManager.getInstance().getFile(editor.document) ?: return null
        return targetOf(file)
    }

    // Whether `document` is the one shown in front, in one of the open projects.
    private fun isFront(document: Document): Boolean {
        for (project in ProjectManager.getInstance().openProjects) {
            if (project.isDisposed) continue
            if (FileEditorManager.getInstance(project).selectedTextEditor?.document === document) return true
        }
        return false
    }

    private fun sensorFor(document: Document): Tracked? {
        sensors[document]?.let { return it }
        val file = FileDocumentManager.getInstance().getFile(document) ?: return null
        val target = targetOf(file) ?: return null
        if (target.excludedBy != null || engine.closed(target.id)) return null
        val tracked = Tracked(Sensor(target.id, target.name, hostOf(document)), target)
        sensors[document] = tracked
        changed()
        return tracked
    }

    private fun hostOf(document: Document): SensorHost = object : SensorHost {
        private val account = measuredFor

        // Read when a block arrives and when a window is sealed; searched or compared in
        // memory by the sensor, never written anywhere, never sent.
        override fun text(): String? = try {
            ApplicationManager.getApplication().runReadAction(Computable { document.text })
        } catch (cancelled: ProcessCanceledException) {
            throw cancelled
        } catch (ignored: RuntimeException) {
            null
        }

        // Whether to send is asked when the window is queued, not when it was sealed: one
        // sealed just before the IDE closed is only written, like those sealed by the closing.
        override fun flushed(item: Sealed) {
            background { engine.enqueue(item, !closing, account) }
        }

        // A Swing timer: it fires on the event thread, where every sensor call is made.
        override fun schedule(delayMs: Int, task: () -> Unit): Any? {
            val timer = javax.swing.Timer(delayMs) { guarded(task) }
            timer.isRepeats = false
            timer.start()
            return timer
        }

        override fun cancel(handle: Any?) {
            (handle as? javax.swing.Timer)?.stop()
        }

        override fun newSession(): String {
            val bytes = ByteArray(SESSION_ID_BYTES)
            random.nextBytes(bytes)
            return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
        }

        override fun monotonic(): Double = frozen ?: monotonicNow()
    }

    private fun monotonicNow(): Double = System.nanoTime() / 1_000_000.0

    // Set while the service is being disposed: windows are then queued, not sent. Written on
    // the event thread, read on the background one.
    @Volatile
    private var closing = false

    // --- 4. EDITOR EVENTS ---
    private fun currentAction(): String = actions.lastOrNull() ?: ""

    // Whether the event being handled is a drop: the platform dispatches one as an event of
    // its own drag-and-drop classes, and the editor runs it as a command of its "DndCommand"
    // group.
    private fun dropping(): Boolean {
        val event = EventQueue.getCurrentEvent()
        if (event != null && event.javaClass.name.contains("DropTarget")) return true
        return CommandProcessor.getInstance().currentCommandGroupId?.toString() == "DndCommand"
    }

    // What is known of the gesture behind a change (see the head of this file). An action whose
    // id says paste is one although no editor paste handler runs under it (`$Paste`,
    // `PasteMultiple`…).
    private fun pastedNow(): Boolean? {
        val action = currentAction()
        if (PasteGate.depth > 0 || action.contains("Paste")) return true
        if (dropping()) return true
        if (CommandProcessor.getInstance().currentCommand != null) return false
        return null
    }

    private fun onDocumentChanged(event: DocumentEvent) {
        val application = ApplicationManager.getApplication()
        if (!application.isDispatchThread || !measuring()) return
        followAccount()
        val document = event.document
        // Not the student writing in the file in front: a file reloaded from disk, a branch
        // switched, a formatter rewriting everything, a refactoring reaching another file, or
        // anything that happens while the IDE is not the application in front. Nothing is
        // counted — the next reading of the text shows how far it moved.
        if (event.isWholeTextReplaced || document.isInBulkUpdate || !application.isActive || !isFront(document)) {
            batches.remove(document)
            sensors[document]?.sensor?.foreign()
            return
        }
        val tracked = sensorFor(document) ?: return
        var batch = batches[document]
        if (batch == null) {
            val undo = UndoManager.getInstance(tracked.target.project)
            val reason = if (undo.isUndoInProgress) "undo" else if (undo.isRedoInProgress) "redo" else ""
            batch = Batch(tracked, System.currentTimeMillis(), monotonicNow(), reason, pastedNow())
            batches[document] = batch
        }
        batch.changes.add(Change(event.newFragment.toString(), event.oldFragment.toString(), event.offset))
        askDelivery()
    }

    private fun onMoved(editor: Editor) {
        if (!ApplicationManager.getApplication().isDispatchThread || !measuring()) return
        val current = EventQueue.getCurrentEvent()
        // While the button is held the selection changes at every pixel: one move, at release.
        if (current is MouseEvent && current.id == MouseEvent.MOUSE_DRAGGED) {
            dragged = editor
            return
        }
        // A move the mouse made is a click; one made by an editor action from the keyboard
        // (`EditorLeft`, `EditorLineEnd`, `EditorUpWithSelection`…) is a keyboard move; any
        // other — go to declaration, find, select all — is a command's.
        val kind = if (current is MouseEvent) "mouse"
        else if (current is KeyEvent && currentAction().startsWith("Editor")) "keyboard"
        else "command"
        noteMove(editor, kind)
    }

    private fun noteMove(editor: Editor, kind: String) {
        if (editor.editorKind != EditorKind.MAIN_EDITOR || !sensors.containsKey(editor.document)) return
        move = Move(editor, kind, System.currentTimeMillis(), monotonicNow())
        askDelivery()
    }

    private fun askDelivery() {
        if (deliveryAsked) return
        deliveryAsked = true
        later { deliver() }
    }

    // One gesture, one event: the IDE reports an edit at three carets as three changes, and a
    // bracket closed with the one typed as two. They are handed to the sensor together, once
    // the IDE has finished with the gesture — the changes first, then where the caret ended.
    private fun deliver() {
        deliveryAsked = false
        val pending = ArrayList(batches.values)
        batches.clear()
        val last = move
        move = null
        try {
            for (batch in pending) {
                frozen = batch.mono
                batch.tracked.sensor.change(batch.changes, batch.reason, batch.wall, batch.pasted)
            }
            if (last != null && !last.editor.isDisposed) {
                val editor = last.editor
                val tracked = sensors[editor.document]
                if (tracked != null && isFront(editor.document)) {
                    val position = editor.caretModel.logicalPosition
                    val offset = editor.caretModel.offset
                    val document = editor.document
                    val atEnd = atEndOfText(document.immutableCharSequence, offset, position.line, document.lineCount)
                    frozen = last.mono
                    tracked.sensor.move(
                        last.kind, editor.selectionModel.hasSelection(), last.wall,
                        Caret(position.line, position.column, offset), atEnd,
                    )
                }
            }
        } finally {
            frozen = null
        }
    }

    private fun onEditorReleased(editor: Editor) {
        val document = editor.document
        val tracked = sensors[document] ?: return
        // The last editor showing this file: the file is closed.
        if (EditorFactory.getInstance().getEditors(document).size > 1) return
        deliver()
        tracked.sensor.flush("close")
        sensors.remove(document)
        changed()
    }

    // The IDE is no longer the application in front: the file that was being written in has
    // been left.
    private fun onDeactivated() {
        deliver()
        for ((document, tracked) in sensors) if (isFront(document)) tracked.sensor.blur()
    }

    // Back: the file in front is what the student returned to; any other was not.
    private fun onActivated() {
        for ((document, tracked) in sensors) {
            if (isFront(document)) tracked.sensor.focus() else tracked.sensor.forgetDeparture()
        }
    }

    private fun flushAll(reason: String, send: Boolean = true) {
        closing = !send
        deliver()
        for (tracked in ArrayList(sensors.values)) tracked.sensor.flush(reason)
        if (WIRE_ENDS.contains(reason)) sensors.clear()
    }

    // --- 5. WHAT THE STUDENT ASKS FOR ---
    fun togglePause(project: Project?) {
        val pause = !paused()
        if (pause) flushAll("pause")
        engine.setPaused(pause)
        notify(project, Messages.t(if (pause) "notify.paused" else "notify.resumed"))
        changed()
    }

    fun sendNow() {
        flushAll("manual")
        background { engine.drain(force = true) }
    }

    /** Excludes the file in front from the measurement, or measures it again. */
    fun toggleExclude(project: Project) {
        val target = frontTarget(project)
        if (target == null) {
            notify(project, Messages.t("notify.excludeNoFile"))
            return
        }
        // Written where `targetOf` reads it, under the target's own root: a file open in two
        // projects that overlap is found through one of them, not always the one in front.
        if (target.excludedBy == null) {
            exclusions.add(target.root, target.relative)
            val editor = FileEditorManager.getInstance(project).selectedTextEditor
            val tracked = if (editor != null) sensors[editor.document] else null
            if (editor != null && tracked != null) {
                deliver()
                tracked.sensor.flush("close")
                sensors.remove(editor.document)
            }
            notify(project, Messages.t("notify.excluded", "name" to target.name))
        } else if (target.excludedBy == target.relative) {
            exclusions.remove(target.root, target.relative)
            notify(project, Messages.t("notify.included", "name" to target.name))
        } else {
            // A pattern covering more than this file is not ours to remove.
            notify(project, Messages.t("notify.excludedByPattern", "name" to target.name, "pattern" to target.excludedBy))
        }
        changed()
    }

    // --- THE STATEMENT OF THE ASSIGNMENT THE FILE IN FRONT ANSWERS ---
    // Read when the student asks, never on its own: the plugin makes no call a student did not
    // cause beyond its measurements. Shown in the tool window, beside the editor and without
    // taking the keyboard from it — the point is to read what is asked while writing it.

    /** Reads the statement of the assignment the file in front answers, and shows it in the tool window. */
    fun showStatement(project: Project) {
        val target = frontTarget(project)
        if (target == null || engine.engineIdOf(target.id) == null) {
            notify(project, Messages.t("statement.none"))
            return
        }
        val account = engine.accountEpoch
        statement = StatementShown(target.id, null, Messages.t("statement.loading"), false)
        changed()
        ToolWindowManager.getInstance(project).getToolWindow(TOOL_WINDOW)?.show()
        background {
            val shown = try {
                val read = engine.readStatement(target.id)
                if (read == null) {
                    StatementShown(target.id, null, Messages.t("statement.none"), false)
                } else {
                    StatementShown(target.id, read.assignmentId, statementPage(read.statement), read.statement.attachments.isNotEmpty())
                }
            } catch (err: HttpError) {
                // Not started yet, or gone; an engine that does not let an agent read it; and
                // everything else, which is a failure and says which.
                val why = when (err.status) {
                    404 -> Messages.t("statement.unavailable")
                    403 -> Messages.t("statement.refused")
                    else -> Messages.t("statement.failed", "message" to errorMessage(err))
                }
                StatementShown(target.id, null, why, false)
            }
            // Another account since it was asked for, or none: what one account may read is
            // not shown to the next.
            statement = if (engine.accountEpoch == account && engine.signedIn()) shown else null
            changed()
        }
    }

    fun hideStatement() {
        statement = null
        changed()
    }

    /** Opens the assignment's page in the student's Certimens space: where its handouts open. */
    fun openAssignment(assignmentId: String) {
        engine.assignmentUrl(assignmentId)?.let { BrowserUtil.browse(it) }
    }

    fun report() {
        val host = ApplicationNamesInfo.getInstance().fullProductName + " " + ApplicationInfo.getInstance().fullVersion
        val os = System.getProperty("os.name") + " " + System.getProperty("os.version")
        BrowserUtil.browse(engine.reportUrl(host, os, paused()))
    }

    // --- 6. PAIRING ---
    // No password is asked for here: the IDE shows a short code, the student confirms it in
    // their Certimens space, and the token arrives by polling (docs/moteur.md).
    fun startPairing(engineUrl: String) {
        pairingError = ""
        changed()
        background {
            try {
                val opened = engine.startPairing(engineUrl)
                pairing?.cancelled = true
                pairing = opened
                changed()
                later { BrowserUtil.browse(opened.verificationUriComplete) }
                schedulePoll(opened)
            } catch (err: HttpError) {
                pairingError = errorMessage(err)
                changed()
            }
        }
    }

    // The next poll of a pairing given up asks for nothing: it only revokes the token it may
    // already hold (`poll`).
    fun cancelPairing() {
        pairing?.cancelled = true
        pairing = null
        changed()
    }

    private fun schedulePoll(current: Pairing) {
        try {
            worker.schedule(Runnable { poll(current) }, pollDelay(current), TimeUnit.MILLISECONDS)
        } catch (ignored: RejectedExecutionException) {
            // the IDE is closing
        }
    }

    private fun poll(current: Pairing) {
        // Cancelled, or replaced by another attempt.
        if (current.cancelled) {
            engine.abandonPairing(current)
            return
        }
        try {
            if (System.currentTimeMillis() >= current.expiresAt) {
                throw HttpError(0, Messages.t("pair.expired"), "device_code_expired")
            }
            if (engine.pollPairing(current) == null) {
                schedulePoll(current)
                return
            }
            // Null when it was cancelled while the engine was answering.
            val account = engine.completePairing(current) ?: return
            pairing = null
            notify(null, Messages.t("notify.pairConnected", "email" to account.email))
            engine.drain()
        } catch (err: HttpError) {
            // The token is there and the engine did not say whose it is: asked again, within the
            // pairing's own validity.
            val expired = err.code == "device_code_expired"
            if (!current.cancelled && current.token != null && !expired && engine.adoptionRetryable(err)) {
                schedulePoll(current)
                return
            }
            engine.abandonPairing(current)
            if (current.cancelled) return
            pairing = null
            pairingError = errorMessage(err)
        } catch (err: Exception) {
            engine.countRuntime(err)
            // Nobody is left to hold a token already handed over.
            engine.abandonPairing(current)
            if (current.cancelled) return
            pairing = null
            pairingError = Messages.t("error.networkError")
        }
        changed()
    }

    /** Signs out. What was being measured is sealed and sent first, while the token lives. */
    fun logout(project: Project?) {
        cancelPairing()
        statement = null
        flushAll("logout")
        background {
            val revoked = engine.logout()
            notify(project, Messages.t(if (revoked) "logout.done" else "logout.doneLocal"))
            changed()
        }
    }

    // --- 7. SAYING THINGS ---
    // The platform reads a notification's content as HTML: what is said goes through escapeHtml.
    fun notify(project: Project?, text: String) {
        later {
            NotificationGroupManager.getInstance().getNotificationGroup(NOTIFICATIONS)
                .createNotification(escapeHtml(text), NotificationType.INFORMATION)
                .notify(if (project != null && !project.isDisposed) project else null)
        }
    }

    // Said once, after an update the IDE installed without saying what changed.
    private fun announceUpdate() {
        later {
            val notification = NotificationGroupManager.getInstance().getNotificationGroup(NOTIFICATIONS)
                .createNotification(escapeHtml(Messages.t("update.installed", "version" to version)), NotificationType.INFORMATION)
            notification.addAction(
                NotificationAction.createSimple(Messages.t("update.notes"), Runnable { BrowserUtil.browse(RELEASE_NOTES_URL) }),
            )
            notification.notify(null)
        }
    }

    companion object {
        // The triggers after which a session is over: the sensors are let go with it.
        private val WIRE_ENDS = setOf("pause", "logout", "deactivate")

        fun getInstance(): CertimensService = ApplicationManager.getApplication().getService(CertimensService::class.java)
    }
}
