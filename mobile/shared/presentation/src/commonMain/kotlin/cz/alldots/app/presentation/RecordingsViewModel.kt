package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RecordingEntry
import cz.alldots.app.domain.RecordingsRepository
import cz.alldots.app.domain.SpaceAccess
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/** How long a list with a recording in process waits before it asks the server again. */
internal const val RECORDINGS_POLL_MILLIS = 5_000L

/**
 * The recordings that belong to no event or to any, newest first. A recording the server is still processing makes the
 * list read again on its own, until none is. A newer read supersedes the one before it. The screen finishes when the
 * window reports Transcripts as switched off ([switchedOff]), so it shows nothing of the app module and reads nothing
 * more. In a space ([access]) the state says whether the member can only read, who then has no recorder.
 */
class RecordingsViewModel internal constructor(
    private val recordings: RecordingsRepository,
    changes: Flow<Unit> = emptyFlow(),
    switchedOff: Flow<Set<AppModuleKey>> = emptyFlow(),
    access: SpaceAccess? = null,
) : ScreenViewModel<RecordingsState, RecordingsAction, RecordingsEffect>(
    RecordingsState(readOnly = access?.readOnly?.value == true),
) {
    private var readOnly = access?.readOnly?.value == true
    private var loadJob: Job? = null
    private var pollJob: Job? = null

    override val lifelong: (RecordingsState) -> RecordingsState
        get() = { state -> state.copy(readOnly = readOnly) }

    init {
        followReadOnly(access) { only ->
            readOnly = only
            update { it }
        }
        reloadOnChanges(changes) { onAction(RecordingsAction.Refresh) }
        finishWhenSwitchedOff(
            switchedOff,
            module = { AppModuleKey.TRANSCRIPTS.takeIf { state.value.phase == RecordingsPhase.CONTENT } },
            last = RecordingsState(RecordingsPhase.CONTENT),
            farewell = RecordingsEffect.Close,
        )
        read(showWait = true)
    }

    override fun onAction(action: RecordingsAction) {
        if (isClosed) return
        when (action) {
            RecordingsAction.Retry -> read(showWait = true)
            RecordingsAction.Refresh -> {
                val showWait = state.value.phase != RecordingsPhase.CONTENT
                read(showWait = showWait, refreshing = !showWait)
            }
            is RecordingsAction.Open -> emit(RecordingsEffect.OpenTranscript(action.recordingId))
        }
    }

    private fun read(showWait: Boolean, refreshing: Boolean = false) {
        loadJob?.cancel()
        pollJob?.cancel()
        update { if (showWait) RecordingsState() else it.copy(refreshing = refreshing) }
        loadJob = viewModelScope.launch {
            val result = answer { recordings.list(eventId = null) }
            ensureActive()
            if (finishedBySwitch(result)) return@launch
            update {
                when (result) {
                    is Answer.Done ->
                        RecordingsState(RecordingsPhase.CONTENT, null, recordings = result.value.map { it.toRow() })
                    is Answer.Rejected -> if (it.phase == RecordingsPhase.CONTENT) {
                        it.copy(refreshing = false)
                    } else {
                        RecordingsState(RecordingsPhase.ERROR, result.kind)
                    }
                }
            }
            if (state.value.recordings.any { it.processing }) schedulePoll()
        }
    }

    /** Ends the screen when [result] answers for Transcripts that the window reports as off; then it shows nothing. */
    private fun finishedBySwitch(result: Answer<List<RecordingEntry>>): Boolean = when (result) {
        is Answer.Done -> finishIfSwitchedOff(AppModuleKey.TRANSCRIPTS)
        is Answer.Rejected ->
            result.kind == FailureKind.NOT_FOUND && finishIfSwitchedOff(AppModuleKey.TRANSCRIPTS, sinceOpening = true)
    }

    private fun schedulePoll() {
        pollJob = viewModelScope.launch {
            delay(RECORDINGS_POLL_MILLIS)
            read(showWait = false)
        }
    }
}
