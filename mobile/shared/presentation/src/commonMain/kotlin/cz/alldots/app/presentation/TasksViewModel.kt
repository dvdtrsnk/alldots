package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.core.TasksTab
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.ItemChange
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
 * The Tasks screen: one list for every start ([TasksStart]). The tab decides what is asked of the server; the filter
 * and the hidden done tasks only change what is shown of it. A write shows at once and is undone with a notice when it
 * fails; a newer load supersedes an older one, and so does closing the screen.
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
    ),
) {
    private var loaded: List<WorkItem> = emptyList()
    private var catalog = TasksCatalog()
    private var loadJob: Job? = null
    private val writes = Mutex()

    /** Writes shown on the rows that have not been answered yet. */
    private var pendingWrites = 0

    private val written = WrittenTasks()

    init {
        load(silent = false)
        viewModelScope.launch { dependencies.changes.events.collect { load(silent = true, freshCatalog = true) } }
    }

    override fun onAction(action: TasksAction) {
        if (isClosed) return
        when (action) {
            is TasksAction.SelectTab -> if (action.tab != state.value.tab) {
                update { it.copy(tab = action.tab) }
                load(silent = false)
            }
            TasksAction.ToggleHideDone, is TasksAction.SetProject, is TasksAction.SetFlaggedOnly,
            is TasksAction.SetIncludeSubprojects, TasksAction.ClearFilters,
            -> update { shaped(it.after(action)) }
            TasksAction.Retry -> load(silent = false)
            TasksAction.Refresh -> load(silent = true)
            is TasksAction.ToggleDone -> toggleDone(action.taskId)
            is TasksAction.SkipTask -> skip(action.taskId)
            is TasksAction.Rename -> rename(action.taskId, singleLineTitle(action.title))
            is TasksAction.Add -> add(singleLineTitle(action.title))
            is TasksAction.OpenDetails -> emit(TasksEffect.OpenDetails(action.taskId))
            TasksAction.DismissNotice -> update { it.copy(notice = null) }
        }
    }

    private fun shaped(next: TasksState): TasksState = next.shaped(loaded, catalog, today())

    /** A change made elsewhere can be a project created or renamed, so [freshCatalog] reads the projects again. */
    private fun load(silent: Boolean, freshCatalog: Boolean = false) {
        loadJob?.cancel()
        if (!silent) update { it.copy(phase = TasksPhase.LOADING, failure = null) }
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
                    if (silent) {
                        it.copy(notice = result.kind)
                    } else {
                        it.copy(phase = TasksPhase.ERROR, failure = result.kind)
                    }
                }
                is RepositoryResult.Content -> {
                    loaded = result.value.map(written::notOlderThan)
                    update { shaped(it.copy(phase = TasksPhase.CONTENT, failure = null)) }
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
            dependencies.tasks.tasks(tab.scope())
        }
    }

    private fun skip(taskId: String) {
        val task = loaded.firstOrNull { it.id == taskId } ?: return
        write(task, ItemChange.WontDo, reload = true) { it.copy(status = TaskStatus.WONT_DO) }
    }

    private fun toggleDone(taskId: String) {
        val task = loaded.firstOrNull { it.id == taskId } ?: return
        val done = task.status == TaskStatus.NOT_DONE || task.status == TaskStatus.MISSED
        write(task, ItemChange.Done(done), reload = true) {
            it.copy(status = if (done) TaskStatus.DONE else TaskStatus.NOT_DONE)
        }
    }

    private fun rename(taskId: String, title: String) {
        val task = loaded.firstOrNull { it.id == taskId } ?: return
        if (title.isEmpty() || title == task.title) return
        write(task, ItemChange.Title(title), reload = false) { it.copy(title = title) }
    }

    private fun write(task: WorkItem, change: ItemChange, reload: Boolean, optimistic: (WorkItem) -> WorkItem) {
        replace(optimistic(task))
        pendingWrites += 1
        viewModelScope.launch {
            val result = writes.withLock {
                val current = loaded.firstOrNull { it.id == task.id }
                if (current == null) {
                    pendingWrites -= 1
                    return@withLock null
                }
                val written = try {
                    dependencies.items.update(current, change)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    RepositoryResult.Failure(FailureKind.UNAVAILABLE)
                }
                pendingWrites -= 1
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
                is RepositoryResult.Content -> if (reload) load(silent = true)
            }
        }
    }

    private fun add(title: String) {
        if (title.isEmpty()) return
        val state = state.value
        val draft = NewTask(title, today(), state.projectId)
        viewModelScope.launch {
            val result = try {
                dependencies.tasks.create(draft)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            ensureActive()
            when (result) {
                is RepositoryResult.Failure -> update { it.copy(notice = result.kind) }
                is RepositoryResult.Content -> load(silent = true)
            }
        }
    }

    private fun replace(task: WorkItem) {
        loaded = loaded.map { if (it.id == task.id) task else it }
        update { shaped(it) }
    }
}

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
