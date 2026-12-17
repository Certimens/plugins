// Certimens — JetBrains plugin: the statement of the assignment a file answers — what the
// student is asked to write — as the tool window shows it.
//
// Pure Kotlin, like the rest of this package: a description turned into text, the shape the
// panel is handed and the page it shows, exercised without an IDE (tests/kotlin/…/StatementTest.kt).
//
// The description is **HTML a teacher wrote**, which the engine sanitises — and which is not
// rendered anywhere for all that: the engine's address is the student's to change, and a
// sanitiser somewhere else is no reason to trust markup here. It becomes text.
//
// The converter is the one the four other agents hold in their own language (`rules.js` for the
// extension and the Word add-in, `statement.js` for VS Code, `statement.py` for LibreOffice),
// and the same cases are in the five test suites: a change here is a change to carry to them.

package fr.certimens.jetbrains.core

import java.text.DateFormat
import java.util.Date
import java.util.Locale

// How much of a description is read. Far above what the engine accepts: a bound, not a rule.
const val STATEMENT_MAX_HTML = 200_000

// The longest title or handout name shown, and how many handouts are listed.
const val STATEMENT_MAX_NAME = 300
const val STATEMENT_MAX_ATTACHMENTS = 20

// An identifier as it goes into a path of the engine's API.
private val STATEMENT_ID = Regex("^[A-Za-z0-9_-]{1,64}$")

// The tags that end a paragraph (a blank line), and those that only end a line.
private val STATEMENT_PARAGRAPH = setOf(
    "p", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "ul", "ol", "table", "hr", "section", "article",
    "figure", "dl",
)
private val STATEMENT_LINE = setOf("div", "tr", "dt", "dd", "figcaption", "header", "footer")

// What a browser never shows of a document: dropped with everything it holds.
private val STATEMENT_HIDDEN = setOf("script", "style", "head", "title", "template")
private val STATEMENT_TAG = Regex("(/?)([a-zA-Z][a-zA-Z0-9]*)")
private val STATEMENT_HREF = Regex("""\shref\s*=\s*(?:"([^"]*)"|'([^']*)')""", RegexOption.IGNORE_CASE)
private val STATEMENT_HTTP = Regex("^https?://", RegexOption.IGNORE_CASE)
private val STATEMENT_ENTITY = Regex("&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos|nbsp));")
private val STATEMENT_NAMED = mapOf("amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "apos" to "'", "nbsp" to "\u00a0")

// The white space of HTML, which is not Unicode's: a no-break space is a character of the text.
private val STATEMENT_SPACES = Regex("""[ \t\n\r\u000B\f]+""")

// Control characters, and the marks that reverse the direction of a line: they say nothing to a
// reader, and some rewrite what is read.
private val STATEMENT_UNSEEN = Regex("""[\p{Cc}\u202a-\u202e\u2066-\u2069]""")
private val STATEMENT_BLANK_LINES = Regex("\n{3,}")

fun validStatementId(value: Any?): Boolean = value is String && STATEMENT_ID.matches(value)

/**
 * A description as text.
 *
 * Paragraphs, headings and lists are set apart by a blank line, `<br>` and the other blocks by a
 * line break, a list item is a line that starts with a dash, a table cell ends with a tab; a
 * link keeps its address in brackets when its label does not already say it; every other tag is
 * dropped and its text kept; what a browser would not display (a script, a style) goes with its
 * content. Entities are decoded last, and once: `&lt;b&gt;` reads `<b>`, as text.
 *
 * A block asks for line breaks and the next text writes them: two blocks that end and one that
 * opens are still one blank line, and an item an editor wrapped in a paragraph is still one line.
 *
 * One pass, and no expression that could be made to rescan: the input is a server's.
 */
fun statementText(html: Any?): String {
    if (html !is String) return ""
    val source = STATEMENT_SPACES.replace(html.take(STATEMENT_MAX_HTML), " ")
    val out = StringBuilder()
    // The line breaks owed before the next text, whether that text opens a list item, how many
    // list items are open (inside one, a paragraph is a line), the tag whose content is being
    // dropped, and the link being read: its address, and where its label starts in `out`.
    var breaks = 0
    var bullet = false
    var items = 0
    var hidden = ""
    var link: String? = null
    var linkAt = 0

    fun text(piece: String) {
        if (hidden.isNotEmpty() || piece.isEmpty()) return
        // Collapsed above: a piece of HTML white space is spaces and nothing else.
        if (piece.all { it == ' ' }) {
            if (breaks == 0) out.append(piece)
            return
        }
        if (out.isNotEmpty()) repeat(breaks) { out.append('\n') }
        if (bullet) out.append("- ")
        breaks = 0
        bullet = false
        out.append(piece)
    }

    var at = 0
    var close = -1
    while (true) {
        val opening = source.indexOf('<', at)
        if (opening == -1) break
        if (close < opening) close = source.indexOf('>', opening + 1)
        // Nothing can close a tag any more: what is left is text.
        if (close == -1) break
        val tag = STATEMENT_TAG.matchAt(source, opening + 1)
        if (tag == null && source[opening + 1] != '!') {
            // A `<` that opens nothing is a character.
            text(source.substring(at, opening + 1))
            at = opening + 1
            continue
        }
        text(source.substring(at, opening))
        at = close + 1
        if (tag == null) continue // a comment, a doctype
        val closing = tag.groupValues[1] == "/"
        val name = tag.groupValues[2].lowercase()
        if (hidden.isNotEmpty()) {
            if (closing && name == hidden) hidden = ""
        } else if (name in STATEMENT_HIDDEN) {
            if (!closing) hidden = name
        } else if (name == "br") {
            out.append('\n')
        } else if (name == "li") {
            items = maxOf(0, items + if (closing) -1 else 1)
            breaks = maxOf(breaks, 1)
            bullet = !closing
        } else if (name == "td" || name == "th") {
            if (closing) out.append('\t')
        } else if (name in STATEMENT_PARAGRAPH) {
            breaks = maxOf(breaks, if (items > 0) 1 else 2)
        } else if (name in STATEMENT_LINE) {
            breaks = maxOf(breaks, 1)
        } else if (name == "a") {
            if (closing) {
                val address = link
                if (address != null && out.indexOf(address, linkAt) == -1) out.append(" (").append(address).append(')')
                link = null
            } else {
                val href = STATEMENT_HREF.find(source.substring(opening, close))
                val address = (href?.groups?.get(1)?.value ?: href?.groups?.get(2)?.value ?: "").trim()
                link = if (STATEMENT_HTTP.containsMatchIn(address)) address else null
                linkAt = out.length
            }
        }
    }
    text(source.substring(at))
    val decoded = STATEMENT_ENTITY.replace(out) { found ->
        val named = found.groupValues[3]
        if (named.isNotEmpty()) {
            STATEMENT_NAMED.getValue(named)
        } else {
            val decimal = found.groupValues[1]
            val point = if (decimal.isNotEmpty()) decimal.toInt() else found.groupValues[2].toInt(16)
            if (point in 1..0x10FFFF && point !in 0xD800..0xDFFF) String(Character.toChars(point)) else found.value
        }
    }
    val seen = STATEMENT_UNSEEN.replace(decoded) { found -> if (found.value == "\n" || found.value == "\t") found.value else "" }
    val lines = seen.split('\n').joinToString("\n") { it.trim(' ', '\t', '\u00a0') }
    return STATEMENT_BLANK_LINES.replace(lines, "\n\n").trim('\n')
}

/** A name the engine gave, as one line of bounded length. */
fun statementName(value: Any?): String {
    if (value !is String) return ""
    return STATEMENT_UNSEEN.replace(value, " ").trim().take(STATEMENT_MAX_NAME)
}

/** A handout of an assignment: what names it in a path, what the student reads, and its size when the engine gave one. */
class Handout(val id: String, val name: String, val size: Long?)

/**
 * What the tool window shows of an assignment. `waiting`: a timed exam the teacher has not
 * started — the engine then gives neither the description nor the handouts, and the panel says
 * so rather than showing an empty statement. `deadline` is in milliseconds, or null.
 */
class Statement(
    val title: String,
    val deadline: Long?,
    val examMinutes: Long?,
    val waiting: Boolean,
    val text: String,
    val attachments: List<Handout>,
    // The writing tools the teacher allowed for an exam (`examTools`).
    val examTools: List<String> = EXAM_DEFAULT_TOOLS,
)

/**
 * A statement from the engine's two answers — `GET /api/assignments/:id` and the list of its
 * handouts. Every field is checked for shape and none is passed on as it came.
 */
fun statementOf(assignment: Any?, attachments: Any?): Statement {
    val a = assignment.asObject() ?: emptyMap()
    val listed = ArrayList<Handout>()
    for (entry in attachments.asList() ?: emptyList()) {
        if (listed.size == STATEMENT_MAX_ATTACHMENTS) break
        val own = entry.asObject() ?: continue
        val id = own["id"].asText()?.takeIf { validStatementId(it) } ?: continue
        val name = statementName(own["name"]).ifEmpty { null } ?: continue
        listed.add(Handout(id, name, own["size"].asWhole()))
    }
    return Statement(
        statementName(a["title"]),
        instantOf(a["deadline"]),
        a["exam_minutes"].asWhole()?.takeIf { it > 0 },
        a["exam_waiting"] == true,
        statementText(a["description"]),
        listed,
        examTools(assignment),
    )
}

// --- WHERE AN EXAM IS WRITTEN ---
// A teacher chooses the writing tools an exam may be written with (`exam.agents` of the
// assignment, in the engine's words for them). An exam whose rules were never set is written in
// the Certimens editor alone — what the engine itself reads then. A copy written with a tool
// that is not on the list is flagged on its report, so the student is told before, not after.
private val EXAM_KINDS = listOf("webapp", "browser", "word", "libreoffice", "vscode", "jetbrains")
val EXAM_DEFAULT_TOOLS = listOf("webapp")

/**
 * The tools an exam may be written with, in a fixed order, from whatever the engine answered:
 * the kinds this agent knows of the list, and the editor alone when there is no list to read.
 */
fun examTools(assignment: Any?): List<String> {
    val agents = assignment.asObject()?.get("exam").asObject()?.get("agents").asList() ?: return EXAM_DEFAULT_TOOLS
    return EXAM_KINDS.filter { it in agents }.ifEmpty { EXAM_DEFAULT_TOOLS }
}

/** Whether the teacher allowed this IDE for the exam. */
fun examHere(tools: List<String>): Boolean = AGENT_KIND in tools

/**
 * What a student is told of an exam before writing it in the IDE: that it can be written here
 * and what is measured of it, or where it must be written and that writing here will be flagged.
 */
fun examNotice(tools: List<String>): String = when {
    examHere(tools) -> Messages.t("exam.here")
    tools == EXAM_DEFAULT_TOOLS -> Messages.t("exam.elsewhere")
    // The names the Certimens space gives these tools (`tool.webapp`, `tool.browser`, `tool.word`,
    // `tool.libreoffice`, `tool.vscode`, `tool.jetbrains`).
    else -> Messages.t("exam.elsewhereTools", "tools" to tools.joinToString(", ") { Messages.t("tool.$it") })
}

private fun statementLocale(): Locale = Locale.forLanguageTag(Messages.currentLanguage())

/** A size in the units the Certimens space uses: "1,5 Mio". */
fun formatSize(size: Long): String {
    // Written in the interface's language: "1,5" in French, "1.5" in English.
    fun number(value: Double, digits: Int): String {
        val text = String.format(Locale.ROOT, "%." + digits + "f", value)
        val short = if (digits > 0) text.trimEnd('0').trimEnd('.') else text
        return if (Messages.currentLanguage() == "fr") short.replace('.', ',') else short
    }
    return when {
        size < 1024 -> Messages.t("size.b", "n" to number(size.toDouble(), 0))
        size < 1024 * 1024 -> Messages.t("size.kib", "n" to number(size / 1024.0, 0))
        else -> Messages.t("size.mib", "n" to number(size / (1024.0 * 1024.0), 1))
    }
}

/** One handout, as a line: its name, and its size when the engine gave one. */
fun attachmentLabel(attachment: Handout): String =
    if (attachment.size == null) attachment.name
    else Messages.t("statement.attachment", "name" to attachment.name, "size" to formatSize(attachment.size))

/**
 * The statement as the tool window shows it, in text: the title, what kind of work it is and
 * when it is due, the description, then the handouts by name and size — never an empty page: an
 * exam that has not started says so, and so does an assignment with nothing written.
 */
fun statementPage(statement: Statement): String {
    val facts = ArrayList<String>()
    if (statement.examMinutes != null) facts.add(Messages.t("statement.exam", "minutes" to statement.examMinutes))
    if (statement.deadline != null) {
        val due = DateFormat.getDateTimeInstance(DateFormat.LONG, DateFormat.SHORT, statementLocale()).format(Date(statement.deadline))
        facts.add(Messages.t("statement.deadline", "date" to due))
    }
    val heading = ArrayList<String>()
    heading.add(statement.title.ifEmpty { Messages.t("statement.title") })
    if (facts.isNotEmpty()) heading.add(facts.joinToString(" · "))
    val exam = if (statement.examMinutes != null) examNotice(statement.examTools) else ""
    val notice = when {
        statement.waiting -> Messages.t("statement.waiting")
        statement.text.isEmpty() && statement.attachments.isEmpty() -> Messages.t("statement.empty")
        else -> ""
    }
    val attachments = if (statement.attachments.isEmpty()) "" else
        (listOf(Messages.t("statement.attachments")) + statement.attachments.map { "- " + attachmentLabel(it) }).joinToString("\n")
    return listOf(heading.joinToString("\n"), exam, notice, statement.text, attachments).filter { it.isNotEmpty() }.joinToString("\n\n")
}
