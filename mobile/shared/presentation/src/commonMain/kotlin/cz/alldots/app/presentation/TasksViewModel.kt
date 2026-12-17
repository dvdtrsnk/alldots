package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.TasksTab
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.IsoDate
import cz.alldots.app.domain.ItemChanges
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.NewTask
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.TaskRepository
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.map
import cz.alldots.app.domain.singleLineTitle
import cz.alldots.app.domain.then
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Where the Tasks screen starts: a tab and, for the list a project links to, a filter. The list of a project holds the
 * tasks of its subprojects too unless [includeSubprojects] is `false`.
 */
data class TasksStart(
    val tab: TasksTab = TasksTab.TODAY,
    val hideDone: Boolean = false,
    val projectId: String? = null,
    val includeSubprojects: Boolean = true,
)

/** What the Tasks screen is made of: the task repository, its writes and the catalog of projects. */
internal class TasksDependencies(
    val tasks: TaskRepository,
    val items: ItemRepository,
    val catalog: CatalogRepository,
    val changes: ItemChanges,
)

/**
 * The Tasks screen: one list for every start ([TasksStart]). The tab decides what is asked of the server; the filter,
 * the search and the hidden done tasks only change what is shown of it. Switching the tab keeps the list on screen
 * until the tasks of the new tab arrive. A task closed while done tasks are hidden stays a moment before it leaves. A
 * write shows at once and is undone with a notice when it fails; a newer load supersedes an older one, and so does
 * closing the screen.
 */
class TasksViewModel internal constructor(
    private val dependencies: TasksDependencies,
    private val today: () -> String,
    start: TasksStart,
) : ScreenViewModel<TasksState, TasksAction, TasksEffect>(
    TasksState(
        tab = start.tab,
        hideDone = start.hideDone,
        projectId = start.projectId,
        includeSubprojects = start.includeSubprojects,
        newTaskDate = start.tab.newTaskDate(today()),
    ),
) {
    private var loaded: List<WorkItem> = emptyList()
    private var catalog = TasksCatalog()
    private var loadJob: Job? = null
    private val writes = Mutex()

    /** Writes shown on the rows that have not been answered yet. */
    private var pendingWrites = 0

    /** Tasks created that the server has not answered yet. */
    private var pendingCreates = 0

    private val written = WrittenTasks()
    private val undoing = TaskUndo(
        dependencies.items,
        loaded = { loaded },
        stored = { task, against ->
            written.record(task.id, against, task)
            if (loaded.any { it.id == task.id }) replace(task)
        },
    )

    /** Tasks closed a moment ago that stay in the list for [LINGER_MILLIS] while done tasks are hidden. */
    private val lingering = Momentary<String>(viewModelScope, LINGER_MILLIS) { update { shaped(it) } }

    /** The task deleted last, offered back for [UNDO_MILLIS]. */
    private val deletedOffer = Momentary<DeletedTask>(viewModelScope, UNDO_MILLIS) { gone ->
        update { if (it.deleted == gone) it.copy(deleted = null) else it }
    }

    init {
        load(Load.SCREEN)
        viewModelScope.launch { dependencies.changes.events.collect { load(Load.QUIET, freshCatalog = true) } }
    }

    override fun onAction(action: TasksAction) {
        if (isClosed) return
        when (action) {
            is TasksAction.SelectTab -> if (action.tab != state.value.tab) {
                update { it.copy(tab = action.tab, newTaskDate = action.tab.newTaskDate(today())) }
                load(Load.TAB)
            }
            TasksAction.ToggleHideDone, is TasksAction.SetProject, is TasksAction.SetFlaggedOnly,
            is TasksAction.SetIncludeSubprojects, TasksAction.ClearFilters, is TasksAction.Search,
            -> update { shaped(it.after(action)) }
            TasksAction.Retry -> load(Load.SCREEN)
            TasksAction.Refresh -> load(Load.QUIET)
            is TasksAction.ToggleDone, is TasksAction.SkipTask, is TasksAction.Rename, is TasksAction.SetNotes,
            is TasksAction.FlagTask, is TasksAction.Reschedule, is TasksAction.MoveToProject,
            is TasksAction.IndentTask, is TasksAction.OutdentTask, is TasksAction.MoveTask,
            is TasksAction.Batch,
            -> Gesture(action.taskWrites(loaded, catalog.projects, state.value.groups, IsoDate.parse(today()))).write()
            is TasksAction.DeleteTask -> trash(action)
            TasksAction.Undo, TasksAction.Redo -> replay(back = action == TasksAction.Undo)
            is TasksAction.Add -> add(action)
            is TasksAction.OpenDetails -> viewModelScope.launch {
                // The details show what the person just changed once the writes asked for before are answered.
                writes.withLock { }
                ensureActive()
                emit(TasksEffect.OpenDetails(action.taskId))
            }
            TasksAction.DismissNotice -> update { it.copy(notice = null) }
        }
    }

    private fun shaped(next: TasksState): TasksState = next.shaped(loaded, catalog, today(), lingering.keys)

    private fun publishSaving() {
        val saving = pendingWrites > 0 || pendingCreates > 0
        if (saving != state.value.saving) update { it.copy(saving = saving) }
    }

    /**
     * How a load shows: [SCREEN] replaces the list with the loading screen, [TAB] keeps the list while the tasks of a
     * new tab arrive, and [QUIET] shows nothing until the answer and reports a failure as a notice.
     */
    private enum class Load { SCREEN, TAB, QUIET }

    /** A change made elsewhere can be a project created or renamed, so [freshCatalog] reads the projects again. */
    private fun load(mode: Load, freshCatalog: Boolean = false) {
        loadJob?.cancel()
        when (mode) {
            Load.SCREEN -> update { it.copy(phase = TasksPhase.LOADING, failure = null, switching = false) }
            Load.TAB -> update { it.copy(switching = true) }
            Load.QUIET -> Unit
        }
        val tab = state.value.tab
        loadJob = viewModelScope.launch {
            val result = try {
                dependencies.fetch(tab, catalog.takeIf { !freshCatalog && it.projects.isNotEmpty() })
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            ensureActive()
            when (result) {
                is RepositoryResult.Failure -> update {
                    when (mode) {
                        Load.QUIET -> it.copy(notice = result.kind)
                        Load.SCREEN, Load.TAB ->
                            it.copy(phase = TasksPhase.ERROR, failure = result.kind, switching = false)
                    }
                }
                is RepositoryResult.Content -> {
                    catalog = result.value.catalog
                    loaded = result.value.tasks.map(written::notOlderThan)
                    update { shaped(it.copy(phase = TasksPhase.CONTENT, failure = null, switching = false)) }
                }
            }
        }
    }

    private fun write(edit: TaskWrite, gesture: Gesture) {
        val task = edit.task
        if (edit.lingers) lingering.start(task.id)
        replace(edit.optimistic(task))
        pendingWrites += 1
        publishSaving()
        viewModelScope.launch {
            val result = writes.withLock {
                val current = loaded.firstOrNull { it.id == task.id }
                if (current == null) {
                    pendingWrites -= 1
                    publishSaving()
                    return@withLock null
                }
                val written = try {
                    dependencies.items.update(current, edit.change)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    RepositoryResult.Failure(FailureKind.UNAVAILABLE)
                }
                pendingWrites -= 1
                publishSaving()
                // The next queued write reads the version this one left, so it is taken before the lock is released;
                // while later writes wait, the row keeps what they show.
                if (written is RepositoryResult.Content) {
                    this@TasksViewModel.written.record(task.id, current.version, written.value)
                    val latest = loaded.firstOrNull { it.id == task.id }?.takeIf { pendingWrites > 0 }
                    replace(latest?.copy(version = written.value.version) ?: written.value)
                }
                written
            }
            ensureActive()
            gesture.settled(edit, stored = result is RepositoryResult.Content)
            when (result) {
                null -> Unit
                is RepositoryResult.Failure -> {
                    replace(task)
                    update { it.copy(notice = result.kind) }
                }
                is RepositoryResult.Content -> if (edit.reload) load(Load.QUIET)
            }
        }
    }

    /**
     * Deletes the task [action] names. A delete takes the task and the loaded tasks below it out of the list at once
     * and moves the task to the trash, which takes the tasks below it along; the deleted task is then offered back for
     * [UNDO_MILLIS], and a failed delete puts the tasks back with a notice.
     */
    private fun trash(action: TasksAction.DeleteTask) {
        val removed = loaded.withDescendantsOf(action.taskId)
        val task = removed.firstOrNull() ?: return
        val removedIds = removed.mapTo(mutableSetOf()) { it.id }
        loaded = loaded.filterNot { it.id in removedIds }
        deletedOffer.clear()
        update { shaped(it.copy(deleted = null)) }
        serverWrite(
            call = { dependencies.items.delete(task.kind, task.id) },
            failed = { kind ->
                val back = removed.filter { gone -> loaded.none { it.id == gone.id } }
                loaded = loaded + back
                update { shaped(it.copy(notice = kind)) }
            },
            done = {
                record(
                    UndoStep(
                        UndoKind.DELETE_TASK,
                        undo = listOf(UndoOp.Restore(task.id)),
                        redo = listOf(UndoOp.Delete(task.kind, task.id)),
                    ),
                )
                val deleted = DeletedTask(task.id, task.title)
                update { it.copy(deleted = deleted) }
                deletedOffer.start(deleted)
            },
        )
    }

    /** Takes back the newest step, or repeats the newest one taken back; a step is kept where it is until stored. */
    private fun replay(back: Boolean) {
        val journal = undoing.journal
        val step = (if (back) journal.takeUndo() else journal.takeRedo()) ?: return
        deletedOffer.clear()
        if (state.value.deleted != null) update { it.copy(deleted = null) }
        serverWrite(
            call = { undoing.run(if (back) step.undo else step.redo) },
            failed = { kind ->
                if (back) journal.putBackUndo(step) else journal.putBackRedo(step)
                update { it.copy(notice = kind) }
            },
            done = { if (back) journal.undone(step) else journal.redone(step) },
        )
    }

    /** Stores [step] as the newest, so the offer to bring back the task deleted last ends: it is no longer the newest. */
    private fun record(step: UndoStep) {
        undoing.journal.record(step)
        deletedOffer.clear()
        if (state.value.deleted != null) update { it.copy(deleted = null) }
        emit(TasksEffect.UndoRecorded(step.kind))
    }

    /**
     * Sends [call] after the writes asked for before, shown as saving until it is answered; then [done] and a quiet
     * load, or [failed] with what went wrong.
     */
    private fun serverWrite(
        call: suspend () -> RepositoryResult<Unit>,
        failed: (FailureKind) -> Unit,
        done: () -> Unit,
    ) {
        pendingWrites += 1
        publishSaving()
        viewModelScope.launch {
            val result = writes.withLock {
                val answer = try {
                    call()
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    RepositoryResult.Failure(FailureKind.UNAVAILABLE)
                }
                pendingWrites -= 1
                publishSaving()
                answer
            }
            ensureActive()
            when (result) {
                is RepositoryResult.Failure -> failed(result.kind)
                is RepositoryResult.Content -> {
                    done()
                    load(Load.QUIET)
                }
            }
        }
    }

    private fun add(action: TasksAction.Add) {
        val title = singleLineTitle(action.title)
        if (title.isEmpty()) return
        val draft = NewTask(
            title = title,
            date = action.date,
            projectId = action.projectId,
            timeFrom = action.timeFrom.takeIf { action.date != null },
            flagged = action.flagged,
            description = action.notes.trim(),
        )
        pendingCreates += 1
        publishSaving()
        viewModelScope.launch {
            val result = try {
                dependencies.tasks.create(draft)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            pendingCreates -= 1
            publishSaving()
            ensureActive()
            when (result) {
                is RepositoryResult.Failure -> update { it.copy(notice = result.kind) }
                is RepositoryResult.Content -> {
                    val created = result.value
                    record(
                        UndoStep(
                            UndoKind.ADD_TASK,
                            undo = listOf(UndoOp.Delete(created.kind, created.id)),
                            redo = listOf(UndoOp.Restore(created.id)),
                        ),
                    )
                    load(Load.QUIET)
                    if (action.openDetails) emit(TasksEffect.OpenDetails(created.id))
                }
            }
        }
    }

    private fun replace(task: WorkItem) {
        loaded = loaded.map { if (it.id == task.id) task else it }
        update { shaped(it) }
    }

    /**
     * The [edits] one gesture wrote. Once every one of them is stored, and each can be taken back, they are one step
     * of the journal; a write that failed or cannot be taken back leaves none.
     */
    private inner class Gesture(private val edits: List<TaskWrite>) {
        private var open = edits.size
        private var recordable = edits.all { it.inverse != null }
        private val forward = mutableListOf<UndoOp>()
        private val backward = ArrayDeque<UndoOp>()

        fun write() = edits.forEach { write(it, this) }

        fun settled(edit: TaskWrite, stored: Boolean) {
            val inverse = edit.inverse
            if (stored && inverse != null) {
                forward += UndoOp.Change(edit.task.kind, edit.task.id, edit.change)
                backward.addFirst(UndoOp.Change(edit.task.kind, edit.task.id, inverse))
            } else {
                recordable = false
            }
            open -= 1
            if (open == 0 && recordable && forward.isNotEmpty()) record(UndoStep(kind(), backward.toList(), forward))
        }

        private fun kind(): UndoKind = edits.mapNotNull { it.undoKind }.distinct().singleOrNull() ?: UndoKind.EDIT_TASK
    }
}

/** The projects the tasks are filtered by and the tasks of a tab, as one answer. */
private class Fetched(val catalog: TasksCatalog, val tasks: List<WorkItem>)

/** Reads the tasks of [tab], and the projects too unless the [known] ones are given. */
private suspend fun TasksDependencies.fetch(tab: TasksTab, known: TasksCatalog?): RepositoryResult<Fetched> {
    val prepared = if (known != null) {
        RepositoryResult.Content(known)
    } else {
        catalog.projects().then { projects ->
            catalog.projectTree().map { tree -> TasksCatalog(projects, tree) }
        }
    }
    return prepared.then { ready -> tasks.tasks(tab.scope()).map { Fetched(ready, it) } }
}

private const val LINGER_MILLIS = 1_500L

/** How long a deleted task is offered back. */
private const val UNDO_MILLIS = 5_000L

private fun TasksTab.scope(): TaskScope = when (this) {
    TasksTab.TODAY -> TaskScope.TODAY
    TasksTab.PLANNED -> TaskScope.PLANNED
    TasksTab.ALL -> TaskScope.ALL
}

/**
 * What the last answered write of each task left, with every version the writes of the task were made against. A
 * list read right after a write can still answer the task as it was before any of them (the device answers at once
 * and reads again behind), so a row keeps what the last write left until a read names a version no write was made
 * against.
 */
private class WrittenTasks {
    private class Written(val against: MutableSet<String>, var after: WorkItem)

    private val byId = mutableMapOf<String, Written>()

    fun record(taskId: String, writtenAgainst: String, after: WorkItem) {
        val written = byId.getOrPut(taskId) { Written(mutableSetOf(), after) }
        written.against += writtenAgainst
        written.after = after
    }

    fun notOlderThan(read: WorkItem): WorkItem {
        val written = byId[read.id]
        return when {
            written == null -> read
            read.version in written.against -> written.after
            else -> {
                byId.remove(read.id)
                read
            }
        }
    }
}
