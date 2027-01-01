package cz.alldots.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

internal const val RECORDING_NOTE_VERSION = 1
private const val RECORDINGS = "recordings"
private const val NOTE_JSON = ".json"
private const val NOTE_BYTES = ".bin"
private const val HEADER_END = '\n'.code.toByte()

/**
 * One take as `<id>.json` holds it, its bytes being in `<id>.bin` beside it. [space] and [eventId] are those it is sent
 * to; a take with no [space] is the person's own and is sent to their own recordings.
 */
@Serializable
internal data class RecordingNote(
    val version: Int,
    val id: String,
    val space: String? = null,
    val eventId: String? = null,
    /** The root project of [space], by which a later run asks what became of it; `null` when the device knew none. */
    val projectId: String? = null,
    val fileName: String,
    val mimeType: String,
    val recordedAt: String,
    /** When a take the server refused may be sent next, `null` for one it did not refuse. */
    val nextAttemptAt: String? = null,
)

/**
 * The files of the kept takes in `<directory>/recordings/<owner>/`, beside the captures and outside the `offline`
 * directory that the store removes when the session ends. Each file is written beside its target and moved over it.
 * `<id>.bin` holds the note the take was made with in its first line and the bytes after it, so that a take whose
 * `<id>.json` was never written is still known; `<id>.json` is the note as it is now. The `.bin` is written first and
 * deleted first. Every call is synchronous.
 */
internal class KeptRecordingFiles(
    directory: String,
    private val json: Json,
    private val writeNote: (path: String, text: String) -> Boolean,
) {
    private val root = "$directory/$RECORDINGS"

    /** Writes the take, its bytes with the note first; whether all of it was written. */
    fun add(owner: String, note: RecordingNote, bytes: ByteArray): Boolean {
        val header = encode(note).encodeToByteArray() + HEADER_END
        return writeCacheBytes(path(owner, note.id, NOTE_BYTES), header + bytes) && write(owner, note)
    }

    fun write(owner: String, note: RecordingNote): Boolean =
        writeNote(path(owner, note.id, NOTE_JSON), encode(note))

    fun bytes(owner: String, id: String): ByteArray? {
        val kept = readCacheBytes(path(owner, id, NOTE_BYTES)) ?: return null
        val end = kept.indexOf(HEADER_END)
        return if (end < 0) null else kept.copyOfRange(end + 1, kept.size)
    }

    /** Deletes the bytes first, so a note left alone is what the next listing deletes. */
    fun delete(owner: String, id: String) {
        deleteCachePath(path(owner, id, NOTE_BYTES))
        deleteCachePath(path(owner, id, NOTE_JSON))
    }

    /**
     * The readable takes of [owner] but for those of [held], the ids of the takes that a screen holds. A `.bin` that has
     * no note and is not one of them gets the note of its first line written again, and a note that has no `.bin` is
     * deleted; a note that cannot be read stays, and so do its bytes. [held] is asked once, after the directory is
     * listed and before a note is read: a take is held from before its first byte until its screen wrote its last note,
     * so it then names every listed take whose files a screen may still change.
     */
    fun list(owner: String, held: () -> Set<String>): List<RecordingNote> {
        val names = listCacheDirectory("$root/$owner")
        val open = held()
        val noted = idsOf(names, NOTE_JSON)
        val kept = idsOf(names, NOTE_BYTES)
        (kept - noted - open).forEach { id -> header(owner, id)?.let { write(owner, it) } }
        (noted - kept).forEach { deleteCachePath(path(owner, it, NOTE_JSON)) }
        val notes = (kept - open).mapNotNull { read(owner, it) }
        return notes.sortedWith(compareBy<RecordingNote> { it.recordedAt }.thenBy { it.id })
    }

    private fun header(owner: String, id: String): RecordingNote? {
        val kept = readCacheBytes(path(owner, id, NOTE_BYTES)) ?: return null
        val end = kept.indexOf(HEADER_END)
        return if (end < 0) null else decode(kept.copyOfRange(0, end).decodeToString(), id)
    }

    private fun read(owner: String, id: String): RecordingNote? =
        readCacheFile(path(owner, id, NOTE_JSON))?.let { decode(it, id) }

    private fun encode(note: RecordingNote) = json.encodeToString(RecordingNote.serializer(), note)

    private fun decode(text: String, id: String): RecordingNote? {
        val note = decodeCaptureOrNull { json.decodeFromString(RecordingNote.serializer(), text) }
        return note?.takeIf { it.version == RECORDING_NOTE_VERSION && it.id == id }
    }

    private fun path(owner: String, id: String, suffix: String) = "$root/$owner/$id$suffix"
}

private fun idsOf(names: List<String>, suffix: String): Set<String> =
    names.filter { it.endsWith(suffix) }.map { it.removeSuffix(suffix) }.toSet()
