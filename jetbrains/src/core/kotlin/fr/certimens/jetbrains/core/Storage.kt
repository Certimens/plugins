// Certimens — JetBrains plugin: what the engine client keeps on disk, and how.
//
// Three things, and the token is none of them (it lives in the IDE's password store, see
// src/ide): a small state file — the account's configuration, which engine document each file
// feeds, the counters the agent keeps about itself — and the offline queue, kept in two files
// of its own so that a window sealed never costs more than the line it appends.
//
//   state.json   one JSON object, rewritten whole (it is small) through a temporary file;
//   queue.jsonl  one window per line, JSON, each line ended by "\n" — only ever appended to,
//                except when it is compacted (see `rewrite`);
//   queue.sent   how many lines at its head have already left, as a decimal number.
//
// **Stopped between any two writes, the queue may send a window again, never skip one.** The
// engine takes a window it already holds for the resend it is; a window skipped is a window
// lost. Every order below follows from that — it is the VS Code extension's queue file, rule
// for rule (vscode/src/queue-file.js).
//
// One IDE process is the only writer of these files (the engine client calls every method
// under its own lock), so they need no lock of their own.
//
// None holds a credential, and all three name the student's files or account: where the file
// system knows owners (POSIX), the folder is created 0700 and every file 0600, by the call that
// creates them — not by a change of mode after the first write. Elsewhere the folder inherits
// the rights of the IDE's configuration folder.

package fr.certimens.jetbrains.core

import java.io.IOException
import java.nio.charset.StandardCharsets
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import java.nio.file.NoSuchFileException
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.nio.file.attribute.PosixFilePermission
import java.nio.file.attribute.PosixFilePermissions

/** A persisted key/value map: JSON values in, the same values out. Reads are synchronous. */
interface Store {
    fun get(key: String): Any?

    /** `null` removes the key. */
    fun set(key: String, value: Any?)
}

/**
 * Where the API token lives: the IDE's password store, never a file of ours. `name` is the entry
 * — the client draws one per token (`Engine`), because the store may be common to several IDEs.
 */
interface Secrets {
    fun get(name: String): String?

    fun set(name: String, token: String)

    fun delete(name: String)
}

/**
 * Where the windows waiting for the engine are kept. Each method is called under the client's
 * lock. Stopped between any two of its writes, a store may make a window go again and must
 * never skip one.
 */
interface QueueStore {
    /** The windows still waiting, oldest first. */
    fun load(): List<Map<String, Any?>>

    /** One window at the tail. */
    fun append(item: Map<String, Any?>)

    /** `count` more windows at the head have left. */
    fun advance(count: Int)

    /** What waits is now `items`, and only them. */
    fun rewrite(items: List<Map<String, Any?>>)

    /** Nothing waits any more (a sign-out). */
    fun clear()
}

const val STATE_FILE = "state.json"
const val QUEUE_FILE = "queue.jsonl"
const val CURSOR_FILE = "queue.sent"

private val OWNER_FILE: Set<PosixFilePermission> = PosixFilePermissions.fromString("rw-------")
private val OWNER_FOLDER: Set<PosixFilePermission> = PosixFilePermissions.fromString("rwx------")

private fun hasOwners(path: Path): Boolean = "posix" in path.fileSystem.supportedFileAttributeViews()

// What an earlier run created wider is narrowed. A file system that refuses keeps its own
// rights: a mode nobody can set must not stop a measure.
private fun narrow(path: Path, mode: Set<PosixFilePermission>) {
    try {
        if (Files.getPosixFilePermissions(path) != mode) Files.setPosixFilePermissions(path, mode)
    } catch (ignored: IOException) {
        // left as it is
    } catch (ignored: UnsupportedOperationException) {
        // likewise
    }
}

// The folder of ours, the owner's alone where the file system knows owners.
private fun ownFolder(dir: Path) {
    if (!hasOwners(dir)) {
        Files.createDirectories(dir)
        return
    }
    Files.createDirectories(dir, PosixFilePermissions.asFileAttribute(OWNER_FOLDER))
    narrow(dir, OWNER_FOLDER)
}

// Called before each write to `path`: the write then finds a file that is already the owner's.
private fun ownFile(path: Path) {
    if (!hasOwners(path)) return
    try {
        Files.createFile(path, PosixFilePermissions.asFileAttribute(OWNER_FILE))
    } catch (ignored: FileAlreadyExistsException) {
        narrow(path, OWNER_FILE)
    }
}

// Puts `next` in the place of `file`, in one step where the file system has one: a plain
// replacing move may be a deletion followed by a rename, and a process stopped between the two
// would leave no file at all — a state forgotten, a queue lost.
private fun replaceFile(next: Path, file: Path) {
    try {
        Files.move(next, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    } catch (ignored: AtomicMoveNotSupportedException) {
        Files.move(next, file, StandardCopyOption.REPLACE_EXISTING)
    }
}

/** The state file. Nothing in it is a credential. */
class JsonFileStore(private val dir: Path) : Store {
    private val file = dir.resolve(STATE_FILE)
    private var values: LinkedHashMap<String, Any?>? = null

    private fun loaded(): LinkedHashMap<String, Any?> {
        values?.let { return it }
        val read = LinkedHashMap<String, Any?>()
        try {
            val parsed = Json.parse(String(Files.readAllBytes(file), StandardCharsets.UTF_8)).asObject()
            if (parsed != null) read.putAll(parsed)
        } catch (ignored: NoSuchFileException) {
            // a first start
        } catch (ignored: IOException) {
            // unreadable: started from nothing rather than not started
        } catch (ignored: JsonException) {
            // torn by a crash: likewise
        }
        values = read
        return read
    }

    @Synchronized
    override fun get(key: String): Any? = loaded()[key]

    @Synchronized
    override fun set(key: String, value: Any?) {
        val all = loaded()
        if (value == null) all.remove(key) else all[key] = value
        try {
            ownFolder(dir)
            val next = dir.resolve("$STATE_FILE.tmp")
            ownFile(next)
            Files.write(next, Json.write(all).toByteArray(StandardCharsets.UTF_8))
            replaceFile(next, file)
        } catch (ignored: IOException) {
            // Kept in memory for this run: a disk that refuses a write must not stop a measure.
        }
    }
}

// What a cursor file reads as. A cursor torn by a crash is a prefix of the number that was
// being written — a smaller number, so windows go again rather than being skipped — and an
// empty or unreadable one is zero.
internal fun cursorOf(text: String): Int {
    val digits = text.trim().takeWhile { it in '0'..'9' }
    return digits.toIntOrNull() ?: 0
}

private fun lineOf(item: Map<String, Any?>): String = Json.write(item) + "\n"

/** The queue, in `queue.jsonl` and `queue.sent` under `dir`. */
class FileQueue(private val dir: Path) : QueueStore {
    private val file = dir.resolve(QUEUE_FILE)
    private val cursorFile = dir.resolve(CURSOR_FILE)

    // What is on disk, as this object last left it: bytes of complete lines, and the cursor.
    // The cursor is null until read — unknown, so the next compaction writes it.
    private var size = 0L
    private var cursor: Int? = null

    // Whether `size` and `cursor` say what the files hold: after a `load` that read them, or a
    // `rewrite` that replaced them. Until then nothing is cut and no cursor is moved — a number
    // that was never read would cut the windows of an earlier run, or skip them.
    private var known = false

    private fun readOr(path: Path): ByteArray = try {
        Files.readAllBytes(path)
    } catch (ignored: NoSuchFileException) {
        ByteArray(0)
    }

    private fun writeCursor(value: Int) {
        ownFile(cursorFile)
        Files.write(cursorFile, value.toString().toByteArray(StandardCharsets.UTF_8))
        cursor = value
    }

    override fun load(): List<Map<String, Any?>> {
        known = false
        ownFolder(dir)
        val bytes = readOr(file)
        var read = cursorOf(String(readOr(cursorFile), StandardCharsets.UTF_8))
        // Cut on the byte of the line break, never inside a character: a line torn by a crash
        // is whatever follows the last one.
        var complete = bytes.size
        while (complete > 0 && bytes[complete - 1] != '\n'.code.toByte()) complete--
        val text = String(bytes, 0, complete, StandardCharsets.UTF_8)
        val lines = if (text.isEmpty()) emptyList() else text.substring(0, text.length - 1).split("\n")
        if (read > lines.size) {
            // A cursor past the end describes another file: everything goes again.
            read = 0
            writeCursor(0)
        }
        cursor = read
        val items = ArrayList<Map<String, Any?>>()
        var damaged = false
        for (i in read until lines.size) {
            val item = try {
                Json.parse(lines[i]).asObject()
            } catch (ignored: JsonException) {
                null
            }
            if (item == null) damaged = true else items.add(item)
        }
        if (damaged) {
            size = bytes.size.toLong()
            known = true
            try {
                rewrite(items)
            } catch (ignored: IOException) {
                // Not compacted this time: what was read is still what waits. The cursor counts
                // lines of a file that holds more of them than there are windows, so a restart
                // sends some again and skips none. A torn last line is still cut, so that the
                // next window appended does not end it.
                size = complete.toLong()
                try {
                    if (complete < bytes.size) truncate()
                } catch (stillTorn: IOException) {
                    known = false
                }
            }
            return items
        }
        size = complete.toLong()
        if (complete < bytes.size) truncate()
        known = true
        return items
    }

    private fun truncate() {
        Files.newByteChannel(file, StandardOpenOption.WRITE).use { it.truncate(size) }
    }

    override fun append(item: Map<String, Any?>) {
        val line = lineOf(item).toByteArray(StandardCharsets.UTF_8)
        try {
            ownFile(file)
            Files.write(file, line, StandardOpenOption.CREATE, StandardOpenOption.APPEND)
        } catch (err: IOException) {
            // Half a line may be on disk: cut back to the last complete one — where that is
            // known. The next load cuts it otherwise.
            if (known) {
                try {
                    truncate()
                } catch (ignored: IOException) {
                    // the next load cuts it
                }
            }
            throw err
        }
        size += line.size
    }

    override fun advance(count: Int) {
        // A cursor never read is not moved: it would count from zero in a file whose head may
        // hold windows that have not left.
        if (!known) throw IOException("the queue was not read")
        writeCursor((cursor ?: 0) + count)
    }

    // **The cursor goes to zero before the file is replaced**: stopped between the two, the
    // old file is read from its start and windows go twice, never the new file from the old
    // cursor.
    override fun rewrite(items: List<Map<String, Any?>>) {
        ownFolder(dir)
        if (items.isNotEmpty()) {
            val content = items.joinToString("") { lineOf(it) }.toByteArray(StandardCharsets.UTF_8)
            val next = dir.resolve("$QUEUE_FILE.tmp")
            ownFile(next)
            Files.write(next, content)
            if (cursor != 0) writeCursor(0)
            replaceFile(next, file)
            size = content.size.toLong()
            known = true
            return
        }
        if (cursor != 0) writeCursor(0)
        if (!known || size > 0) {
            ownFile(file)
            Files.write(file, ByteArray(0))
        }
        size = 0
        known = true
    }

    override fun clear() = rewrite(emptyList())
}
