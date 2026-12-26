package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.TasksTab
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.HabitsRepository
import cz.alldots.app.domain.IsoDate
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemChanges
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.NewTask
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceDirectory
import cz.alldots.app.domain.TaskLists
import cz.alldots.app.domain.TaskRepository
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.assigneesOfNew
import cz.alldots.app.domain.map
import cz.alldots.app.domain.movesToAnotherTenant
import cz.alldots.app.domain.singleLineTitle
import cz.alldots.app.domain.spaceId
import cz.alldots.app.domain.then
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.drop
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
    val undo: UndoCenter,
    val enabledAppModules: Flow<Set<AppModuleKey>> = emptyFlow(),
    val access: SpaceAccess? = null,
    val directory: SpaceDirectory? = null,
    /**
     * The tasks of the person's own tenant and of every shared project as one list; `null` for the list of one space.
     */
    val lists: TaskLists? = null,
    /** The id of each space the person lost, once. */
    val lostSpaces: Flow<String> = emptyFlow(),
    /** The server's changes to the items of the spaces, which every tab of the personal screen follows. */
    val spaceChanges: Flow<Unit> = emptyFlow(),
    /** Moves a task between tenants; `null` where there is one tenant only. */
    val moves: ItemMoveRepository? = null,
    val tenants: ItemTenants = ItemTenants(),
    /** The signed-in person. */
    val me: () -> String? = { null },
    /** The members of a space, to put names to the assignees. */
    val directoryOf: (String) -> SpaceDirectory? = { null },
)

/**
 * The Tasks screen: one list for every start ([TasksStart]). The tab decides what is asked of the server; the filter,
 * the search and the hidden done tasks only change what is shown of it. Switching the tab keeps the list on screen
 * until the tasks of the new tab arrive. A task closed while done tasks are hidden stays a moment before it leaves. A
 * write shows at once and is undone with a notice when it fails; a newer load supersedes an older one, and so does
 * closing the screen. The personal screen lists the tasks of the person's own tenant and of every shared project as one
 * list; each task changes in the tenant that holds it, a viewer's takes nothing but a new place in the order, and a
 * shared project that does not answer is named in the state while the others show. Choosing a project of another tenant
 * moves the task through [ItemMoveFlow], one task after another.
 */
@Suppress("TooManyFunctions") // The one owner of the list: each way it is read, written and shown is a function.
class TasksViewModel internal constructor(
    private val dependencies: TasksDependencies,
    private val today: () -> String,
    start: TasksStart,
) : ScreenViewModel<TasksState, TasksAction, TasksEffect>(
    TasksState(
        tab = start.tab.availableTo(dependencies),
        hideDone = start.hideDone,
        projectId = start.projectId,
        includeSubprojects = start.includeSubprojects,
        newTaskDate = start.tab.availableTo(dependencies).newTaskDate(today()),
        inSpace = dependencies.access != null,
    ),
) {
    private var readOnly = dependencies.access?.readOnly?.value == true

    private var loaded: List<WorkItem> = emptyList()
    private var catalog = TasksCatalog()

    /** The series tracked as habits and still running; the last read is kept when a later one fails. */
    private var habitSeries: Set<String> = emptySet()
    private var loadJob: Job? = null

    /** Whether a change asked for the projects to be read again and no load has read them since. */
    private var catalogStale = false
    private val writes = Mutex()

    /** The names of the members of each shared space, read once for the life of the screen. */
    private val names = mutableMapOf<String, MemberNames>()
    private var namesJob: Job? = null

    /** The tasks created here without a choice of assignees, which are the person's until a read names others. */
    private val defaulted = mutableSetOf<String>()

    /** The moves that wait for the one before them to end. */
    private val moveQueue = ArrayDeque<PendingMove>()
    private var moving: PendingMove? = null
    private val moveFlow: ItemMoveFlow? = dependencies.moves?.let { moves ->
        ItemMoveFlow(
            viewModelScope,
            moves,
            show = { view -> update { it.copy(move = view) } },
            moved = { itemId, to -> moved(itemId, to) },
        )
    }

    /** Writes shown on the rows that have not been answered yet. */
    private var pendingWrites = 0

    /** Tasks created that the server has not answered yet. */
    private var pendingCreates = 0

    private val written = WrittenTasks()

    /** What the answers and the reads left that came while later writes waited. */
    private val answered = AnsweredWrites()
    private val itemUndo = ItemUndo(dependencies.items, dependencies.undo)

    /** The [UndoCenter.revision] the delete offered back made; a newer change ends the offer. */
    private var deletedRevision = 0L

    /** Tasks closed a moment ago that stay in the list for [LINGER_MILLIS] while done tasks are hidden. */
    private val lingering = Momentary<String>(viewModelScope, LINGER_MILLIS) { update { shaped(it) } }

    /** The task deleted last, offered back for [UNDO_MILLIS]. */
    private val deletedOffer = Momentary<DeletedTask>(viewModelScope, UNDO_MILLIS) { gone ->
        update { if (it.deleted == gone) it.copy(deleted = null) else it }
    }

    init {
        followReadOnly(dependencies.access) { only ->
            readOnly = only
            update { it }
        }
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
        viewModelScope.launch { dependencies.spaceChanges.collect { load(Load.QUIET) } }
        viewModelScope.launch {
            dependencies.lostSpaces.collect { spaceId ->
                loaded = loaded.filterNot { it.tenant.spaceId == spaceId }
                update { shaped(it) }
                // The project may have come back to the person.
                load(Load.QUIET, freshCatalog = true)
            }
        }
        viewModelScope.launch { dependencies.undo.replays.drop(1).collect { load(Load.QUIET, freshCatalog = true) } }
        viewModelScope.launch {
            dependencies.undo.revision.collect { revision ->
                if (revision != deletedRevision && state.value.deleted != null) {
                    deletedOffer.clear()
                    update { it.copy(deleted = null) }
                }
            }
        }
    }

    override val lifelong: (TasksState) -> TasksState
        get() = { state ->
            state.copy(inSpace = dependencies.access != null, readOnly = readOnly, me = dependencies.me())
        }

    override fun onAction(action: TasksAction) {
        if (isClosed || drops(action)) return
        when (action) {
            is TasksAction.SelectTab -> selectTab(action.tab)
            TasksAction.ToggleHideDone, is TasksAction.SetProject, is TasksAction.SetFlaggedOnly,
            is TasksAction.SetHabitsOnly, is TasksAction.SetIncludeSubprojects, TasksAction.ClearFilters,
            is TasksAction.Search, is TasksAction.SetAssignedToMeOnly, TasksAction.DismissNotice,
            -> update { shaped(it.after(action)) }
            TasksAction.Retry -> load(Load.SCREEN)
            TasksAction.Refresh -> load(Load.QUIET)
            is TasksAction.ToggleDone, is TasksAction.SkipTask, is TasksAction.Rename, is TasksAction.SetNotes,
            is TasksAction.FlagTask, is TasksAction.Reschedule, is TasksAction.MoveToProject,
            is TasksAction.IndentTask, is TasksAction.OutdentTask, is TasksAction.MoveTask,
            is TasksAction.MoveTasks, is TasksAction.Batch, is TasksAction.SetAssignees,
            -> change(action)
            TasksAction.ConfirmMove -> confirmMove()
            TasksAction.DismissMove -> dismissMove()
            is TasksAction.DeleteTask -> trash(listOf(action.taskId))
            is TasksAction.DeleteTasks -> trash(action.taskIds)
            is TasksAction.Add -> add(action)
            is TasksAction.OpenDetails -> openDetails(action.taskId)
        }
    }

    private fun openDetails(taskId: String) {
        viewModelScope.launch {
            // The details show what the person just changed once the writes asked for before are answered.
            writes.withLock { }
            ensureActive()
            val tenant = loaded.named(taskId)?.tenant ?: dependencies.tenants.of(taskId)
            emit(TasksEffect.OpenDetails(taskId, tenant.spaceId))
        }
    }

    /** Whether the person can only read and [action] writes. */
    private fun drops(action: TasksAction): Boolean = readOnly && action.writes()

    private fun confirmMove() {
        moveFlow?.confirm()
    }

    private fun dismissMove() {
        moveQueue.clear()
        moveFlow?.dismiss()
    }

    /** Shows [tab]; the list of the tasks assigned to the person belongs to a space only. */
    private fun selectTab(tab: TasksTab) {
        val current = state.value
        if (tab == current.tab || tab.availableTo(dependencies) != tab) return
        update { it.copy(tab = tab, newTaskDate = tab.newTaskDate(today())) }
        load(Load.TAB)
    }

    /** Whether [this] creates, edits, deletes or moves a task: a member who can only read has none of them. */
    private fun TasksAction.writes(): Boolean = when (this) {
        is TasksAction.SelectTab,
        TasksAction.ToggleHideDone,
        is TasksAction.SetProject,
        is TasksAction.SetFlaggedOnly,
        is TasksAction.SetHabitsOnly,
        is TasksAction.SetIncludeSubprojects,
        TasksAction.ClearFilters,
        TasksAction.Retry,
        TasksAction.Refresh,
        is TasksAction.Search,
        is TasksAction.OpenDetails,
        TasksAction.DismissNotice,
        is TasksAction.SetAssignedToMeOnly,
        TasksAction.DismissMove,
        -> false
        is TasksAction.SetAssignees,
        TasksAction.ConfirmMove,
        is TasksAction.ToggleDone,
        is TasksAction.SkipTask,
        is TasksAction.Rename,
        is TasksAction.SetNotes,
        is TasksAction.FlagTask,
        is TasksAction.DeleteTask,
        is TasksAction.DeleteTasks,
        is TasksAction.Batch,
        is TasksAction.IndentTask,
        is TasksAction.OutdentTask,
        is TasksAction.Reschedule,
        is TasksAction.MoveToProject,
        is TasksAction.MoveTask,
        is TasksAction.MoveTasks,
        is TasksAction.Add,
        -> true
    }

    /** While Habits is off no row is marked and the habit filter is off with it, whatever it was set to. */
    private fun shaped(next: TasksState): TasksState {
        val habits = if (next.habitsEnabled) habitSeries else emptySet()
        return next.copy(habitsOnly = next.habitsOnly && next.habitsEnabled)
            .shaped(loaded, catalog, today(), lingering.keys, habits, names)
    }

    /** What the change [action] asks for: writes to the tasks' own tenants, then the moves between tenants. */
    private fun change(action: TasksAction) {
        val moves = action.movesBetweenTenants()
        val rest = when {
            action is TasksAction.Batch -> action.copy(actions = action.actions - moves.map { it.action }.toSet())
            moves.isNotEmpty() -> null
            else -> action
        }
        val edits = rest?.taskWrites(
            loaded,
            catalog.projects,
            state.value.groups,
            IsoDate.parse(today()),
            state.value.inView(loaded),
        ).orEmpty().filter(::allows)
        if (edits.isEmpty()) {
            startMoves(moves)
        } else {
            Gesture(edits, moves).write()
        }
    }

    /** A viewer's task takes nothing but a new place in the order, which is the person's own. */
    private fun allows(write: TaskWrite): Boolean =
        !catalog.readsOnly(write.task) || (write.change as? ItemChange.Arrange)?.let { it.schedule == null } == true

    /** The parts of [this] that take a task to another tenant, or out of a shared project. */
    private fun TasksAction.movesBetweenTenants(): List<PendingMove> {
        if (moveFlow == null) return emptyList()
        val parts = if (this is TasksAction.Batch) actions else listOf(this)
        return parts.filterIsInstance<TasksAction.MoveToProject>().mapNotNull { part ->
            val task = loaded.named(part.taskId)?.takeUnless(catalog::readsOnly) ?: return@mapNotNull null
            val project = part.projectId?.let { id -> catalog.projects.firstOrNull { it.id == id } }
            val leaves = movesToAnotherTenant(task.tenant, task.project?.id, part.projectId, project)
            PendingMove(part, part.taskId, project).takeIf { leaves }
        }
    }

    /** Asks for [moves] after the writes asked for before them. */
    private fun startMoves(moves: List<PendingMove>) {
        if (moves.isEmpty()) return
        viewModelScope.launch {
            writes.withLock {
                ensureActive()
                moveQueue.addAll(moves)
                nextMove(asked = true)
            }
        }
    }

    /**
     * Starts the next waiting move. A move the person just [asked] for takes the place of what an earlier one left on
     * the screen; a waiting one starts only once nothing is shown.
     */
    private fun nextMove(asked: Boolean) {
        val flow = moveFlow ?: return
        if (!state.value.move.admits(asked)) return
        generateSequence { moveQueue.removeFirstOrNull() }
            .firstNotNullOfOrNull { next ->
                val task = loaded.named(next.taskId)
                // A load since the move was asked took the task off the list: say that it was not moved.
                if (task == null) update { it.copy(notice = FailureKind.REJECTED) }
                task?.let { next to it }
            }
            ?.let { (next, task) -> start(flow, next, task) }
    }

    private fun ItemMoveView.admits(asked: Boolean): Boolean =
        !working && offer == null && (asked || this == ItemMoveView())

    private fun start(flow: ItemMoveFlow, next: PendingMove, task: WorkItem) {
        if (next.project?.readOnly == true) {
            flow.refuse(ItemMoveRefusal.READ_ONLY)
        } else {
            moving = next
            flow.request(task.id, task.title, task.tenant, next.project)
        }
    }

    private fun moved(itemId: String, to: Tenant) {
        val project = moving?.takeIf { it.taskId == itemId }?.project
        loaded = loaded.map { if (it.id == itemId) it.copy(tenant = to, project = project) else it }
        update { shaped(it) }
        load(Load.QUIET)
        nextMove(asked = false)
    }

    /** [task] as the list shows it: one created here without a choice is the person's until a read names others. */
    private fun withDefault(task: WorkItem): WorkItem = when {
        task.id !in defaulted -> task
        task.assignees.isEmpty() -> task.copy(assignees = assigneesOfNew(null, task.tenant, dependencies.me()))
        else -> task.also { defaulted -= task.id }
    }

    /** A shared space outside [asked] with an assignee nobody named, and the assignees of its tasks. */
    private fun unnamed(asked: Set<String>): Map.Entry<String?, List<List<String>>>? =
        loaded.filter { it.assignees.isNotEmpty() }
            .groupBy({ it.tenant.spaceId }, { it.assignees })
            .entries.firstOrNull { (spaceId, assigned) ->
                spaceId != null && spaceId !in asked && names[spaceId]?.names(assigned.flatten()) != true
            }

    /** Reads the members of the shared spaces that have an assignee nobody named yet, one space after the other. */
    private fun readNames() {
        if (namesJob?.isActive == true) return
        namesJob = viewModelScope.launch {
            val asked = mutableSetOf<String>()
            while (true) {
                val next = unnamed(asked) ?: break
                val spaceId = checkNotNull(next.key)
                asked += spaceId
                val read = try {
                    dependencies.directoryOf(spaceId)?.namesFor(next.value.flatten(), names[spaceId])
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    null
                }
                ensureActive()
                if (read != null) {
                    names[spaceId] = read
                    update { shaped(it) }
                }
            }
        }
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

    private fun modeOf(requested: Load): Load =
        if (state.value.phase == TasksPhase.LOADING) Load.SCREEN else requested

    /** A change made elsewhere can be a project created or renamed, so [freshCatalog] reads the projects again. */
    private fun load(requested: Load, freshCatalog: Boolean = false) {
        // A load that supersedes the first one shows its failure as the first one would.
        val mode = modeOf(requested)
        catalogStale = catalogStale || freshCatalog
        loadJob?.cancel()
        when (mode) {
            Load.SCREEN -> update { it.copy(phase = TasksPhase.LOADING, failure = null, switching = false) }
            Load.TAB -> update { it.copy(switching = true) }
            Load.QUIET -> Unit
        }
        val tab = state.value.tab
        loadJob = viewModelScope.launch {
            val result = try {
                dependencies.fetch(
                    tab,
                    catalog.takeIf { !catalogStale && it.projects.isNotEmpty() },
                    state.value.habitsEnabled,
                )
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
                    catalogStale = false
                    catalog = result.value.catalog
                    habitSeries = result.value.habitSeries ?: habitSeries
                    loaded = result.value.tasks.map { withDefault(written.notOlderThan(it)) }
                    if (pendingWrites > 0) answered.read(loaded) else answered.clear()
                    update {
                        shaped(
                            it.copy(
                                phase = TasksPhase.CONTENT,
                                failure = null,
                                switching = false,
                                unavailableProjects = result.value.unavailableProjects,
                            ),
                        )
                    }
                    readNames()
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
            var overtaken = false
            val result = writes.withLock {
                val current = loaded.named(task.id)
                if (current == null) {
                    pendingWrites -= 1
                    publishSaving()
                    return@withLock null
                }
                val written = sent(current, edit)
                pendingWrites -= 1
                publishSaving()
                overtaken = loaded.named(task.id)?.let { it.tenant != current.tenant } == true
                if (written is RepositoryResult.Content && !overtaken) keep(current, edit, written.value)
                written
            }
            ensureActive()
            gesture.settled(edit, stored = result is RepositoryResult.Content)
            when (result) {
                null -> Unit
                is RepositoryResult.Failure -> refused(task, result.kind, overtaken)
                is RepositoryResult.Content -> if (edit.reload || overtaken) load(Load.QUIET)
            }
        }
    }

    /**
     * Takes what the server answered to [edit] of [current]. The next queued write reads the version this one left, so
     * it is taken before the lock is released; while later writes wait, the row keeps what they show.
     */
    private fun keep(current: WorkItem, edit: TaskWrite, stored: WorkItem) {
        answered.record(current.id, edit.change, stored)
        // A target set in a space leaves the version as it is, also when the space refuses it later.
        val inSpace = dependencies.access != null || current.tenant != Tenant.Personal
        val unversioned = edit.change is ItemChange.OneTarget && inSpace
        written.record(current.id, current.version.takeUnless { unversioned }, stored)
        val latest = loaded.named(current.id)?.takeIf { pendingWrites > 0 }
        if (latest == null) answered.taken(current.id)
        replace(latest?.copy(version = stored.version) ?: stored)
    }

    /** Puts [task] back after a refused write; one that was moved meanwhile is read from its new tenant instead. */
    private fun refused(task: WorkItem, failure: FailureKind, moved: Boolean) {
        if (!moved) replace(task)
        update { it.copy(notice = failure) }
        if (moved) load(Load.QUIET)
    }

    /** Writes [edit] of [current], which holds what the writes before it left. */
    private suspend fun sent(current: WorkItem, edit: TaskWrite): RepositoryResult<WorkItem> = try {
        dependencies.items.update(current, edit.change, edit.over ?: answered.over(current.id, edit.change, edit.shown))
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        RepositoryResult.Failure(FailureKind.UNAVAILABLE)
    }.map { it.copy(tenant = current.tenant) } // The repository of a space does not name the space.

    /**
     * Deletes the tasks [ids] names as one gesture. They and the loaded tasks below them leave the list at once and go
     * to the trash, which takes the tasks below a task along; they are then offered back for [UNDO_MILLIS]. A refused
     * delete puts back every task that was not deleted, with a notice.
     */
    private fun trash(ids: List<String>) {
        val below = ids.flatMapTo(mutableSetOf()) { id -> loaded.withDescendantsOf(id).drop(1).map { it.id } }
        val named = ids.distinct().mapNotNull { loaded.named(it) }.filterNot(catalog::readsOnly)
        val tasks = named.filterNot { it.id in below }
        val first = tasks.firstOrNull() ?: return
        val removed = tasks.associateWith { loaded.withDescendantsOf(it.id) }
        val removedIds = removed.values.flatten().mapTo(mutableSetOf()) { it.id }
        val gone = mutableListOf<WorkItem>()
        loaded = loaded.filterNot { it.id in removedIds }
        deletedOffer.clear()
        update { shaped(it.copy(deleted = null)) }
        serverWrite(
            call = {
                tasks.fold<WorkItem, RepositoryResult<Unit>>(RepositoryResult.Content(Unit)) { answer, task ->
                    answer.then { dependencies.items.delete(task.kind, task.id) }.map { gone += task }
                }
            },
            failed = { kind ->
                val back = removed.filterKeys { it !in gone }.values.flatten()
                    .filter { kept -> loaded.none { it.id == kept.id } }
                loaded = loaded + back
                recordDelete(gone)
                update { shaped(it.copy(notice = kind)) }
            },
            done = {
                deletedRevision = recordDelete(gone)
                val deleted = DeletedTask(first.id, first.title, named.size)
                update { it.copy(deleted = deleted) }
                deletedOffer.start(deleted)
            },
        )
    }

    /** Stores the delete of [tasks] as one step of the undo center and answers its revision. */
    private fun recordDelete(tasks: List<WorkItem>): Long = if (tasks.isEmpty()) {
        deletedRevision
    } else {
        dependencies.undo.record(
            UndoKind.DELETE_TASK,
            undo = tasks.map { itemUndo.restore(it.id) }.inOrder(),
            redo = tasks.map { itemUndo.delete(it.kind, it.id) }.inOrder(),
        )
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
        val project = action.projectId?.let { catalog.tree?.node(it) }
        if (project?.readOnly == true) {
            update { it.copy(notice = FailureKind.REJECTED) }
            emit(TasksEffect.AddRefused(action))
            return
        }
        val tenant = project?.tenant ?: Tenant.Personal
        val draft = NewTask(
            title = title,
            date = action.date,
            projectId = action.projectId,
            timeFrom = action.timeFrom.takeIf { action.date != null },
            flagged = action.flagged,
            description = action.notes.trim(),
            tenant = tenant,
            assignees = action.assignees.takeIf { tenant != Tenant.Personal },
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
                is RepositoryResult.Failure -> {
                    update { it.copy(notice = result.kind) }
                    emit(TasksEffect.AddRefused(action))
                }
                is RepositoryResult.Content -> {
                    val created = result.value
                    dependencies.undo.record(
                        UndoKind.ADD_TASK,
                        undo = itemUndo.delete(created.kind, created.id),
                        redo = itemUndo.restore(created.id),
                    )
                    if (draft.assignees == null && tenant != Tenant.Personal) defaulted += created.id
                    load(Load.QUIET)
                    emit(
                        if (action.openDetails) {
                            TasksEffect.OpenDetails(created.id, tenant.spaceId)
                        } else {
                            TasksEffect.Added
                        },
                    )
                }
            }
        }
    }

    private fun replace(task: WorkItem) {
        loaded = loaded.map { if (it.id == task.id) task else it }
        update { shaped(it) }
        readNames()
    }

    /**
     * The [edits] one gesture wrote. Once every one of them is stored, and each can be taken back, they are one step
     * of the undo center; a write that failed or cannot be taken back leaves none.
     */
    private inner class Gesture(private val edits: List<TaskWrite>, private val moves: List<PendingMove>) {
        private var open = edits.size
        private var recordable = edits.all { it.inverse != null }
        private var failed = false
        private val forward = mutableListOf<UndoWrite>()
        private val backward = ArrayDeque<UndoWrite>()

        fun write() = edits.forEach { write(it, this) }

        fun settled(edit: TaskWrite, stored: Boolean) {
            val inverse = edit.inverse
            if (!stored) failed = true
            if (edit.change is ItemChange.Assignees) defaulted -= edit.task.id
            if (stored && inverse != null) {
                forward += itemUndo.change(edit.task.kind, edit.task.id, edit.change, over = inverse)
                backward.addFirst(itemUndo.change(edit.task.kind, edit.task.id, inverse, over = edit.change))
            } else {
                recordable = false
            }
            open -= 1
            if (open > 0) return
            if (recordable && forward.isNotEmpty()) {
                dependencies.undo.record(kind(), backward.toList().inOrder(), forward.inOrder())
            }
            if (!failed) startMoves(moves)
        }

        private fun kind(): UndoKind = edits.mapNotNull { it.undoKind }.distinct().singleOrNull() ?: UndoKind.EDIT_TASK
    }
}

/** A move of the task [taskId] into [project], or out of a shared one, as [action] asked for it. */
private class PendingMove(val action: TasksAction.MoveToProject, val taskId: String, val project: ProjectRef?)

/** The projects the tasks are filtered by and the tasks of a tab, as one answer. */
/** [habitSeries] is null when the read of the running habits failed, and empty while Habits is off. */
private class Fetched(
    val catalog: TasksCatalog,
    val tasks: List<WorkItem>,
    val habitSeries: Set<String>?,
    val unavailableProjects: List<String> = emptyList(),
)

/** Reads the tasks of [tab], and the projects too unless the [known] ones are given. */
private suspend fun TasksDependencies.fetch(
    tab: TasksTab,
    known: TasksCatalog?,
    habitsEnabled: Boolean,
): RepositoryResult<Fetched> {
    val prepared = if (known != null) {
        RepositoryResult.Content(known)
    } else {
        catalog.projects().then { projects ->
            catalog.projectTree().map { tree -> TasksCatalog(projects, tree) }
        }
    }
    return prepared.then { ready ->
        val habitSeries = if (habitsEnabled) habits.runningSeries() else emptySet()
        val assignee = if (tab == TasksTab.ASSIGNED_TO_ME) {
            directory?.me ?: return@then RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
        } else {
            null
        }
        if (lists != null && assignee == null) {
            lists.list(tab.scope()).map { Fetched(ready, it.tasks, habitSeries, it.unavailableProjects) }
        } else {
            tasks.tasks(tab.scope(), assignee).map { Fetched(ready, it, habitSeries) }
        }
    }
}

/** [this], or the list of everything when it is the tasks assigned to the person and there is no space directory. */
private fun TasksTab.availableTo(dependencies: TasksDependencies): TasksTab =
    if (this == TasksTab.ASSIGNED_TO_ME && dependencies.directory == null) TasksTab.ALL else this

private const val LINGER_MILLIS = 1_500L

/** How long a deleted task is offered back. */
private const val UNDO_MILLIS = 5_000L

private fun TasksTab.scope(): TaskScope = when (this) {
    TasksTab.TODAY -> TaskScope.TODAY
    TasksTab.PLANNED -> TaskScope.PLANNED
    TasksTab.ALL, TasksTab.ASSIGNED_TO_ME -> TaskScope.ALL
}

/**
 * What the last answered write of each task left, with every version the writes of the task were made against. A
 * list read right after a write can still answer the task as it was before any of them (the device answers at once
 * and reads again behind), so a row keeps what the last write left until a read names a version no write was made
 * against.
 */
internal class WrittenTasks {
    private class Written(val against: MutableSet<String>, var after: WorkItem)

    private val byId = mutableMapOf<String, Written>()

    /** The write against the version [writtenAgainst] left [after]; `null` for one that a read of that version tells. */
    fun record(taskId: String, writtenAgainst: String?, after: WorkItem) {
        if (writtenAgainst == null) {
            byId[taskId]?.after = after
        } else {
            val written = byId.getOrPut(taskId) { Written(mutableSetOf(), after) }
            written.against += writtenAgainst
            written.after = after
        }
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
