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
 * could not be had) stays on the device until it is retried or thrown away, or the screen is left. Leaving the screen with the microphone
 * open ends the take, and leaving it drops the file in hand, unless a space hands it over (below); the screen keeps people from leaving while [RecorderState.busy].
 *
 * In a space ([access]) a member who can only read starts, imports and retries nothing; a take they have goes on, and
 * they can throw it away. With [takes] the device keeps each file before it is uploaded, and the take is handed over
 * to the person's own recordings, once: when the person loses the space, which also ends a running or paused take and
 * is not said here, or when they can only read it at the stop or after an upload that did not succeed, which is said
 * ([RecorderState.ownPlace]). The role is read from the server after a failed upload, and whenever the server is reached again
 * while a failed file waits or a take of a member who can only read runs. A file the device cannot keep is uploaded and dropped as without [takes].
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
            // Before the check for cancellation: a file the space has must not be sent to the person's own place too.
            // A take that is thrown away, handed over or followed by another one is not this upload's to drop.
            if (result is Answer.Done && kept === audio) {
                recorder.delete(audio)
                mine?.drop()
                held = null
                kept = null
            }
            ensureActive()
            when (result) {
                is Answer.Done -> {
                    update { RecorderState() }
                    emit(RecorderEffect.Uploaded)
                }
                is Answer.Rejected ->
                    if (!(leavesSpace() && handOverKept())) {
                        fail(RecorderProblem.UPLOAD_FAILED, result.kind)
                        readRole()
                    }
            }
        }
    }

    private suspend fun send(audio: CapturedAudio): RepositoryResult<Unit> {
        val known = pageId
        val page = if (eventId == null || known != null) RepositoryResult.Content(known) else pageOf(eventId)
        return when (page) {
            is RepositoryResult.Content -> recordings.upload(audio, page.value).also { pageId = page.value }
            is RepositoryResult.Failure -> page
        }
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
     * Makes the file in hand the person's own recording and leaves the recorder idle; `false` when the device could
     * not keep it, so that it stays with the screen.
     */
    private fun handOverKept(): Boolean {
        val audio = kept
        audio?.let(::keep)
        val mine = held
        if (audio == null || mine == null) return false
        val told = !lost()
        uploadJob?.cancel()
        mine.handOver()
        recorder.delete(audio)
        held = null
        kept = null
        question = null
        update { RecorderState(ownPlace = told) }
        return true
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

    /** The screen is gone with the microphone open: the take is dropped, unless the space takes it no more. */
    private fun abandoned() {
        if (!leavesSpace()) {
            recorder.cancel()
            return
        }
        val audio = recorder.stop() ?: return
        takes?.keep(audio, eventId)?.handOver()
        recorder.delete(audio)
    }

    /** The screen is gone with a file that did not reach the server. */
    private fun leave() {
        val audio = kept ?: return
        if (leavesSpace()) {
            keep(audio)
            held?.handOver()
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

/** Whether a recorder [screen] drops this action: it is closed, or the member can only read and the action writes. */
private fun RecorderAction.ignoredBy(screen: ScreenViewModel<*, *, *>, readOnly: Boolean): Boolean =
    screen.isClosed || (readOnly && writes())

private fun RecorderAction.writes(): Boolean = when (this) {
    RecorderAction.Start, RecorderAction.Retry, is RecorderAction.Import -> true
    RecorderAction.Pause, RecorderAction.Resume, RecorderAction.Stop, RecorderAction.Discard -> false
}
