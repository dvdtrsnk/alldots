package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AudioRecorder
import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RecordingsRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.ensureActive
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
 * open ends the take and drops it; the screen keeps people from leaving while [RecorderState.busy]. In a space
 * ([access]) a member who can only read starts, imports, sends and retries nothing; they can still throw a take away.
 */
class RecorderViewModel internal constructor(
    private val eventId: String?,
    private val recorder: AudioRecorder,
    private val recordings: RecordingsRepository,
    private val pageOf: suspend (eventId: String) -> RepositoryResult<String>,
    access: SpaceAccess? = null,
) : ScreenViewModel<RecorderState, RecorderAction, RecorderEffect>(RecorderState()) {
    private var readOnly = access?.readOnly?.value == true
    private val take = RecorderTake(recorder, viewModelScope, { isClosed }) { seconds, level ->
        update { it.copy(elapsedSeconds = seconds, levels = (it.levels + level).takeLast(RECORDER_LEVEL_COUNT)) }
    }
    private var uploadJob: Job? = null
    private var kept: CapturedAudio? = null

    /** The question for the microphone that waits for its answer. */
    private var question: Any? = null
    private var pageId: String? = null

    init {
        followReadOnly(access) { only -> readOnly = only }
        viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                awaitCancellation()
            } finally {
                kept?.let(recorder::delete)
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
            RecorderPhase.FAILED -> kept?.let(recorder::delete)
            RecorderPhase.UPLOADING -> {
                uploadJob?.cancel()
                kept?.let(recorder::delete)
            }
            RecorderPhase.IDLE -> Unit
            RecorderPhase.SAVING -> return
        }
        question = null
        kept = null
        update { RecorderState() }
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
        update { RecorderState(RecorderPhase.UPLOADING, audio.durationSeconds) }
        uploadJob?.cancel()
        uploadJob = viewModelScope.launch {
            val result = answer { send(audio) }
            ensureActive()
            when (result) {
                is Answer.Done -> {
                    recorder.delete(audio)
                    kept = null
                    update { RecorderState() }
                    emit(RecorderEffect.Uploaded)
                }
                is Answer.Rejected -> fail(RecorderProblem.UPLOAD_FAILED, result.kind)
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

    private fun fail(problem: RecorderProblem, failure: FailureKind? = null) {
        update { RecorderState(RecorderPhase.FAILED, it.elapsedSeconds, emptyList(), problem, failure) }
    }
}

/** Whether a recorder [screen] drops this action: it is closed, or the member can only read and the action writes. */
private fun RecorderAction.ignoredBy(screen: ScreenViewModel<*, *, *>, readOnly: Boolean): Boolean =
    screen.isClosed || (readOnly && writes())

private fun RecorderAction.writes(): Boolean = when (this) {
    RecorderAction.Start, RecorderAction.Stop, RecorderAction.Retry, is RecorderAction.Import -> true
    RecorderAction.Pause, RecorderAction.Resume, RecorderAction.Discard -> false
}
