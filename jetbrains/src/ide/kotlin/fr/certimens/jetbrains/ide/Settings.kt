// Certimens — JetBrains plugin: which files of a project are left out of the measurement.
//
// Kept per project, in the workspace file (`.idea/workspace.xml`), which the IDE never offers
// to commit: an exclusion is the student's own, on this machine. Nothing here is a credential.

package fr.certimens.jetbrains.ide

import com.intellij.openapi.components.PersistentStateComponent
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.State
import com.intellij.openapi.components.Storage
import com.intellij.openapi.components.StoragePathMacros
import com.intellij.openapi.project.Project
import fr.certimens.jetbrains.core.DEFAULT_EXCLUDE

@Service(Service.Level.PROJECT)
@State(name = "CertimensSettings", storages = [Storage(StoragePathMacros.WORKSPACE_FILE)])
class ProjectSettings : PersistentStateComponent<ProjectSettings.Kept> {
    /** Patterns of project-relative paths: `*`, `?`, and `**` for any number of folders. */
    class Kept {
        @JvmField
        var exclude: MutableList<String> = ArrayList(DEFAULT_EXCLUDE)
    }

    private var kept = Kept()

    override fun getState(): Kept = kept

    override fun loadState(state: Kept) {
        kept = state
    }

    fun patterns(): List<String> = kept.exclude

    fun add(pattern: String) {
        if (pattern !in kept.exclude) kept.exclude.add(pattern)
    }

    fun remove(pattern: String) {
        kept.exclude.remove(pattern)
    }

    companion object {
        fun of(project: Project): ProjectSettings = project.getService(ProjectSettings::class.java)
    }
}
