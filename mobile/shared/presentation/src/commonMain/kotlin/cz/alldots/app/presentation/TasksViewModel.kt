package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.TasksTab
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.HabitsRepository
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
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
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
    val habits: HabitsRepository,
    val enabledAppModules: Flow<Set<AppModuleKey>> = emptyFlow(),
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

    /** The series tracked as habits and still running; the last read is kept when a later one fails. */
    private var habitSeries: Set<String> = emptySet()
    private var loadJob: Job? = null
    private val writes = Mutex()

    /** Writes shown on the rows that have not been answered yet. */
    private var pendingWrites = 0

    /** Tasks created that the server has not answered yet. */
    private var pendingCreates = 0

    private val written = WrittenTasks()

    /** Tasks closed a moment ago that stay in the list for [LINGER_MILLIS] while done tasks are hidden. */
    private val lingering = Momentary<String>(viewModelScope, LINGER_MILLIS) { update { shaped(it) } }

    /** The task deleted last, offered back for [UNDO_MILLIS]. */
    private val deletedOffer = Momentary<DeletedTask>(viewModelScope, UNDO_MILLIS) { gone ->
        update { if (it.deleted == gone) it.copy(deleted = null) else it }
    }

    init {
        load(Load.SCREEN)
        followAppModule(dependencies.enabledAppModules, AppModuleKey.HABITS) { enabled ->
            update { shaped(it.copy(habitsEnabled = enabled)) }
            if (enabled) {
                viewModelScope.launch {
                    val running = dependencies.habits.runningSeries() ?: return@launch
                    habitSeries = running
                    update { shaped(it) }
                }
            }
        }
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
            is TasksAction.SetHabitsOnly, is TasksAction.SetIncludeSubprojects, TasksAction.ClearFilters,
            is TasksAction.Search,
            -> update { shaped(it.after(action)) }
            TasksAction.Retry -> load(Load.SCREEN)
            TasksAction.Refresh -> load(Load.QUIET)
            is TasksAction.ToggleDone, is TasksAction.SkipTask, is TasksAction.Rename, is TasksAction.SetNotes,
            is TasksAction.FlagTask, is TasksAction.Reschedule, is TasksAction.MoveToProject,
            is TasksAction.IndentTask, is TasksAction.OutdentTask, is TasksAction.MoveTask,
            -> action.taskWrites(loaded, catalog.projects, state.value.groups, IsoDate.parse(today())).forEach(::write)
            is TasksAction.DeleteTask, TasksAction.UndoDelete -> trash(action)
            is TasksAction.Add -> add(action)
            is TasksAction.OpenDetails -> openDetails(action.taskId)
            TasksAction.DismissNotice -> update { it.copy(notice = null) }
        }
    }

    /** While Habits is off no row is marked and the habit filter is off with it, whatever it was set to. */
    private fun shaped(next: TasksState): TasksState {
        val habits = if (next.habitsEnabled) habitSeries else emptySet()
        return next.copy(habitsOnly = next.habitsOnly && next.habitsEnabled)
            .shaped(loaded, catalog, today(), lingering.keys, habits)
    }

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
                fetch(tab, freshCatalog)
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
                    loaded = result.value.map(written::notOlderThan)
                    update { shaped(it.copy(phase = TasksPhase.CONTENT, failure = null, switching = false)) }
                }
            }
        }
    }

    private suspend fun fetch(tab: TasksTab, freshCatalog: Boolean): RepositoryResult<List<WorkItem>> {
        val known = catalog.projects.isNotEmpty() && !freshCatalog
        val prepared = if (known) {
            RepositoryResult.Content(catalog)
        } else {
            dependencies.catalog.projects().then { projects ->
                dependencies.catalog.projectTree().map { tree -> TasksCatalog(projects, tree) }
            }
        }
        return prepared.then { ready ->
            catalog = ready
            habitSeries = if (state.value.habitsEnabled) {
                dependencies.habits.runningSeries() ?: habitSeries
            } else {
                emptySet()
            }
            dependencies.tasks.tasks(tab.scope())
        }
    }

    /** Opens the details once the writes asked for before are answered, so they show what the person just changed. */
    private fun openDetails(taskId: String) {
        viewModelScope.launch {
            writes.withLock { }
            ensureActive()
            emit(TasksEffect.OpenDetails(taskId))
        }
    }

    private fun write(edit: TaskWrite) {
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
     * Deletes the task [action] names, or restores the task deleted last while it is still offered back. A delete takes
     * the task and the loaded tasks below it out of the list at once and moves the task to the trash, which takes the
     * tasks below it along; the deleted task is then offered back for [UNDO_MILLIS], and a failed delete puts the tasks
     * back with a notice.
     */
    private fun trash(action: TasksAction) {
        if (action is TasksAction.DeleteTask) {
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
                    val deleted = DeletedTask(task.id, task.title)
                    update { it.copy(deleted = deleted) }
                    deletedOffer.start(deleted)
                },
            )
        } else {
            val deleted = state.value.deleted ?: return
            deletedOffer.clear()
            update { it.copy(deleted = null) }
            serverWrite(
                call = { dependencies.items.restore(deleted.id) },
                failed = { kind -> update { it.copy(notice = kind) } },
                done = {},
            )
        }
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
                    load(Load.QUIET)
                    if (action.openDetails) emit(TasksEffect.OpenDetails(result.value.id))
                }
            }
        }
    }

    private fun replace(task: WorkItem) {
        loaded = loaded.map { if (it.id == task.id) task else it }
        update { shaped(it) }
    }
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
