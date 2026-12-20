package cz.alldots.app.presentation

import cz.alldots.app.core.AudioPlayer
import cz.alldots.app.core.AudioRecorder
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RecordingsRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.TranscriptRepository
import kotlinx.coroutines.flow.Flow
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates the recordings, recorder and transcript screens of one shared space, whose constructors are internal, for
 * the SDK in the umbrella module. [recordings] and [transcripts] send every request to the space; [access] says what
 * the member may do there. Transcripts is on in a space from its provisioning, so no screen follows a switch. Hidden
 * from Objective-C and Swift so that the domain ports it takes stay out of the exported native API.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class SpaceRecordingsViewModelFactory(
    private val recordings: RecordingsRepository,
    private val transcripts: TranscriptRepository,
    private val recorder: AudioRecorder,
    private val player: AudioPlayer,
    private val changes: Flow<Unit>,
    private val access: SpaceAccess,
) {
    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun recordingsViewModel(): RecordingsViewModel = RecordingsViewModel(recordings, changes, access = access)

    /** The recorder; a space's recording belongs to no event. */
    fun recorderViewModel(): RecorderViewModel =
        RecorderViewModel(null, recorder, recordings, { RepositoryResult.Failure(FailureKind.NOT_FOUND) }, access)

    fun transcriptViewModel(transcriptId: String): TranscriptViewModel =
        TranscriptViewModel(transcriptId, transcripts, player, access = access)
}
