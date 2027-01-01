package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.MeetingTaskStatus
import cz.alldots.app.domain.EventAttendance
import cz.alldots.app.domain.EventAttendanceRepository
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.MeetingRepository
import cz.alldots.app.domain.MeetingSuggestion
import cz.alldots.app.domain.MeetingTask
import cz.alldots.app.domain.RecordingEntry
import cz.alldots.app.domain.RecordingsRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.TranscriptRepository
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/** What a list of the page that is not read answers. */
private val NOTHING_READ = RepositoryResult.Content(emptyList<Nothing>())

/** What the page of an event reads in one go. */
private class MeetingData(
    val event: WorkItem,
    val tasks: List<MeetingTask>,
    val suggestions: List<MeetingSuggestion>,
    val recordings: List<RecordingEntry>,
    /** `null` when it is not asked for or could not be read, which leaves what the page shows. */
    val attendance: EventAttendance?,
)

/**
 * The page of the event the calendar names [eventId]. Its first read asks the server for the event the page is
 * (`MeetingRepository.page`), and every read, task and note after it uses that event, which stays the same when the
 * calendar event moves or changes. A change is a request and the page is read again after it, so what is shown is
 * what the server holds. A change reported while one is under way waits until that ended, and the page is then read once
 * more. While a recording of the event is being processed the page reads again on its own. A newer read supersedes the
 * one before it. In a shared space ([access]) the page is the space's, Transcripts is on, and a member who can only
 * read adds and finishes nothing; a page the server refuses them stays refused. A space also gives its [attendance],
 * read with the page.
 */
class MeetingViewModel internal constructor(
    private val eventId: String,
    private val details: ItemRepository,
    private val meetings: MeetingRepository,
    private val recordings: RecordingsRepository,
    private val transcripts: TranscriptRepository,
    changes: Flow<Unit> = emptyFlow(),
    enabledAppModules: Flow<Set<AppModuleKey>> = emptyFlow(),
    private val access: SpaceAccess? = null,
    private val attendance: EventAttendanceRepository? = null,
) : ScreenViewModel<MeetingState, MeetingAction, MeetingEffect>(
    MeetingState(
        transcriptsEnabled = access != null,
        inSpace = access != null,
        readOnly = access?.readOnly?.value == true,
    ),
) {
    private var readOnly = access?.readOnly?.value == true
    private var loadJob: Job? = null
    private var pollJob: Job? = null

    /** A [MeetingAction.Refresh] came while a change was under way: a read supersedes what runs, so it follows it. */
    private var refreshAsked = false

    /** The event that is the page, once the server named it. */
    private var pageId: String? = null

    override val lifelong: (MeetingState) -> MeetingState
        get() = { state -> state.copy(inSpace = access != null, readOnly = readOnly) }

    init {
        followReadOnly(access) { only ->
            readOnly = only
            update { it }
        }
        reloadOnChanges(changes, reading = { loadJob }) { onAction(MeetingAction.Refresh) }
        followAppModule(enabledAppModules, AppModuleKey.TRANSCRIPTS, ::transcriptsSwitched)
        read(showWait = true)
    }

    override fun onAction(action: MeetingAction) {
        if (action.ignoredBy(this, readOnly)) return
        when (action) {
            MeetingAction.Retry -> read(showWait = true)
            MeetingAction.Refresh -> refresh()
            is MeetingAction.ToggleTask -> toggle(action.taskId)
            is MeetingAction.AddTask -> addTask(action.title.trim())
            is MeetingAction.AddSuggestion -> addSuggestion(action)
            is MeetingAction.OpenTask -> emit(MeetingEffect.ShowTask(action.taskId))
            is MeetingAction.OpenRecording -> emit(MeetingEffect.ShowRecording(action.recordingId))
            MeetingAction.OpenNotes -> pageId?.let { emit(MeetingEffect.ShowNotes(it)) }
            MeetingAction.OpenDetails -> emit(MeetingEffect.ShowDetails(eventId))
            MeetingAction.DismissFailure -> update { it.copy(writeFailure = null) }
        }
    }

    private fun refresh() {
        if (state.value.working) {
            refreshAsked = true
        } else {
            val showWait = state.value.phase != MeetingPhase.CONTENT
            read(showWait = showWait, refreshing = !showWait)
        }
    }

    private fun toggle(taskId: String) {
        val task = state.value.tasks.firstOrNull { it.id == taskId } ?: return
        val done = when (task.status) {
            MeetingTaskStatus.OPEN, MeetingTaskStatus.MISSED -> true
            MeetingTaskStatus.DONE -> false
            MeetingTaskStatus.DONE_ELSEWHERE, MeetingTaskStatus.MOVED -> return
        }
        change(busyTask = taskId) { meetings.setDone(taskId, done) }
    }

    private fun addTask(title: String) {
        val page = pageId
        if (title.isEmpty() || page == null) return
        change(newTask = title) { meetings.addTask(page, title) }
    }

    private fun addSuggestion(action: MeetingAction.AddSuggestion) {
        val known = state.value.suggestions.any {
            it.transcriptId == action.transcriptId && it.actionItemId == action.actionItemId
        }
        if (!known) return
        change(busySuggestion = action.transcriptId to action.actionItemId) {
            transcripts.addTask(action.transcriptId, action.actionItemId)
        }
    }

    /**
     * The suggestions and the recordings belong to Transcripts: switched on, they are read again, and switched off,
     * they leave the page and stay unread. Before the first read there is nothing to read again.
     */
    private fun transcriptsSwitched(enabled: Boolean) {
        update {
            if (enabled) {
                it.copy(transcriptsEnabled = true)
            } else {
                it.copy(transcriptsEnabled = false, suggestions = emptyList(), recordings = emptyList())
            }
        }
        if (enabled && loadJob != null) onAction(MeetingAction.Refresh)
        if (!enabled) pollJob?.cancel()
    }

    private fun read(showWait: Boolean, refreshing: Boolean = false) {
        loadJob?.cancel()
        pollJob?.cancel()
        update {
            if (showWait) MeetingState(transcriptsEnabled = it.transcriptsEnabled) else it.copy(refreshing = refreshing)
        }
        loadJob = viewModelScope.launch {
            val result = answer { load() }
            ensureActive()
            update {
                when (result) {
                    is Answer.Done -> result.value.toState(it)
                    is Answer.Rejected ->
                        if (it.phase == MeetingPhase.CONTENT) {
                            it.copy(refreshing = false)
                        } else {
                            MeetingState(
                                MeetingPhase.ERROR,
                                result.kind,
                                transcriptsEnabled = it.transcriptsEnabled,
                                pageRefused = result.kind == FailureKind.UNAUTHORIZED &&
                                    access?.readOnly?.value == true,
                            )
                        }
                }
            }
            if (state.value.recordings.any { it.processing }) schedulePoll()
        }
    }

    private fun schedulePoll() {
        pollJob = viewModelScope.launch {
            delay(RECORDINGS_POLL_MILLIS)
            read(showWait = false)
        }
    }

    /**
     * The page's event, its tasks, the suggestions and the recordings, asked together once the page is known; the
     * first failure is the answer.
     */
    private suspend fun load(): RepositoryResult<MeetingData> {
        val page = when (val known = pageId) {
            null -> when (val asked = meetings.page(eventId)) {
                is RepositoryResult.Content -> asked.value.also { pageId = it }
                is RepositoryResult.Failure -> return asked
            }
            else -> known
        }
        return coroutineScope {
            val event = async { details.load(ItemKind.EVENT, page) }
            val tasks = async { meetings.tasks(page) }
            // Transcripts routes answer not found while the app module is off, which would fail the whole page.
            val transcribed = state.value.transcriptsEnabled
            val suggestions = async { if (transcribed) meetings.suggestions(page) else NOTHING_READ }
            val recorded = async { if (transcribed) recordings.list(page) else NOTHING_READ }
            val invited = async { attendance?.attendance(page) as? RepositoryResult.Content }
            combine(event.await(), tasks.await(), suggestions.await(), recorded.await(), invited.await()?.value)
        }
    }

    /** Runs a change, then reads the page again; one that fails leaves the page as it was and says why. */
    private fun change(
        busyTask: String? = null,
        busySuggestion: Pair<String, Int>? = null,
        newTask: String? = null,
        call: suspend () -> RepositoryResult<Unit>,
    ) {
        if (state.value.working || state.value.phase != MeetingPhase.CONTENT) return
        update { current ->
            current.copy(
                working = true,
                writeFailure = null,
                refusedTask = null,
                tasks = current.tasks.map { if (it.id == busyTask) it.copy(busy = true) else it },
                suggestions = current.suggestions.map {
                    if (busySuggestion == it.transcriptId to it.actionItemId) it.copy(busy = true) else it
                },
            )
        }
        loadJob?.cancel()
        pollJob?.cancel()
        loadJob = viewModelScope.launch {
            val result = answer { call() }
            ensureActive()
            val fresh = if (result is Answer.Done) answer { load() } else null
            ensureActive()
            update { current ->
                val idle = current.copy(
                    working = false,
                    refreshing = false,
                    tasks = current.tasks.map { it.copy(busy = false) },
                    suggestions = current.suggestions.map { it.copy(busy = false) },
                )
                when {
                    result is Answer.Rejected -> idle.copy(
                        writeFailure = Failed(result.kind),
                        refusedTask = newTask,
                    )
                    fresh is Answer.Done -> fresh.value.toState(idle)
                    fresh is Answer.Rejected -> idle.copy(writeFailure = Failed(fresh.kind))
                    else -> idle
                }
            }
            if (refreshAsked) {
                refreshAsked = false
                refresh()
                return@launch
            }
            if (state.value.recordings.any { it.processing }) schedulePoll()
        }
    }
}

private fun combine(
    event: RepositoryResult<WorkItem>,
    tasks: RepositoryResult<List<MeetingTask>>,
    suggestions: RepositoryResult<List<MeetingSuggestion>>,
    recordings: RepositoryResult<List<RecordingEntry>>,
    attendance: EventAttendance?,
): RepositoryResult<MeetingData> = event.then { found ->
    tasks.then { hosted ->
        suggestions.then { offered ->
            recordings.map { recorded -> MeetingData(found, hosted, offered, recorded, attendance) }
        }
    }
}

private fun MeetingData.toState(current: MeetingState): MeetingState = current.copy(
    phase = MeetingPhase.CONTENT,
    failure = null,
    refreshing = false,
    title = event.title,
    place = event.place,
    date = event.schedule.date,
    endDate = event.schedule.endDate,
    timeFrom = event.schedule.timeFrom,
    timeTo = event.schedule.timeTo,
    projectName = event.project?.title,
    projectColor = event.project?.color,
    companyName = event.company?.title,
    people = event.people.map { MeetingPersonRow(it.id, it.title) },
    attendance = if (attendance == null) current.attendance else attendance.shownAttendance(),
    tasks = tasks.map { MeetingTaskRow(it.id, it.title, it.status, it.detail, busy = false) },
    // A read that began while Transcripts was on may end after it was switched off.
    suggestions = if (current.transcriptsEnabled) {
        suggestions.map {
            MeetingSuggestionRow(it.transcriptId, it.actionItemId, it.text, it.ownerLabel, it.due, busy = false)
        }
    } else {
        emptyList()
    },
    recordings = if (current.transcriptsEnabled) recordings.map { it.toRow() } else emptyList(),
)

/** Whether the page [screen] drops this action: it is closed, or the member can only read and the action writes. */
private fun MeetingAction.ignoredBy(screen: ScreenViewModel<*, *, *>, readOnly: Boolean): Boolean {
    val writes = when (this) {
        is MeetingAction.ToggleTask, is MeetingAction.AddTask, is MeetingAction.AddSuggestion -> true
        MeetingAction.Retry, MeetingAction.Refresh, is MeetingAction.OpenTask, is MeetingAction.OpenRecording,
        MeetingAction.OpenNotes, MeetingAction.OpenDetails, MeetingAction.DismissFailure,
        -> false
    }
    return screen.isClosed || (readOnly && writes)
}
