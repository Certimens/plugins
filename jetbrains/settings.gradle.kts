// Certimens — JetBrains plugin. Two projects, so that the measurement core is compiled and
// tested as plain Kotlin, without the IDE: `:core` (src/core, tests/) knows nothing of the
// IntelliJ Platform; the root project (src/ide) is the plugin and depends on it.

rootProject.name = "certimens-jetbrains"

include(":core")
