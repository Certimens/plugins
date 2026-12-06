// Certimens — JetBrains plugin, the core: the sensor, the engine client, the queue and the
// texts. Plain Kotlin on the JDK — no IntelliJ Platform on its classpath, which is what the
// build proves and what lets its tests (../tests/kotlin) run without an IDE.
//
// This folder holds the build file alone: the sources are ../src/core, with what ships.

plugins {
    id("org.jetbrains.kotlin.jvm")
}

repositories {
    mavenCentral()
}

dependencies {
    // The IDE provides the standard library at run time.
    compileOnly(kotlin("stdlib"))
    testImplementation(kotlin("stdlib"))
    testImplementation("org.junit.jupiter:junit-jupiter:5.10.2")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher:1.10.2")
}

kotlin {
    jvmToolchain(21)
    compilerOptions {
        apiVersion.set(org.jetbrains.kotlin.gradle.dsl.KotlinVersion.KOTLIN_1_9)
        languageVersion.set(org.jetbrains.kotlin.gradle.dsl.KotlinVersion.KOTLIN_1_9)
    }
    sourceSets {
        main {
            kotlin.srcDir("../src/core/kotlin")
            resources.srcDir("../src/core/resources")
        }
        test {
            kotlin.srcDir("../tests/kotlin")
            resources.srcDir("../tests/fixtures")
        }
    }
}

tasks.test {
    useJUnitPlatform()
}
