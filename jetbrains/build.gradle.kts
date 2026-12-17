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
    id("org.jetbrains.kotlin.jvm") version "2.5.0"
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
        // The oldest IDE the plugin declares (since-build 253): what is compiled against is
        // what the student whose IDE has not moved runs. From 2025.3 on, IntelliJ IDEA is one
        // distribution (no more Community edition), hence `intellijIdea`.
        intellijIdea("2025.3.6.3")
    }
}

kotlin {
    jvmToolchain(21)
    compilerOptions {
        // The level of the Kotlin standard library the 2025.3 platform bundles (2.2.20): the
        // plugin runs on the IDE's stdlib, so it must not call an API newer than the oldest
        // IDE's. Kotlin 2.5 still accepts 2.2, with a deprecation warning: the next Kotlin will
        // not, and raising it means raising since-build with it (docs/extension-jetbrains.md).
        apiVersion.set(org.jetbrains.kotlin.gradle.dsl.KotlinVersion.KOTLIN_2_2)
        languageVersion.set(org.jetbrains.kotlin.gradle.dsl.KotlinVersion.KOTLIN_2_2)
        // The platform's Kotlin interfaces (ToolWindowFactory…) carry real default methods. The
        // default mode, `enable`, still writes into each implementing class a bridge for every
        // inherited default — deprecated ones included (isApplicable, isDoNotActivateOnStart),
        // which the plugin verifier then counts as our use of them. Nothing compiles against
        // this plugin's classes, so the compatibility those bridges buy is owed to nobody.
        jvmDefault.set(org.jetbrains.kotlin.gradle.dsl.JvmDefaultMode.NO_COMPATIBILITY)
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
            sinceBuild = "253"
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

    // The verifier checks the bytecode of the package against an IDE's: an API missing,
    // internal, or deprecated for removal. By default against one IDE, the one compiled
    // against (`current()`, the declared minimum above): it is already in Gradle's cache, so
    // nothing more is downloaded and the CI can afford it. `-PverifyRecommended` checks the
    // IDEs JetBrains recommends for since-build/until-build instead — several IDEs of over a
    // gigabyte each, downloaded (docs/extension-jetbrains.md).
    pluginVerification {
        ides {
            if (providers.gradleProperty("verifyRecommended").isPresent) recommended() else current()
        }
    }
}

// The package carries the licence and the notice, like every agent's (they are links to the
// root's, followed here).
tasks.named<org.gradle.api.tasks.Copy>("processResources") {
    from(layout.projectDirectory.file("LICENSE"))
    from(layout.projectDirectory.file("NOTICE"))
}
