// Certimens — JetBrains plugin: which files are measured, and where a text ends.
//
// Pure Kotlin, like the rest of this package: the host (src/ide) asks, with a path it has
// already made relative to the project.

package fr.certimens.jetbrains.core

// What is not the student's writing in a project, by default: dependencies, build output,
// generated files. The same list as the VS Code extension's `certimens.exclude` default, plus
// the two folders an IDE of this family writes on its own.
val DEFAULT_EXCLUDE = listOf(
    "**/node_modules/**", "**/.git/**", "**/dist/**", "**/build/**", "**/out/**", "**/target/**",
    "**/vendor/**", "**/.venv/**", "**/__pycache__/**", "**/*.min.*", "**/*.lock", "**/*-lock.json",
    "**/.idea/**", "**/.gradle/**",
)

// How many lines from the last one a caret may be and still be asked about: a file ends on a
// line break more often than not, and sometimes on two.
private const val END_LINES = 3

/**
 * Whether nothing but blank space follows the caret — the end of the text, as a writer means
 * it. Only asked near the bottom, so what is read is a few characters and never the file.
 */
fun atEndOfText(text: CharSequence, offset: Int, line: Int, lineCount: Int): Boolean {
    if (lineCount - 1 - line > END_LINES) return false
    for (i in Math.max(offset, 0) until text.length) if (!isSpace(text[i])) return false
    return true
}

// Within one segment: '*' matches any run of characters, '?' exactly one, and neither crosses
// a separator. Greedy with a single backtrack point, which is what keeps the cost proportional
// to the pattern and the path rather than to what the pattern contains.
private fun matchSegment(pattern: String, text: String): Boolean {
    var p = 0
    var t = 0
    var star = -1
    var resume = 0
    while (t < text.length) {
        if (p < pattern.length && (pattern[p] == '?' || (pattern[p] != '*' && pattern[p] == text[t]))) {
            p++
            t++
        } else if (p < pattern.length && pattern[p] == '*') {
            star = p++
            resume = t
        } else if (star >= 0) {
            p = star + 1
            t = ++resume
        } else {
            return false
        }
    }
    while (p < pattern.length && pattern[p] == '*') p++
    return p == pattern.length
}

// A '**' standing alone as a segment matches any number of segments, including none; every
// other segment matches exactly one. Same single-backtrack shape, one level up.
private fun matchSegments(patterns: List<String>, segments: List<String>): Boolean {
    var p = 0
    var s = 0
    var star = -1
    var resume = 0
    while (s < segments.size) {
        if (p < patterns.size && patterns[p] == "**") {
            star = p++
            resume = s
        } else if (p < patterns.size && matchSegment(patterns[p], segments[s])) {
            p++
            s++
        } else if (star >= 0) {
            p = star + 1
            s = ++resume
        } else {
            return false
        }
    }
    while (p < patterns.size && patterns[p] == "**") p++
    return p == patterns.size
}

/**
 * Whether a project-relative path matches an exclusion pattern. Matched segment by segment,
 * never through a regular expression, which can be made to backtrack without bound on the IDE's
 * event thread.
 */
fun matchesPattern(pattern: String, relativePath: String): Boolean =
    matchSegments(pattern.split('/'), relativePath.replace('\\', '/').split('/'))

/** The first pattern that excludes `relativePath`, or null when none does. */
fun excludedBy(patterns: List<String>, relativePath: String): String? =
    patterns.firstOrNull { it.isNotEmpty() && matchesPattern(it, relativePath) }

/**
 * The files the student left out by name, kept in the agent's own state file — never in the
 * project's folder, whose files come with the project: a list shipped in `.idea/` would leave a
 * student's work unmeasured without a word. Listed per content root, under the same hash as the
 * documents' ids, as exact paths: a `*` in a file's name is not a pattern.
 */
class Exclusions(private val store: Store) {
    private fun all(): LinkedHashMap<String, Any?> = LinkedHashMap(store.get("excluded").asObject() ?: emptyMap())

    private fun of(root: String): List<String> = all()[root].asList()?.filterIsInstance<String>() ?: emptyList()

    /** What excludes this path: the path itself when the student did, a shipped pattern, or null. */
    fun reason(root: String, relativePath: String): String? =
        if (relativePath in of(root)) relativePath else excludedBy(DEFAULT_EXCLUDE, relativePath)

    fun add(root: String, relativePath: String) {
        if (relativePath !in of(root)) save(root, of(root) + relativePath)
    }

    fun remove(root: String, relativePath: String) = save(root, of(root) - relativePath)

    private fun save(root: String, paths: List<String>) {
        val kept = all()
        if (paths.isEmpty()) kept.remove(root) else kept[root] = paths
        store.set("excluded", if (kept.isEmpty()) null else kept)
    }
}
