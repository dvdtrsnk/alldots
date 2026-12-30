package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AudioRecorder
import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.KeptTake
import cz.alldots.app.domain.RecordingsRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceTakes
import cz.alldots.app.domain.takeLeavesSpace
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.launch

/** How often the clock and the level of a take are read. */
internal const val RECORDER_TICK_MILLIS = 100L

/** How many level readings the waveform keeps. */
internal const val RECORDER_LEVEL_COUNT = 40

/**
 * Makes a recording: asks for the microphone, runs the take (start, pause, resume, stop), and sends the file to the
 * server, to the page of the calendar event [eventId] when one is named: the event [pageOf] names for it, asked before
 * the first upload, which makes the page when the event had none yet. A file that failed to upload (or whose page
 * could not be had) stays on the device until it is retried or thrown away, or the screen is left. Leaving the screen
 * with the microphone open drops the take, and leaving it drops the file in hand, unless a space hands it over (below);
 * the screen keeps people from leaving while [RecorderState.busy].
 *
 * A page that is answered "not found" does not stop the upload: an [eventId] that is an item's own id is sent with the
 * file, for the server to put it where the event is. When that upload is answered "not found" too or is refused, or
 * the [eventId] names a day of a repeating event, the event is gone for this person: the recording becomes their own,
 * without an event. Without [takes] it is uploaded so once. A page that was had is kept for the next upload and is
 * asked about again only when that one is refused.
 *
 * In a space ([access]) a member who can only read starts, imports and retries nothing; a take they have goes on, and
 * they can throw it away. With [takes] the device keeps each file before it is uploaded, and the take is handed over
 * to the person's own recordings, once: when the person loses the space, which also ends a running or paused take and
 * is not said here, when they can only read it at the stop or after an upload that did not succeed, which is said
 * ([RecorderState.ownPlace]), when its event is gone, which is not said, and when the screen is closed with the
 * microphone open. Where the event is gone and the person may still write in the space, a file that could not be handed
 * over stays with the screen, and is handed over later should the screen be closed. The role is read from the server
 * after a failed upload, and whenever the server is reached again while a failed file waits or a take of a member who
 * can only read runs. A file the device cannot keep is uploaded and dropped as without [takes].
 */
@Suppress("TooManyFunctions") // The one owner of a take: each way it moves on or leaves the screen is a function.
class RecorderViewModel internal constructor(
    private val eventId: String?,
    private val recorder: AudioRecorder,
    private val recordings: RecordingsRepository,
    private val pageOf: suspend (eventId: String) -> RepositoryResult<String>,
    private val access: SpaceAccess? = null,
    private val takes: SpaceTakes? = null,
) : ScreenViewModel<RecorderState, RecorderAction, RecorderEffect>(RecorderState()) {
    private val readOnly: Boolean get() = access?.readOnly?.value == true
    private val take = RecorderTake(recorder, viewModelScope, { isClosed }, ::abandoned) { seconds, level ->
        update { it.copy(elapsedSeconds = seconds, levels = (it.levels + level).takeLast(RECORDER_LEVEL_COUNT)) }
    }
    private var uploadJob: Job? = null
    private var kept: CapturedAudio? = null

    /** The copy the device keeps of [kept], `null` when there is none. */
    private var held: KeptTake? = null

    /** Whether [kept] is to be the person's own because its event is gone, though it could not be handed over yet. */
    private var owed = false

    /** Reading what the device needs to keep a take. */
    private var preparing: Job? = null

    /** The question for the microphone that waits for its answer. */
    private var question: Any? = null
    private var pageId: String? = null

    init {
        followReadOnly(access) { only -> if (only && state.value.phase == RecorderPhase.FAILED) handOverKept() }
        takes?.let { device ->
            preparing = viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) { device.prepare() }
            viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) { device.lost.collect { spaceEnded() } }
            viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) {
                device.changed.conflate().collect { if (roleDecides()) access?.refreshFromServer() }
            }
        }
        viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                awaitCancellation()
            } finally {
                leave()
            }
        }
    }

    override fun onAction(action: RecorderAction) {
        if (action.ignoredBy(this, readOnly)) return
        when (action) {
            RecorderAction.Start -> start()
            RecorderAction.Pause -> setPaused(true)
            RecorderAction.Resume -> setPaused(false)
            RecorderAction.Stop -> stop()
            RecorderAction.Discard -> discard()
            RecorderAction.Retry -> retry()
            is RecorderAction.Import -> import(action.path)
        }
    }

    private fun start() {
        val phase = state.value.phase
        val free = phase == RecorderPhase.IDLE || (phase == RecorderPhase.FAILED && kept == null)
        if (question != null || !free) return
        val asked = Any()
        question = asked
        recorder.requestPermission { allowed -> if (question === asked) began(allowed) }
    }

    private fun began(allowed: Boolean) {
        question = null
        if (isClosed) return
        when {
            !allowed -> fail(RecorderProblem.PERMISSION_DENIED)
            !recorder.start() -> fail(RecorderProblem.START_FAILED)
            else -> {
                kept = null
                owed = false
                update { RecorderState(RecorderPhase.RECORDING) }
                take.begin()
            }
        }
    }

    private fun setPaused(paused: Boolean) {
        val from = if (paused) RecorderPhase.RECORDING else RecorderPhase.PAUSED
        if (state.value.phase != from) return
        if (paused) take.pause() else take.resume()
        update { it.copy(phase = if (paused) RecorderPhase.PAUSED else RecorderPhase.RECORDING) }
    }

    private fun stop() {
        val phase = state.value.phase
        if (phase != RecorderPhase.RECORDING && phase != RecorderPhase.PAUSED) return
        update { it.copy(phase = RecorderPhase.SAVING) }
        val audio = take.end()
        if (audio == null) fail(RecorderProblem.CAPTURE_FAILED) else upload(audio)
    }

    private fun discard() {
        when (state.value.phase) {
            RecorderPhase.RECORDING, RecorderPhase.PAUSED -> take.drop()
            RecorderPhase.FAILED -> throwAway()
            RecorderPhase.UPLOADING -> {
                uploadJob?.cancel()
                throwAway()
            }
            RecorderPhase.IDLE -> Unit
            RecorderPhase.SAVING -> return
        }
        question = null
        kept = null
        update { RecorderState() }
    }

    private fun throwAway() {
        kept?.let(recorder::delete)
        held?.drop()
        held = null
        owed = false
    }

    private fun retry() {
        if (!state.value.canRetry) return
        val audio = kept
        if (audio == null) start() else upload(audio)
    }

    /** The file takes the place of a recording that still waits for the microphone. */
    private fun import(path: String) {
        if (state.value.phase != RecorderPhase.IDLE) return
        question = null
        val audio = recorder.importFile(path)
        if (audio == null) fail(RecorderProblem.IMPORT_FAILED) else upload(audio)
    }

    private fun upload(audio: CapturedAudio) {
        kept = audio
        uploadJob?.cancel()
        // A file imported as the screen opens waits until the device can keep it.
        val ready = preparing?.isCompleted != false
        if (ready && keptAndHandedOver(audio)) return
        update { RecorderState(RecorderPhase.UPLOADING, audio.durationSeconds) }
        uploadJob = viewModelScope.launch {
            preparing?.join()
            if (!ready && keptAndHandedOver(audio)) return@launch
            val mine = held
            val result = answer { send(audio) }
            val taken = result is Answer.Done && result.value == Delivery.Taken
            // Before the check for cancellation: a file the space has must not be sent to the person's own place too.
            // A take that is thrown away, handed over or followed by another one is not this upload's to drop.
            if (taken && kept === audio) {
                recorder.delete(audio)
                mine?.drop()
                held = null
                kept = null
                owed = false
            }
            ensureActive()
            when (result) {
                is Answer.Done -> when (val delivery = result.value) {
                    Delivery.Taken -> {
                        update { RecorderState() }
                        emit(RecorderEffect.Uploaded)
                    }
                    is Delivery.EventGone -> eventGone(delivery.failure)
                }
                is Answer.Rejected -> if (!(leavesSpace() && handOverKept())) failUpload(result.kind)
            }
        }
    }

    private fun failUpload(failure: FailureKind?) {
        fail(RecorderProblem.UPLOAD_FAILED, failure)
        readRole()
    }

    /** The event of the take in hand is gone in a space: the rule of a lost or read-only space is asked first. */
    private fun eventGone(failure: FailureKind) {
        val handed = if (leavesSpace()) handOverKept() else handOverOwed()
        if (!handed) failUpload(failure)
    }

    private suspend fun send(audio: CapturedAudio): RepositoryResult<Delivery> {
        val event = eventId ?: return recordings.upload(audio, null).asTaken()
        val known = pageId
        return if (known != null) sendToKnownPage(audio, event, known) else sendToAskedPage(audio, event)
    }

    private suspend fun sendToKnownPage(audio: CapturedAudio, event: String, page: String): RepositoryResult<Delivery> {
        val sent = recordings.upload(audio, page)
        val kind = (sent as? RepositoryResult.Failure)?.kind
        val eventLost = kind == FailureKind.NOT_FOUND ||
            (kind == FailureKind.UNAUTHORIZED && pageOf(event).isNotFound())
        return if (kind != null && eventLost) withoutEvent(audio, kind) else sent.asTaken()
    }

    private suspend fun sendToAskedPage(audio: CapturedAudio, event: String): RepositoryResult<Delivery> =
        when (val page = pageOf(event)) {
            is RepositoryResult.Content -> {
                pageId = page.value
                val sent = recordings.upload(audio, page.value)
                if (sent.isNotFound()) withoutEvent(audio, FailureKind.NOT_FOUND) else sent.asTaken()
            }
            is RepositoryResult.Failure -> when {
                page.kind != FailureKind.NOT_FOUND -> page
                // A day of a repeating event has no item until its page was had, so there is no id to send.
                REPEATING_DAY in event -> withoutEvent(audio, page.kind)
                else -> sendToEvent(audio, event)
            }
        }

    private suspend fun sendToEvent(audio: CapturedAudio, event: String): RepositoryResult<Delivery> {
        val sent = recordings.upload(audio, event)
        val kind = (sent as? RepositoryResult.Failure)?.kind
        val eventLost = kind == FailureKind.NOT_FOUND || kind == FailureKind.UNAUTHORIZED
        return if (kind != null && eventLost) withoutEvent(audio, kind) else sent.asTaken()
    }

    /**
     * The event cannot take [audio] any more, as [failure] said: a space hands the take over; the person's own tenant
     * uploads it without an event.
     */
    private suspend fun withoutEvent(audio: CapturedAudio, failure: FailureKind): RepositoryResult<Delivery> =
        if (takes != null) {
            RepositoryResult.Content(Delivery.EventGone(failure))
        } else {
            recordings.upload(audio, null).asTaken()
        }

    /** Whether the role says where the take in hand goes: a failed one, or one of a member who could only read. */
    private fun roleDecides(): Boolean = when (state.value.phase) {
        RecorderPhase.FAILED -> kept != null
        RecorderPhase.RECORDING, RecorderPhase.PAUSED -> readOnly
        RecorderPhase.IDLE, RecorderPhase.SAVING, RecorderPhase.UPLOADING -> false
    }

    /** A file waits here: a member made a viewer meanwhile is learned of, so that leaving does not drop it. */
    private fun readRole() {
        if (takes != null && kept != null) viewModelScope.launch { access?.refreshFromServer() }
    }

    /** Keeps [audio] on the device, and hands it over at once when the space takes it no more. */
    private fun keptAndHandedOver(audio: CapturedAudio): Boolean {
        keep(audio)
        return leavesSpace() && handOverKept()
    }

    private fun lost(): Boolean = takes?.isLost() == true

    private fun leavesSpace(): Boolean = takeLeavesSpace(lost(), readOnly)

    private fun keep(audio: CapturedAudio) {
        if (held == null) held = takes?.keep(audio, eventId)
    }

    /**
     * Makes the file in hand the person's own recording, as the space takes it no more, and leaves the recorder idle;
     * `false` when the device could not keep it, so that it stays with the screen. One that cannot be written as
     * theirs is left to the outbox.
     */
    private fun handOverKept(): Boolean {
        val audio = kept
        audio?.let(::keep)
        val mine = held
        if (audio == null || mine == null) return false
        val told = !lost()
        if (!mine.handOver()) mine.handOverLater()
        handedOver(audio, told)
        return true
    }

    /**
     * Hands over the file in hand whose event is gone while the person may still write in the space, and leaves the
     * recorder idle; `false` when it could not be, so that it stays with the screen: a round of the outbox would delete
     * a take of a space they may write in.
     */
    private fun handOverOwed(): Boolean {
        owed = true
        val audio = kept
        audio?.let(::keep)
        val mine = held
        if (audio == null || mine == null || !mine.handOver()) return false
        handedOver(audio, told = false)
        return true
    }

    private fun handedOver(audio: CapturedAudio, told: Boolean) {
        uploadJob?.cancel()
        recorder.delete(audio)
        held = null
        kept = null
        owed = false
        question = null
        update { RecorderState(ownPlace = told) }
    }

    /** The server's list may no longer name the space: a lost one ends the take and hands over what there is. */
    private fun spaceEnded() {
        if (!lost()) return
        question = null
        when (state.value.phase) {
            RecorderPhase.RECORDING, RecorderPhase.PAUSED -> stop()
            RecorderPhase.IDLE, RecorderPhase.SAVING, RecorderPhase.UPLOADING, RecorderPhase.FAILED -> handOverKept()
        }
    }

    /** The screen is gone with the microphone open: the take is dropped, or in a space kept and handed over. */
    private fun abandoned() {
        val device = takes ?: return recorder.cancel()
        val audio = recorder.stop() ?: return
        device.keep(audio, eventId)?.let { if (!it.handOver()) it.handOverLater() }
        recorder.delete(audio)
    }

    /** The screen is gone with a file that did not reach the server. */
    private fun leave() {
        val audio = kept ?: return
        if (leavesSpace() || owed) {
            keep(audio)
            held?.let { if (!it.handOver()) it.handOverLater() }
        } else {
            held?.leave()
        }
        held = null
        recorder.delete(audio)
    }

    private fun fail(problem: RecorderProblem, failure: FailureKind? = null) {
        update { RecorderState(RecorderPhase.FAILED, it.elapsedSeconds, emptyList(), problem, failure) }
    }
}

/** What a day of a repeating event is named with: `<id>@<date>`. */
private const val REPEATING_DAY = '@'

/** What became of a file that was sent. */
private sealed interface Delivery {
    data object Taken : Delivery

    /** A space's event takes it no more, as [failure] said: it is to be the person's own. */
    data class EventGone(val failure: FailureKind) : Delivery
}

private fun RepositoryResult<Unit>.asTaken(): RepositoryResult<Delivery> = when (this) {
    is RepositoryResult.Content -> RepositoryResult.Content(Delivery.Taken)
    is RepositoryResult.Failure -> this
}

private fun RepositoryResult<*>.isNotFound(): Boolean =
    this is RepositoryResult.Failure && kind == FailureKind.NOT_FOUND

/** Whether a recorder [screen] drops this action: it is closed, or the member can only read and the action writes. */
private fun RecorderAction.ignoredBy(screen: ScreenViewModel<*, *, *>, readOnly: Boolean): Boolean =
    screen.isClosed || (readOnly && writes())

private fun RecorderAction.writes(): Boolean = when (this) {
    RecorderAction.Start, RecorderAction.Retry, is RecorderAction.Import -> true
    RecorderAction.Pause, RecorderAction.Resume, RecorderAction.Stop, RecorderAction.Discard -> false
}
