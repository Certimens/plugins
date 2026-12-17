// Certimens — JetBrains plugin: what starts it, and its five commands (plugin.xml names them;
// their titles come from the resource bundle, `action.<id>.text`).

package fr.certimens.jetbrains.ide

import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import com.intellij.openapi.startup.ProjectActivity

/** Runs once a project is open: the first one starts the measurement for the whole IDE. */
class Startup : ProjectActivity {
    override suspend fun execute(project: Project) {
        CertimensService.getInstance().start()
    }
}

// The five commands are always available: none has a state to compute before it is shown.
abstract class CertimensAction : AnAction(), DumbAware {
    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.BGT
}

class TogglePauseAction : CertimensAction() {
    override fun actionPerformed(event: AnActionEvent) {
        CertimensService.getInstance().togglePause(event.project)
    }
}

class SendNowAction : CertimensAction() {
    override fun actionPerformed(event: AnActionEvent) {
        CertimensService.getInstance().sendNow()
    }
}

class ToggleExcludeAction : CertimensAction() {
    override fun actionPerformed(event: AnActionEvent) {
        val project = event.project ?: return
        CertimensService.getInstance().toggleExclude(project)
    }
}

/** Reads the statement of the assignment the file in front answers, into the tool window. */
class ShowStatementAction : CertimensAction() {
    override fun actionPerformed(event: AnActionEvent) {
        val project = event.project ?: return
        CertimensService.getInstance().showStatement(project)
    }
}

class ReportAction : CertimensAction() {
    override fun actionPerformed(event: AnActionEvent) {
        CertimensService.getInstance().report()
    }
}
