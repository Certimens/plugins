// Certimens — JetBrains plugin, the build. Exact versions everywhere, as in every agent.
//
// What ships is src/ide (the thin layer on the IntelliJ Platform) and `:core` (the measurement
// and the engine client, pure Kotlin), with LICENSE and NOTICE. No runtime dependency beyond
// the platform and the Kotlin standard library the platform provides.
//
// The version comes from the git tag `jetbrains-vX.Y.Z` — RELEASE in the environment when a
// release is being built, else the last such tag reachable — and is never written by hand.
// A checkout with no tag builds 0.0.0, the number every agent falls back on. Unlike the other
// agents' builds, a build between two tags does not carry its commit: it bears the last tag's
// version as it is.

plugins {
    id("org.jetbrains.kotlin.jvm") version "2.0.21"
    id("org.jetbrains.intellij.platform") version "2.20.1"
}

val tagPattern = Regex("^jetbrains-v(\\d+\\.\\d+\\.\\d+)$")

fun lastTag(): String = runCatching {
    providers.exec {
        commandLine("git", "describe", "--tags", "--abbrev=0", "--match", "jetbrains-v*")
        isIgnoreExitValue = true
    }.standardOutput.asText.get().trim()
}.getOrDefault("")

// RELEASE is this agent's tag, or the bare version (`v1.5.0`, `1.5.0`) as the other agents'
// builds accept it. Anything else — another agent's tag included — is an error, never a
// version: a build must not be published under a number nobody tagged.
val releasePattern = Regex("^(?:jetbrains-)?v?(\\d+\\.\\d+\\.\\d+)$")
val release = providers.environmentVariable("RELEASE").orNull?.takeIf { it.isNotBlank() }
if (release != null && !releasePattern.matches(release)) {
    throw GradleException("RELEASE must be jetbrains-vX.Y.Z (or X.Y.Z), not '$release'")
}
version = (if (release != null) releasePattern.find(release) else tagPattern.find(lastTag()))
    ?.groupValues?.get(1) ?: "0.0.0"

repositories {
    mavenCentral()
    intellijPlatform {
        defaultRepositories()
    }
}

dependencies {
    implementation(project(":core"))
    intellijPlatform {
        // The oldest IDE the plugin declares (since-build 242): what is compiled against is
        // what the student whose IDE has not moved runs.
        intellijIdeaCommunity("2024.2.5")
    }
}

kotlin {
    jvmToolchain(21)
    compilerOptions {
        // The language level of the Kotlin the 2024.2 platform bundles.
        apiVersion.set(org.jetbrains.kotlin.gradle.dsl.KotlinVersion.KOTLIN_1_9)
        languageVersion.set(org.jetbrains.kotlin.gradle.dsl.KotlinVersion.KOTLIN_1_9)
    }
    sourceSets {
        main {
            kotlin.srcDir("src/ide/kotlin")
            resources.srcDir("src/ide/resources")
        }
    }
}

intellijPlatform {
    // No settings page to index, and no @NotNull instrumentation: the plugin is Kotlin.
    buildSearchableOptions = false
    instrumentCode = false

    pluginConfiguration {
        version = project.version.toString()
        ideaVersion {
            sinceBuild = "242"
            // Open-ended: the APIs used are the long-stable ones (docs/extension-jetbrains.md).
            untilBuild = provider { null }
        }
    }

    // Both read from the environment, in the release job alone (docs/publication.md).
    signing {
        certificateChain = providers.environmentVariable("JETBRAINS_CERTIFICATE_CHAIN")
        privateKey = providers.environmentVariable("JETBRAINS_PRIVATE_KEY")
        password = providers.environmentVariable("JETBRAINS_PRIVATE_KEY_PASSWORD")
    }
    publishing {
        token = providers.environmentVariable("JETBRAINS_MARKETPLACE_TOKEN")
    }

    pluginVerification {
        ides {
            recommended()
        }
    }
}

// The package carries the licence and the notice, like every agent's (they are links to the
// root's, followed here).
tasks.named<org.gradle.api.tasks.Copy>("processResources") {
    from(layout.projectDirectory.file("LICENSE"))
    from(layout.projectDirectory.file("NOTICE"))
}
