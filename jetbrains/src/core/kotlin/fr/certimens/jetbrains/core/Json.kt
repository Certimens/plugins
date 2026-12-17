// Certimens — JetBrains plugin: the JSON this agent reads and writes.
//
// The plugin has no runtime dependency beyond the platform and the Kotlin standard library, and
// this core imports neither: the measurement body is a few maps, lists, numbers and strings,
// and the order of its keys is part of the contract (docs/moteur.md, « Le corps de mesure »).
// A writer of forty lines whose output order is the insertion order of a LinkedHashMap states
// that order where it is built, rather than inheriting it from a library's settings.
//
// What is written is never indented. An object is a Map (keys in iteration order), an array a
// List or an IntArray, a number an Int, a Long or a Double — a Double holding a whole value is
// written without a fraction, as the JavaScript agents write it (`92`, not `92.0`).

package fr.certimens.jetbrains.core

class JsonException(message: String) : Exception(message)

object Json {
    fun write(value: Any?): String {
        val out = StringBuilder()
        write(value, out)
        return out.toString()
    }

    private fun write(value: Any?, out: StringBuilder) {
        when (value) {
            null -> out.append("null")
            is String -> quote(value, out)
            is Boolean -> out.append(if (value) "true" else "false")
            is Int -> out.append(value)
            is Long -> out.append(value)
            is Double -> number(value, out)
            is Float -> number(value.toDouble(), out)
            is Map<*, *> -> {
                out.append('{')
                var first = true
                for ((key, item) in value) {
                    if (!first) out.append(',')
                    first = false
                    quote(key.toString(), out)
                    out.append(':')
                    write(item, out)
                }
                out.append('}')
            }
            is Iterable<*> -> {
                out.append('[')
                var first = true
                for (item in value) {
                    if (!first) out.append(',')
                    first = false
                    write(item, out)
                }
                out.append(']')
            }
            is IntArray -> write(value.toList(), out)
            else -> throw JsonException("not a JSON value: " + value.javaClass.name)
        }
    }

    private fun number(value: Double, out: StringBuilder) {
        if (value.isNaN() || value.isInfinite()) out.append("null")
        else if (value == Math.rint(value) && Math.abs(value) < 1e15) out.append(value.toLong())
        else out.append(value)
    }

    private fun quote(text: String, out: StringBuilder) {
        out.append('"')
        for (c in text) {
            when {
                c == '"' -> out.append("\\\"")
                c == '\\' -> out.append("\\\\")
                c == '\n' -> out.append("\\n")
                c == '\r' -> out.append("\\r")
                c == '\t' -> out.append("\\t")
                c < ' ' -> out.append("\\u").append(String.format("%04x", c.code))
                else -> out.append(c)
            }
        }
        out.append('"')
    }

    /**
     * Reads one JSON value. An object is a LinkedHashMap, an array an ArrayList, a number a
     * Long when it is written as a whole one and a Double otherwise. What is read comes from
     * the engine or from a file on disk: nothing in it is trusted, and anything that is not
     * JSON throws.
     */
    fun parse(text: String): Any? {
        val reader = Reader(text)
        val value = reader.value(0)
        reader.blanks()
        if (reader.at < text.length) throw JsonException("trailing characters")
        return value
    }

    // The deepest nesting read: a body of the engine's is three levels deep, and a document
    // nested by the thousand is an attack on the stack, not a document.
    private const val MAX_DEPTH = 64

    private class Reader(val text: String) {
        var at = 0

        fun blanks() {
            while (at < text.length && (text[at] == ' ' || text[at] == '\n' || text[at] == '\r' || text[at] == '\t')) at++
        }

        fun value(depth: Int): Any? {
            if (depth > MAX_DEPTH) throw JsonException("nested too deep")
            blanks()
            if (at >= text.length) throw JsonException("unexpected end")
            val c = text[at]
            return when {
                c == '{' -> obj(depth)
                c == '[' -> array(depth)
                c == '"' -> string()
                c == 't' -> word("true", true)
                c == 'f' -> word("false", false)
                c == 'n' -> word("null", null)
                else -> number()
            }
        }

        private fun word(word: String, value: Any?): Any? {
            if (!text.startsWith(word, at)) throw JsonException("unexpected token")
            at += word.length
            return value
        }

        private fun obj(depth: Int): Any {
            val map = LinkedHashMap<String, Any?>()
            at++
            blanks()
            if (at < text.length && text[at] == '}') {
                at++
                return map
            }
            while (true) {
                blanks()
                if (at >= text.length || text[at] != '"') throw JsonException("a key was expected")
                val key = string()
                blanks()
                if (at >= text.length || text[at] != ':') throw JsonException("':' was expected")
                at++
                map[key] = value(depth + 1)
                blanks()
                if (at >= text.length) throw JsonException("unexpected end")
                val c = text[at++]
                if (c == '}') return map
                if (c != ',') throw JsonException("',' was expected")
            }
        }

        private fun array(depth: Int): Any {
            val list = ArrayList<Any?>()
            at++
            blanks()
            if (at < text.length && text[at] == ']') {
                at++
                return list
            }
            while (true) {
                list.add(value(depth + 1))
                blanks()
                if (at >= text.length) throw JsonException("unexpected end")
                val c = text[at++]
                if (c == ']') return list
                if (c != ',') throw JsonException("',' was expected")
            }
        }

        private fun string(): String {
            val out = StringBuilder()
            at++
            while (true) {
                if (at >= text.length) throw JsonException("unterminated string")
                val c = text[at++]
                if (c == '"') return out.toString()
                if (c != '\\') {
                    out.append(c)
                    continue
                }
                if (at >= text.length) throw JsonException("unterminated escape")
                when (val escaped = text[at++]) {
                    '"', '\\', '/' -> out.append(escaped)
                    'b' -> out.append('\b')
                    'f' -> out.append('\u000C')
                    'n' -> out.append('\n')
                    'r' -> out.append('\r')
                    't' -> out.append('\t')
                    'u' -> {
                        if (at + 4 > text.length) throw JsonException("unterminated escape")
                        val code = text.substring(at, at + 4).toIntOrNull(16) ?: throw JsonException("bad escape")
                        out.append(code.toChar())
                        at += 4
                    }
                    else -> throw JsonException("bad escape")
                }
            }
        }

        private fun number(): Any {
            val start = at
            while (at < text.length && (text[at].isDigit() || text[at] in "+-.eE")) at++
            val literal = text.substring(start, at)
            if (literal.isEmpty()) throw JsonException("unexpected token")
            literal.toLongOrNull()?.let { return it }
            return literal.toDoubleOrNull() ?: throw JsonException("bad number")
        }
    }
}

// --- Reading what was parsed ---
// What comes back from the engine or from the disk is data of an unknown shape: each of these
// answers null rather than throwing when the value is not what was asked for.

@Suppress("UNCHECKED_CAST")
fun Any?.asObject(): Map<String, Any?>? = this as? Map<String, Any?>

fun Any?.asList(): List<Any?>? = this as? List<Any?>

fun Any?.asText(): String? = this as? String

/** A whole number that is not negative — an Int, a Long, or a Double holding one. */
fun Any?.asWhole(): Long? = when (this) {
    is Int -> if (this >= 0) this.toLong() else null
    is Long -> if (this >= 0) this else null
    is Double -> if (this >= 0 && this == Math.rint(this) && this < 9.0e15) this.toLong() else null
    else -> null
}
