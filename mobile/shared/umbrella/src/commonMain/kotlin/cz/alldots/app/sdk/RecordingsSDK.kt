package cz.alldots.app.sdk

import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.MergedRecordingsRepository
import cz.alldots.app.data.RecordingOutbox
import cz.alldots.app.data.RecordingsData
import cz.alldots.app.data.SharedContent
import cz.alldots.app.data.ownTakes
import cz.alldots.app.data.signIn
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.presentation.MeetingViewModel
import cz.alldots.app.presentation.Microphone
import cz.alldots.app.presentation.PlayerSeats
import cz.alldots.app.presentation.RecorderViewModel
import cz.alldots.app.presentation.RecordingsViewModel
import cz.alldots.app.presentation.RecordingsViewModelFactory
import cz.alldots.app.presentation.TranscriptViewModel
import kotlinx.coroutines.flow.merge

/**
 * The recordings list, the recorder, the transcript and the page of an event; [HomeSDK.recordings] hands it out.
 * The recorders share the process's [Microphone], and the transcripts take turns on the window's speaker.
 */
class RecordingsSDK internal constructor(private val factory: RecordingsViewModelFactory) {

    /** The recordings, newest first. */
    fun recordingsViewModel(): RecordingsViewModel = factory.recordingsViewModel()

    /** A recorder; what it records belongs to the event [eventId] when one is named. */
    fun recorderViewModel(eventId: String?): RecorderViewModel = factory.recorderViewModel(eventId)

    /** The transcript of the recording [transcriptId]. */
    fun transcriptViewModel(transcriptId: String): TranscriptViewModel = factory.transcriptViewModel(transcriptId)

    /** The page of the event [eventId]: its tasks, notes, recordings and people. */
    fun meetingViewModel(eventId: String): MeetingViewModel = factory.meetingViewModel(eventId)

    internal companion object {
        // Composition wiring of independent dependencies.
        @Suppress("LongParameterList")
        fun create(
            api: AuthenticatedApi,
            details: ItemRepository,
            microphone: Microphone,
            seats: PlayerSeats,
            shared: SharedContent,
            syncChanges: SyncChanges,
            outbox: RecordingOutbox?,
        ): RecordingsSDK {
            val data = RecordingsData(api, details)
            return RecordingsSDK(
                RecordingsViewModelFactory(
                    MergedRecordingsRepository(data.recordings, shared),
                    data.transcripts,
                    data.meetings,
                    details,
                    microphone,
                    seats,
                    api::signIn,
                    merge(api.changes.events, syncChanges.changesOfSpaces(SyncTopic.ITEMS)),
                    api.enabledAppModules,
                    api.switchedOffAppModules,
                    shared.catalog,
                    shared.moves,
                    outbox?.ownTakes(api),
                ),
            )
        }
    }
}
