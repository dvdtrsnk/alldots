package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.RecordingPairing
import cz.alldots.app.core.RecordingStatus

enum class RecordingsPhase { LOADING, CONTENT, ERROR }

/** One recording of a list; [date] is an ISO date-time and [eventName] is set while it belongs to an event. */
data class RecordingRow(
    val id: String,
    val name: String,
    val date: String?,
    val durationSeconds: Int?,
    val status: RecordingStatus?,
    val pairing: RecordingPairing,
    val eventName: String?,
    val shortSummary: String?,
    /** The space of a recording of a shared project. */
    val spaceId: String? = null,
) {
    /** True while the server is still turning the audio into a transcript. */
    val processing: Boolean
        get() = status == RecordingStatus.RECORDING || status == RecordingStatus.PROCESSING ||
            pairing == RecordingPairing.PROCESSING
}

/**
 * [refreshing] is true while a [RecordingsAction.Refresh] reads again with the list on screen. [readOnly] is a member
 * of a space who can only read, which has no recorder. [unavailableProjects] are the shared projects whose recordings
 * could not be read and are not in the list.
 */
data class RecordingsState(
    val phase: RecordingsPhase = RecordingsPhase.LOADING,
    val failure: FailureKind? = null,
    val refreshing: Boolean = false,
    val recordings: List<RecordingRow> = emptyList(),
    val readOnly: Boolean = false,
    val unavailableProjects: List<String> = emptyList(),
)

sealed interface RecordingsAction {
    data object Retry : RecordingsAction

    /** Reads again in place; the list stays on screen. */
    data object Refresh : RecordingsAction

    data class Open(val recordingId: String) : RecordingsAction
}

sealed interface RecordingsEffect {
    data class OpenTranscript(val recordingId: String, val spaceId: String? = null) : RecordingsEffect

    /** The screen is done: Transcripts is switched off, so the host takes it off its stack. */
    data object Close : RecordingsEffect
}
