// Certimens — JetBrains plugin, the tool window: pairing, the state of the measurement, the
// file in front, the statement of the assignment it answers once the student has asked for it,
// and the few gestures the student has — suspend, send now, exclude, report, sign out. It decides nothing: every button calls the service, and the panel is redrawn from
// what the service and the engine client say.
//
// Plain Swing, rebuilt whole at each change: a dozen components, and no state of its own apart
// from the engine address being typed.

package fr.certimens.jetbrains.ide

import com.intellij.ide.BrowserUtil
import com.intellij.openapi.fileEditor.FileEditorManagerEvent
import com.intellij.openapi.fileEditor.FileEditorManagerListener
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.Messages as Dialogs
import com.intellij.openapi.wm.ToolWindow
import com.intellij.openapi.wm.ToolWindowFactory
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.content.ContentFactory
import com.intellij.util.ui.JBUI
import fr.certimens.jetbrains.core.DEFAULT_ENGINE_URL
import fr.certimens.jetbrains.core.Messages
import java.awt.Component
import java.awt.KeyboardFocusManager
import java.text.DateFormat
import java.util.Date
import java.util.Locale
import javax.swing.BoxLayout
import javax.swing.JButton
import javax.swing.JLabel
import javax.swing.JPanel
import javax.swing.JTextArea
import javax.swing.JTextField
import javax.swing.SwingUtilities

class CertimensToolWindowFactory : ToolWindowFactory, DumbAware {
    override fun createToolWindowContent(project: Project, toolWindow: ToolWindow) {
        val service = CertimensService.getInstance()
        service.start()
        val panel = CertimensPanel(project, service)
        val content = ContentFactory.getInstance().createContent(JBScrollPane(panel), "", false)
        toolWindow.contentManager.addContent(content)
        // Redrawn when the engine client or the service says something changed, and when
        // another file comes to the front. Both subscriptions end with the content.
        service.onChange({ panel.refresh() }, content)
        project.messageBus.connect(content).subscribe(
            FileEditorManagerListener.FILE_EDITOR_MANAGER,
            object : FileEditorManagerListener {
                override fun selectionChanged(event: FileEditorManagerEvent) {
                    panel.refresh()
                }
            },
        )
        panel.refresh()
    }
}

private class CertimensPanel(private val project: Project, private val service: CertimensService) : JPanel() {
    // Kept across redraws: the address being typed must not be lost to one.
    private val engineUrl = JTextField(service.engine.config().engineUrl, 28)

    init {
        layout = BoxLayout(this, BoxLayout.Y_AXIS)
        border = JBUI.Borders.empty(10)
        engineUrl.accessibleContext.accessibleName = Messages.t("login.engineUrl")
        engineUrl.maximumSize = engineUrl.preferredSize
    }

    private fun line(text: String) {
        // A read-only text area rather than a label: it wraps, and a screen reader reads it.
        val area = JTextArea(text)
        area.isEditable = false
        area.lineWrap = true
        area.wrapStyleWord = true
        area.isOpaque = false
        area.border = JBUI.Borders.emptyBottom(8)
        area.alignmentX = Component.LEFT_ALIGNMENT
        add(area)
    }

    private fun button(text: String, tip: String = "", action: () -> Unit) {
        val button = JButton(text)
        if (tip.isNotEmpty()) button.toolTipText = tip
        button.alignmentX = Component.LEFT_ALIGNMENT
        button.addActionListener { action() }
        add(button)
    }

    private fun time(ms: Long): String {
        val locale = Locale.forLanguageTag(Messages.currentLanguage())
        return DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT, locale).format(Date(ms))
    }

    // What a component of this panel says, for the two kinds that can hold the keyboard beside
    // the address field: it is how one is found again after a redraw.
    private fun saidBy(component: Component): String? = when (component) {
        is JButton -> component.text
        is JTextArea -> component.text
        else -> null
    }

    // The panel is rebuilt whole, and a component taken out loses the keyboard: whoever uses
    // the tool window without a mouse would be thrown out of it at each change. The component
    // that had the focus is found again — the address field is the same object, a button or a
    // line is the one of the same kind that says the same thing — and given it back; when it
    // is gone (the state changed under it), the first button takes it.
    fun refresh() {
        if (project.isDisposed) return
        val owner = KeyboardFocusManager.getCurrentKeyboardFocusManager().focusOwner
        val held = if (owner != null && SwingUtilities.isDescendingFrom(owner, this)) owner else null
        val said = if (held != null) saidBy(held) else null
        removeAll()
        if (service.engine.signedIn()) signedIn() else signedOut()
        revalidate()
        repaint()
        if (held == null) return
        val again: Component? = if (held === engineUrl && engineUrl.parent === this) {
            engineUrl
        } else {
            components.firstOrNull { it.javaClass == held.javaClass && said != null && saidBy(it) == said }
                ?: components.firstOrNull { it is JButton }
        }
        again?.requestFocusInWindow()
    }

    private fun signedOut() {
        val pairing = service.pairing
        if (pairing != null) {
            line(Messages.t("pair.code", "code" to pairing.userCode))
            line(Messages.t("pair.waiting"))
            button(Messages.t("pair.open")) { BrowserUtil.browse(pairing.verificationUriComplete) }
            button(Messages.t("pair.cancel")) { service.cancelPairing() }
            return
        }
        line(Messages.t("pair.intro"))
        if (service.pairingError.isNotEmpty()) line(Messages.t("error.prefix", "message" to service.pairingError))
        val label = JLabel(Messages.t("login.engineUrl"))
        label.labelFor = engineUrl
        label.alignmentX = Component.LEFT_ALIGNMENT
        add(label)
        engineUrl.alignmentX = Component.LEFT_ALIGNMENT
        engineUrl.toolTipText = Messages.t("login.engineUrlHelp")
        add(engineUrl)
        line(Messages.t("login.engineUrlHelp"))
        button(Messages.t("pair.submit")) {
            service.startPairing(engineUrl.text.trim().ifEmpty { DEFAULT_ENGINE_URL })
        }
        button(Messages.t("panel.report")) { service.report() }
    }

    private fun signedIn() {
        val engine = service.engine
        val config = engine.config()
        val status = engine.status()
        val pending = engine.pending()
        val paused = service.paused()
        line(Messages.t("account.connected") + " " + config.displayName.ifEmpty { config.email })

        if (engine.exempt()) line(Messages.t("account.exempt"))
        if (paused) line(Messages.t("panel.pausedAlert"))
        engine.tokenExpiryDays()?.let { days ->
            line(if (days <= 1) Messages.t("account.tokenExpiresSoon") else Messages.t("account.tokenExpires", "days" to days))
        }

        // The state of the queue: what waits, since when, and why it waits.
        if (status.state == "auth_error" || status.state == "unconfigured") {
            // Refused by the engine, or gone from the password store: the same gesture either way.
            line(Messages.t("panel.authRefused"))
        } else if (pending > 0) {
            line(Messages.plural(if (paused) "panel.pausedQueued" else "panel.queued", pending))
            val since = engine.oldestWaiting()
            if (since != null) line(Messages.t("sync.waitingSince", "count" to pending, "since" to time(since)))
            if (status.state == "offline" && status.message.isNotEmpty()) {
                line(Messages.t("error.engineUnreachable", "message" to status.message))
            }
            engine.retryAt()?.let { line(Messages.t("sync.retryAt", "time" to time(it))) }
        } else if (status.state == "synced") {
            line(Messages.t("panel.synced"))
        }

        // The file in front.
        val target = service.frontTarget(project)
        if (target == null) {
            line(Messages.t("panel.noFile"))
        } else {
            // The label and the name on lines of their own: no punctuation to get wrong in
            // either language.
            line(Messages.t("panel.openFile"))
            line(target.name)
            if (engine.closed(target.id)) line(Messages.t("panel.closed"))
            else if (target.excludedBy != null) line(Messages.t("panel.excluded"))
            else line(Messages.t(if (engine.engineIdOf(target.id) != null) "panel.linked" else "panel.unlinked"))
        }

        // The statement of the assignment this file answers, once asked for (the command
        // « voir l’énoncé du devoir »): text in a line of this panel, which wraps, scrolls with
        // it and stays beside the editor. A file nobody asked it for shows nothing of it.
        val statement = service.statement
        if (target != null && statement != null && statement.documentId == target.id) {
            line(statement.page)
            val assignmentId = statement.assignmentId
            if (statement.handouts && assignmentId != null) {
                // A handout is named here and opened there: this plugin's way out to the
                // network reads the engine's short JSON answers, not a file.
                line(Messages.t("statement.attachmentsInApp"))
                button(Messages.t("statement.openInApp")) { service.openAssignment(assignmentId) }
            }
            button(Messages.t("statement.hide")) { service.hideStatement() }
        }

        if (paused) button(Messages.t("pause.resume"), Messages.t("pause.resumeTip")) { service.togglePause(project) }
        else button(Messages.t("pause.suspend"), Messages.t("pause.suspendTip")) { service.togglePause(project) }
        if (pending > 0) button(Messages.t("sync.sendNow")) { service.sendNow() }
        if (target != null) {
            button(Messages.t(if (target.excludedBy != null) "panel.include" else "panel.exclude")) { service.toggleExclude(project) }
        }
        button(Messages.t("panel.report")) { service.report() }
        button(Messages.t("account.logout"), Messages.t("account.logoutTip")) {
            // What still waits is lost with the account: said before, never after.
            val waiting = engine.pending()
            val sure = waiting == 0 || Dialogs.showYesNoDialog(
                project, Messages.t("account.logoutPending", "count" to waiting), "Certimens", null,
            ) == Dialogs.YES
            if (sure) service.logout(project)
        }
    }
}
