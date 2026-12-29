package cz.alldots.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

internal const val RECORDING_NOTE_VERSION = 1
private const val RECORDINGS = "recordings"
private const val NOTE_JSON = ".json"
private const val NOTE_BYTES = ".bin"

/**
 * One take as `<id>.json` holds it, its bytes being `<id>.bin` beside it. [space] and [eventId] are those it was made
 * at; a take with no [space] is the person's own and is sent to their own recordings.
 */
@Serializable
internal data class RecordingNote(
    val version: Int,
    val id: String,
    val space: String? = null,
    val eventId: String? = null,
    val fileName: String,
    val mimeType: String,
    val recordedAt: String,
)

/**
 * The files of the kept takes in `<directory>/recordings/<owner>/`, beside the captures and outside the `offline`
 * directory that the store removes when the session ends. Each file is written beside its target and moved over it,
 * and the bytes before the note, so a take exists once its note exists. Every call is synchronous.
 */
internal class KeptRecordingFiles(directory: String, private val json: Json) {
    private val root = "$directory/$RECORDINGS"

    /** Writes the bytes of the take, then its note; whether both were written. */
    fun add(owner: String, note: RecordingNote, bytes: ByteArray): Boolean =
        writeCacheBytes(path(owner, note.id, NOTE_BYTES), bytes) && write(owner, note)

    fun write(owner: String, note: RecordingNote): Boolean = writeCacheFile(
        path(owner, note.id, NOTE_JSON),
        json.encodeToString(RecordingNote.serializer(), note),
    )

    fun bytes(owner: String, id: String): ByteArray? = readCacheBytes(path(owner, id, NOTE_BYTES))

    /** Deletes the note first, so the take is gone even when its bytes are left for the next listing to delete. */
    fun delete(owner: String, id: String) {
        deleteCachePath(path(owner, id, NOTE_JSON))
        deleteCachePath(path(owner, id, NOTE_BYTES))
    }

    /**
     * The readable takes of [owner] after deleting every `.bin` that has no note and is not one of [writing]; a note
     * that cannot be read stays, and so do its bytes. [writing] is asked after the directory is listed, so it holds
     * the id of every take whose bytes the listing saw being written.
     */
    fun list(owner: String, writing: () -> Set<String>): List<RecordingNote> {
        val names = listCacheDirectory("$root/$owner")
        val open = writing()
        val ids = names.filter { it.endsWith(NOTE_JSON) }.map { it.removeSuffix(NOTE_JSON) }.toSet()
        names.filter { it.endsWith(NOTE_BYTES) }
            .map { it.removeSuffix(NOTE_BYTES) }
            .filter { it !in ids && it !in open }
            .forEach { deleteCachePath(path(owner, it, NOTE_BYTES)) }
        val notes = ids.mapNotNull { read(owner, it) }
        return notes.sortedWith(compareBy<RecordingNote> { it.recordedAt }.thenBy { it.id })
    }

    private fun read(owner: String, id: String): RecordingNote? {
        val text = readCacheFile(path(owner, id, NOTE_JSON)) ?: return null
        val note = decodeCaptureOrNull { json.decodeFromString(RecordingNote.serializer(), text) }
        return note?.takeIf { it.version == RECORDING_NOTE_VERSION && it.id == id }
    }

    private fun path(owner: String, id: String, suffix: String) = "$root/$owner/$id$suffix"
}
