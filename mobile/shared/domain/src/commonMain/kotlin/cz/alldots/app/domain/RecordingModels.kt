package cz.alldots.app.domain

import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.RecordingPairing
import cz.alldots.app.core.RecordingStatus

/**
 * One recording in a list: the server names it ([name] is the person's name, else the event's, else the time it was
 * made) and says how far it is and which event it belongs to. [date] is an ISO date-time.
 */
data class RecordingEntry(
    val id: String,
    val name: String,
    val date: String?,
    val durationSeconds: Int?,
    val status: RecordingStatus?,
    val pairing: RecordingPairing,
    val eventId: String?,
    val eventName: String?,
    val shortSummary: String?,
    /** The tenant that holds the recording. */
    val tenant: Tenant = Tenant.Personal,
)

/** True while the server is still turning the audio into a transcript. */
fun isProcessing(status: RecordingStatus?, pairing: RecordingPairing?): Boolean =
    status == RecordingStatus.RECORDING || status == RecordingStatus.PROCESSING ||
        pairing == RecordingPairing.PROCESSING

val RecordingEntry.processing: Boolean
    get() = isProcessing(status, pairing)

/** The recordings and the way to make one. */
interface RecordingsRepository {
    /** The newest recordings, of the event [eventId] when one is named. */
    suspend fun list(eventId: String?): RepositoryResult<List<RecordingEntry>>

    /** The list again after [shown] held a recording in process, asking only for what can have changed. */
    suspend fun refreshProcessing(shown: List<RecordingEntry>): RepositoryResult<List<RecordingEntry>> = list(null)

    /** This repository for one screen: what it remembers of a list is that screen's alone. */
    fun forScreen(): RecordingsRepository = this

    /** The names of the shared projects whose last read of the list failed. */
    val unavailableProjects: List<String> get() = emptyList()

    /**
     * Sends the file of [audio] to the server, which transcribes it; it belongs to the event [eventId] when one is
     * named, else the server pairs it with the event that was running.
     */
    suspend fun upload(audio: CapturedAudio, eventId: String?): RepositoryResult<Unit>
}
