package cz.alldots.app.domain

import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.FailureKind

/** What became of a recording that was sent. */
sealed interface RecordingDelivery {
    data object Taken : RecordingDelivery

    /** A space's event takes it no more, as [failure] said: it is to be the person's own. */
    data class EventGone(val failure: FailureKind) : RecordingDelivery
}

/**
 * Sends the recordings of one recorder, to the page of the calendar event [eventId] when one is named: the event
 * [pageOf] names for it, asked before the first upload and kept for the next ones.
 *
 * A page that is answered "not found" does not stop the upload: an [eventId] that is an item's own id is sent with the
 * file, for the server to put it where the event is. When that upload is answered "not found" too or is refused, or the
 * [eventId] names a day of a repeating event, the event is gone for this person. A page that was had is asked about
 * again only when its upload is refused. With [handsOver] the recorder is told ([RecordingDelivery.EventGone]) and
 * makes the recording the person's own; without it the file is uploaded once without an event.
 */
class RecordingUpload(
    private val recordings: RecordingsRepository,
    private val eventId: String?,
    private val pageOf: suspend (eventId: String) -> RepositoryResult<String>,
    private val handsOver: Boolean,
) {
    private var pageId: String? = null

    suspend fun send(audio: CapturedAudio): RepositoryResult<RecordingDelivery> {
        val event = eventId ?: return recordings.upload(audio, null).asTaken()
        val known = pageId
        return if (known != null) sendToKnownPage(audio, event, known) else sendToAskedPage(audio, event)
    }

    private suspend fun sendToKnownPage(
        audio: CapturedAudio,
        event: String,
        page: String,
    ): RepositoryResult<RecordingDelivery> {
        val sent = recordings.upload(audio, page)
        val kind = (sent as? RepositoryResult.Failure)?.kind
        val eventLost = kind == FailureKind.NOT_FOUND ||
            (kind == FailureKind.UNAUTHORIZED && pageOf(event).isNotFound())
        return if (kind != null && eventLost) withoutEvent(audio, kind) else sent.asTaken()
    }

    private suspend fun sendToAskedPage(audio: CapturedAudio, event: String): RepositoryResult<RecordingDelivery> =
        when (val page = pageOf(event)) {
            is RepositoryResult.Content -> {
                pageId = page.value
                val sent = recordings.upload(audio, page.value)
                if (sent.isNotFound()) withoutEvent(audio, FailureKind.NOT_FOUND) else sent.asTaken()
            }
            is RepositoryResult.Failure -> when {
                page.kind != FailureKind.NOT_FOUND -> page
                // A day of a repeating event has no item until its page was had, so there is no id to send.
                isUnstoredOccurrenceId(event) -> withoutEvent(audio, page.kind)
                else -> sendToEvent(audio, event)
            }
        }

    private suspend fun sendToEvent(audio: CapturedAudio, event: String): RepositoryResult<RecordingDelivery> {
        val sent = recordings.upload(audio, event)
        val kind = (sent as? RepositoryResult.Failure)?.kind
        val eventLost = kind == FailureKind.NOT_FOUND || kind == FailureKind.UNAUTHORIZED
        return if (kind != null && eventLost) withoutEvent(audio, kind) else sent.asTaken()
    }

    private suspend fun withoutEvent(
        audio: CapturedAudio,
        failure: FailureKind,
    ): RepositoryResult<RecordingDelivery> =
        if (handsOver) {
            RepositoryResult.Content(RecordingDelivery.EventGone(failure))
        } else {
            recordings.upload(audio, null).asTaken()
        }
}

private fun RepositoryResult<Unit>.asTaken(): RepositoryResult<RecordingDelivery> = when (this) {
    is RepositoryResult.Content -> RepositoryResult.Content(RecordingDelivery.Taken)
    is RepositoryResult.Failure -> this
}

private fun RepositoryResult<*>.isNotFound(): Boolean =
    this is RepositoryResult.Failure && kind == FailureKind.NOT_FOUND
