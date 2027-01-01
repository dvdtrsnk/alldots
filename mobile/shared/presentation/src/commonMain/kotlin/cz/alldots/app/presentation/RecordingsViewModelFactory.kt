package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.AudioRecorder
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.MeetingRepository
import cz.alldots.app.domain.RecordingsRepository
import cz.alldots.app.domain.SignedInPerson
import cz.alldots.app.domain.TakeKeeper
import cz.alldots.app.domain.TranscriptRepository
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates the recording, transcript and meeting screens, whose constructors are internal, for the SDK in the umbrella
 * module. Hidden from Objective-C and Swift so that the domain ports it takes stay out of the exported native API.
 * [recorder] is the device's microphone, shared by every screen the factory makes; the transcripts open at once take
 * turns on the device's speaker through [seats]. [signedIn] is the sign-in of now, and [keeper] keeps a recording whose
 * person is not signed in any more.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
@Suppress("LongParameterList") // Each repository the screens read, and the microphone, speaker and sign-in.
class RecordingsViewModelFactory(
    private val recordings: RecordingsRepository,
    private val transcripts: TranscriptRepository,
    private val meetings: MeetingRepository,
    private val details: ItemRepository,
    private val recorder: AudioRecorder,
    private val seats: PlayerSeats,
    private val signedIn: () -> SignedInPerson?,
    private val changes: Flow<Unit> = emptyFlow(),
    private val enabledAppModules: Flow<Set<AppModuleKey>> = emptyFlow(),
    private val switchedOffAppModules: Flow<Set<AppModuleKey>> = emptyFlow(),
    private val catalog: CatalogRepository? = null,
    private val moves: ItemMoveRepository? = null,
    private val keeper: TakeKeeper? = null,
) {
    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun recordingsViewModel(): RecordingsViewModel =
        RecordingsViewModel(recordings.forScreen(), changes, switchedOffAppModules)

    /** The recorder; its recording belongs to the page of the calendar event [eventId] when one is named. */
    fun recorderViewModel(eventId: String?): RecorderViewModel =
        RecorderViewModel(eventId, recorder, recordings, meetings::page, signedIn, ownKeeper = keeper)

    fun transcriptViewModel(transcriptId: String): TranscriptViewModel =
        TranscriptViewModel(
            transcriptId,
            transcripts,
            seats.seat(),
            switchedOffAppModules,
            projects = moveChoices(catalog, moves),
        )

    fun meetingViewModel(eventId: String): MeetingViewModel =
        MeetingViewModel(eventId, details, meetings, recordings, transcripts, changes, enabledAppModules)
}
