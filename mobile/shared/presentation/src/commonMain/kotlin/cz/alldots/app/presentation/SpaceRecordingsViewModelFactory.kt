package cz.alldots.app.presentation

import cz.alldots.app.core.AudioRecorder
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.EventAttendanceRepository
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.MeetingRepository
import cz.alldots.app.domain.RecordingsRepository
import cz.alldots.app.domain.SharedCopiesRepository
import cz.alldots.app.domain.SignedInPerson
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceTakes
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.TranscriptRepository
import kotlinx.coroutines.flow.Flow
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates the recordings, recorder, transcript and event page screens of one shared space, whose constructors are
 * internal, for the SDK in the umbrella module. [recordings], [transcripts], [meetings] and [details] send every
 * request to the space; [access] says what the member may do there, [signedIn] is the sign-in of now and [accessNow]
 * what that person may do there. Its transcripts take turns on the device's speaker with every other open one through
 * [seats]. Transcripts is on in a space from its provisioning, so no screen
 * follows a switch. Hidden from Objective-C and Swift so that the domain ports it takes stay out of the exported native
 * API.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
@Suppress("LongParameterList") // Each repository the space's screens read and the device's microphone and speaker.
class SpaceRecordingsViewModelFactory(
    private val recordings: RecordingsRepository,
    private val transcripts: TranscriptRepository,
    private val meetings: MeetingRepository,
    private val details: ItemRepository,
    private val recorder: AudioRecorder,
    private val seats: PlayerSeats,
    private val changes: Flow<Unit>,
    private val access: SpaceAccess,
    private val signedIn: () -> SignedInPerson?,
    private val catalog: CatalogRepository? = null,
    private val moves: ItemMoveRepository? = null,
    private val tenant: Tenant = Tenant.Personal,
    private val attendance: EventAttendanceRepository? = null,
    private val copies: SharedCopiesRepository? = null,
    private val takes: (() -> SpaceTakes)? = null,
    private val accessNow: () -> SpaceAccess = { access },
) {
    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun recordingsViewModel(): RecordingsViewModel = RecordingsViewModel(recordings, changes, access = access)

    /** The recorder; its recording belongs to the page of the event [eventId] of the space when one is named. */
    fun recorderViewModel(eventId: String?): RecorderViewModel =
        RecorderViewModel(
            eventId,
            recorder,
            recordings,
            meetings::page,
            signedIn,
            access,
            takes?.invoke(),
            accessNow = accessNow,
        )

    fun transcriptViewModel(transcriptId: String): TranscriptViewModel =
        TranscriptViewModel(
            transcriptId,
            transcripts,
            seats.seat(),
            access = access,
            projects = moveChoices(catalog, moves, tenant),
            choices = if (catalog != null && moves != null) ProjectChoices(tenant, catalog, moves, copies) else null,
        )

    /** The page of the event [eventId] of the space: its tasks, the action items of its transcripts and its recordings. */
    fun meetingViewModel(eventId: String): MeetingViewModel =
        MeetingViewModel(
            eventId,
            details,
            meetings,
            recordings,
            transcripts,
            changes,
            access = access,
            attendance = attendance,
        )
}
