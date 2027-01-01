package cz.alldots.app.data

import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RecordingDelivery
import cz.alldots.app.domain.RecordingEntry
import cz.alldots.app.domain.RecordingUpload
import cz.alldots.app.domain.RecordingsRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod

internal const val RECORDING_UPLOAD_PATH = "/api/recordings"

private const val SESSION_REJECTED_STATUS = 401

/** The error code of a `409` that names a recording the server has already, at another event than the one asked for. */
private const val LINKED_ELSEWHERE_CODE = "recording_linked_elsewhere"

/** The error code of a `409` that says another request holds the recording at this moment. */
private const val RECORDING_BUSY_CODE = "recording_busy"

/** What one try to send a kept take says of it. */
internal enum class KeptTakeAnswer {
    /** The server has it. */
    ON_SERVER,

    /** No answer, a server that is unavailable, or a session that ended: the takes behind would fare the same. */
    ROUND_ENDS,

    /** Its space takes it no more: it is the person's own from now on. */
    OWN_FROM_NOW,

    /** Its space ended while it was sent, and what became of the space decides about the take. */
    SPACE_ENDED,

    /** Another request holds the same recording: it may be sent again at once. */
    BUSY,

    /** The server refused it for a reason of its own. */
    REFUSED,
}

/**
 * Sends [note] with its [bytes] to the tenant and the event it names, by the rules of [RecordingUpload] for that
 * tenant, through [api], the one of the person's own tenant.
 */
internal suspend fun sendKeptTake(api: AuthenticatedApi, note: RecordingNote, bytes: ByteArray): KeptTakeAnswer {
    val space = note.space
    val epoch = space?.let(api::spaceEpoch)
    val requests = KeptTakeRequests(space?.let { api.inSpace(it) } ?: api, bytes)
    val upload = RecordingUpload(requests, note.eventId, requests::page, handsOver = space != null)
    val sent = upload.send(CapturedAudio(note.id, note.fileName, note.mimeType, note.recordedAt, 0))
    val delivery = (sent as? RepositoryResult.Content)?.value
    val code = requests.refusal?.errorCode()
    return when {
        delivery == RecordingDelivery.Taken || code == LINKED_ELSEWHERE_CODE -> KeptTakeAnswer.ON_SERVER
        // Asked before the event: a session that ended says nothing of it.
        requests.refusal?.endsRound() == true -> KeptTakeAnswer.ROUND_ENDS
        space != null && api.spaceEpoch(space) != epoch -> KeptTakeAnswer.SPACE_ENDED
        delivery is RecordingDelivery.EventGone -> KeptTakeAnswer.OWN_FROM_NOW
        space != null && code == SPACE_READ_ONLY_CODE -> KeptTakeAnswer.OWN_FROM_NOW
        code == RECORDING_BUSY_CODE -> KeptTakeAnswer.BUSY
        else -> KeptTakeAnswer.REFUSED
    }
}

/**
 * The requests about one kept take, which remember the last [refusal] as the server worded it. Asking for the page of
 * an event tells the offline layer nothing: a round follows each change the layer tells, so a take whose upload then
 * fails would be sent over and over.
 */
private class KeptTakeRequests(private val api: AuthenticatedApi, private val bytes: ByteArray) :
    RecordingsRepository {
    var refusal: ApiResponse.Failure? = null
        private set

    suspend fun page(eventId: String): RepositoryResult<String> {
        val path = "/api/events/pages/${api.withServerIds(eventId)}"
        return api.exchange(ApiRequest(HttpMethod.Post, path, space = api.spaceId)).remembered()
            .decode<EventPageDto>().map { it.eventId }
    }

    override suspend fun list(eventId: String?): RepositoryResult<List<RecordingEntry>> =
        RepositoryResult.Content(emptyList())

    override suspend fun upload(audio: CapturedAudio, eventId: String?): RepositoryResult<Unit> =
        api.upload(RECORDING_UPLOAD_PATH, RawBody(audio.mimeType, bytes), recordingHeaders(audio, eventId))
            .remembered().ignoreBody()

    private fun ApiResponse.remembered(): ApiResponse = also { refusal = it as? ApiResponse.Failure }
}

private fun ApiResponse.Failure.endsRound(): Boolean =
    status == null || kind == FailureKind.UNAVAILABLE || status == SESSION_REJECTED_STATUS
