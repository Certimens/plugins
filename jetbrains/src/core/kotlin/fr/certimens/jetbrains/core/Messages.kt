// Certimens — JetBrains plugin, interface languages (the counterpart of vscode/src/i18n.js).
//
// Two languages and one rule, the engine's own: a tag starting with "en" gives English,
// everything else French. French is the default because the product is sold to French higher
// education — an unknown locale lands there rather than in a language the student's school
// does not use.
//
// Where the language comes from, in order: the Certimens account (the student sets it once in
// their space and it arrives with the login), then the IDE's own display language, then
// French. The keys match the other agents' dictionaries wherever the sentence is the same one.
//
// The texts live in two property files, read as UTF-8: `messages/CertimensBundle.properties`
// (French, the fallback) and `messages/CertimensBundle_en.properties`. They are read here, by
// name, rather than through the platform's bundle lookup: that lookup follows the IDE's
// language, and the account's comes first. What `plugin.xml` declares — the names of the
// actions — is translated by the IDE instead, from the same two files: those strings are read
// before any code of ours runs.

package fr.certimens.jetbrains.core

import java.io.InputStreamReader
import java.nio.charset.StandardCharsets
import java.util.Properties

const val DEFAULT_LANGUAGE = "fr"
private const val BUNDLE = "/messages/CertimensBundle"
private val PLACEHOLDER = Regex("""\{(\w+)\}""")

object Messages {
    @Volatile
    private var language = DEFAULT_LANGUAGE
    private val dictionaries = HashMap<String, Map<String, String>>()

    fun normalizeLanguage(tag: String?): String =
        if ((tag ?: "").lowercase().startsWith("en")) "en" else DEFAULT_LANGUAGE

    fun setLanguage(account: String?, host: String?): String {
        val tag = if (!account.isNullOrEmpty()) account else if (!host.isNullOrEmpty()) host else DEFAULT_LANGUAGE
        language = normalizeLanguage(tag)
        return language
    }

    fun currentLanguage(): String = language

    /** The dictionary of one language, as its property file holds it. */
    @Synchronized
    fun dictionary(lang: String): Map<String, String> = dictionaries.getOrPut(lang) {
        val suffix = if (lang == DEFAULT_LANGUAGE) "" else "_$lang"
        val loaded = HashMap<String, String>()
        val stream = Messages::class.java.getResourceAsStream("$BUNDLE$suffix.properties")
        if (stream != null) {
            InputStreamReader(stream, StandardCharsets.UTF_8).use { reader ->
                val properties = Properties()
                properties.load(reader)
                for (name in properties.stringPropertyNames()) loaded[name] = properties.getProperty(name)
            }
        }
        loaded
    }

    /**
     * `t("panel.queued", "count" to 3)` — placeholders are `{name}`. An unknown key returns
     * itself rather than an empty string: a missing translation must be visible, not silent.
     */
    fun t(key: String, vararg vars: Pair<String, Any?>): String {
        val text = dictionary(language)[key] ?: dictionary(DEFAULT_LANGUAGE)[key] ?: key
        if (vars.isEmpty()) return text
        val values = vars.toMap()
        return PLACEHOLDER.replace(text) { match ->
            val name = match.groupValues[1]
            if (values.containsKey(name)) values[name].toString() else match.value
        }
    }

    // French and English agree on where the plural starts: a count of 0 or 1 takes the
    // singular key, anything else the "…Plural" one.
    fun plural(key: String, count: Int, vararg vars: Pair<String, Any?>): String =
        t(if (count > 1) key + "Plural" else key, "count" to count, *vars)
}

/**
 * A text as an IDE notification must be given it: the platform reads its content as HTML, and
 * ours holds file names of the project and an address the engine sent. The whole sentence is
 * escaped, at the one place that shows it: the dictionaries hold no markup.
 */
fun escapeHtml(text: String): String = text
    .replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    .replace("\"", "&quot;").replace("'", "&#39;")
