package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.AttendanceAnswer
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.EventAttendance
import cz.alldots.app.domain.EventAttendanceRepository
import cz.alldots.app.domain.EventBindingRepository
import cz.alldots.app.domain.EventInvitee
import cz.alldots.app.domain.EventMergeRepository
import cz.alldots.app.domain.Habit
import cz.alldots.app.domain.HabitStats
import cz.alldots.app.domain.Habits
import cz.alldots.app.domain.HabitsRepository
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemChanges
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.NewTask
import cz.alldots.app.domain.ProjectNode
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceDirectory
import cz.alldots.app.domain.TaskList
import cz.alldots.app.domain.TaskLists
import cz.alldots.app.domain.TaskRepository
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.map
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow

const val WORK_TODAY = "2026-10-16"

val WORK_PROJECT = ProjectRef("p-work", "Alldots iOS", "#007AFF")
val HOME_PROJECT = ProjectRef("p-home", "Koupelna", "#AF52DE")

fun aTask(
    id: String,
    date: String? = WORK_TODAY,
    from: String? = null,
    effective: String? = date,
    status: TaskStatus = TaskStatus.NOT_DONE,
    project: ProjectRef? = null,
    flagged: Boolean = false,
    version: String = "v1",
    seriesId: String? = null,
    assignees: List<String> = emptyList(),
    createdBy: String? = null,
    lastEditedBy: String? = null,
) = WorkItem(
    kind = ItemKind.TASK,
    id = id,
    version = version,
    title = "Task $id",
    schedule = Schedule(date, from, null),
    status = status,
    effectiveDate = effective,
    project = project,
    flagged = flagged,
    series = seriesId?.let { SeriesPlace(it, date.orEmpty()) },
    assignees = assignees,
    createdBy = createdBy,
    lastEditedBy = lastEditedBy,
)

/**
 * Scripted work repositories: every call runs the lambda of its operation, which a test replaces. [calendarChanges] are
 * those of the calendar of the window, which the sheet tells its changes.
 */
class FakeWork(val calendarChanges: CalendarChanges = CalendarChanges()) {
    var onTasks: suspend (TaskScope) -> RepositoryResult<List<WorkItem>> = { RepositoryResult.Content(emptyList()) }

    var onCreate: suspend (
        NewTask
    ) -> RepositoryResult<WorkItem> = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
    var onLoad: suspend (
        ItemKind,
        String
    ) -> RepositoryResult<WorkItem> = { _, _ -> RepositoryResult.Failure(FailureKind.NOT_FOUND) }
    var onUpdate: suspend (
        WorkItem,
        ItemChange
    ) -> RepositoryResult<WorkItem> = { item, _ -> RepositoryResult.Content(item) }
    var onDelete: suspend (ItemKind, String) -> RepositoryResult<Unit> = { _, _ -> RepositoryResult.Content(Unit) }
    var projectAnswer: RepositoryResult<List<ProjectRef>> = RepositoryResult.Content(listOf(WORK_PROJECT, HOME_PROJECT))
    var projectTreeAnswer: RepositoryResult<ProjectTree> = RepositoryResult.Content(
        ProjectTree.of(listOf(WORK_PROJECT, HOME_PROJECT).map { ProjectNode(it.id, it.title, it.parentId, it.color) }),
    )
    var onProjectTree: suspend () -> RepositoryResult<ProjectTree> = { projectTreeAnswer }
    var treeReads = 0
    var peopleAnswer: RepositoryResult<List<EntityRef>> = RepositoryResult.Content(listOf(EntityRef("u1", "Karel")))

    val scopes = mutableListOf<TaskScope>()

    /** Every task list asked for, as `scope to assignee`. */
    val created = mutableListOf<NewTask>()
    val updates = mutableListOf<Pair<WorkItem, ItemChange>>()

    /** What each update, also of the later occurrences, was said to be made over; `null` for what its item holds. */
    val updatedOver = mutableListOf<ItemChange?>()
    val deleted = mutableListOf<String>()
    val restored = mutableListOf<String>()
    var onRestore: suspend (String) -> RepositoryResult<Unit> = { RepositoryResult.Content(Unit) }
    /** The items whose later occurrences were asked to go with them. */
    val deletedFollowing = mutableListOf<WorkItem>()
    var onDeleteFollowing: suspend (WorkItem) -> RepositoryResult<Unit> = { RepositoryResult.Content(Unit) }

    /** The changes asked to be made to an occurrence and every later one of its series. */
    val updatesFollowing = mutableListOf<Pair<WorkItem, ItemChange>>()
    var onUpdateFollowing: suspend (WorkItem, ItemChange) -> RepositoryResult<WorkItem> =
        { item, _ -> RepositoryResult.Content(item) }
    var catalogCalls = 0
    /** The changes the window learns of from outside itself: the sync socket and the offline layer. */
    val elsewhere = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val changes = ItemChanges(elsewhere)

    /** Read by an event's sheet; a task never reads it. */
    var onAttendance: suspend (String) -> RepositoryResult<EventAttendance> = {
        RepositoryResult.Content(EventAttendance(null, emptyList(), canRespond = false, recurring = false))
    }
    var onRespond: suspend (String, AttendanceAnswer, Boolean) -> RepositoryResult<Unit> = { _, _, _ ->
        RepositoryResult.Content(Unit)
    }
    var onChangeInvitees: suspend (InviteesCall) -> RepositoryResult<Unit> = { RepositoryResult.Content(Unit) }
    val attendanceReads = mutableListOf<String>()
    val responses = mutableListOf<Triple<String, AttendanceAnswer, Boolean>>()
    val inviteeChanges = mutableListOf<InviteesCall>()

    /** The server's reports that the calendar or the invitations changed. */
    val serverChanges = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    /** The series tracked as habits, and every change made to them as `seriesId to tracked`. */
    val trackedSeries = mutableSetOf<String>()
    val habitChanges = mutableListOf<Pair<String, Boolean>>()

    /** The series whose habit was stopped: the list of habits holds them as ended. */
    val endedHabitSeries = mutableSetOf<String>()
    /** How many times the habits were read. */
    var habitReads = 0

    var onLoadHabits: suspend () -> RepositoryResult<Habits> = {
        val listed = (trackedSeries + endedHabitSeries).map { habit(it, ended = it in endedHabitSeries) }
        RepositoryResult.Content(Habits("", listed))
    }
    var onSetTracked: suspend (String, Boolean) -> RepositoryResult<Unit> = { _, _ -> RepositoryResult.Content(Unit) }
    var onIsTracked: suspend (String) -> RepositoryResult<Boolean> = { RepositoryResult.Content(it in trackedSeries) }

    private val habitsRepository = object : HabitsRepository {
        override suspend fun load(days: Int): RepositoryResult<Habits> {
            heldBack()?.let { return it }
            habitReads += 1
            return onLoadHabits()
        }

        override suspend fun complete(seriesId: String, day: String): RepositoryResult<Unit> =
            heldBack() ?: RepositoryResult.Content(Unit)

        override suspend fun setTracked(seriesId: String, tracked: Boolean): RepositoryResult<Unit> {
            heldBack()?.let { return it }
            habitChanges += seriesId to tracked
            val result = onSetTracked(seriesId, tracked)
            if (result is RepositoryResult.Content) {
                if (tracked) trackedSeries += seriesId else trackedSeries -= seriesId
            }
            return result
        }

        override suspend fun isTracked(seriesId: String): RepositoryResult<Boolean> =
            heldBack() ?: onIsTracked(seriesId)
    }

    val attendanceRepository: EventAttendanceRepository = object : EventAttendanceRepository {
        override suspend fun attendance(eventId: String): RepositoryResult<EventAttendance> {
            heldBack()?.let { return it }
            attendanceReads += eventId
            return onAttendance(eventId)
        }

        override suspend fun respond(
            eventId: String,
            answer: AttendanceAnswer,
            onlyOccurrence: Boolean,
        ): RepositoryResult<Unit> {
            heldBack()?.let { return it }
            responses += Triple(eventId, answer, onlyOccurrence)
            return onRespond(eventId, answer, onlyOccurrence)
        }

        override suspend fun changeInvitees(
            eventId: String,
            add: List<EventInvitee>,
            remove: List<String>,
            onlyOccurrence: Boolean,
            mailboxId: String?,
        ): RepositoryResult<Unit> {
            heldBack()?.let { return it }
            val call = InviteesCall(eventId, add, remove, onlyOccurrence, mailboxId)
            inviteeChanges += call
            return onChangeInvitees(call)
        }
    }

    private val taskRepository = object : TaskRepository {
        override suspend fun tasks(scope: TaskScope): RepositoryResult<List<WorkItem>> {
            heldBack()?.let { return it }
            scopes += scope
            return onTasks(scope)
        }

        override suspend fun create(task: NewTask): RepositoryResult<WorkItem> {
            heldBack()?.let { return it }
            created += task
            return onCreate(task)
        }
    }

    val itemRepository = object : ItemRepository {
        override suspend fun load(kind: ItemKind, id: String): RepositoryResult<WorkItem> =
            heldBack() ?: onLoad(kind, id)

        override suspend fun update(
            item: WorkItem,
            change: ItemChange,
            over: ItemChange?,
        ): RepositoryResult<WorkItem> {
            heldBack()?.let { return it }
            updatedOver += over
            updates += item to change
            return onUpdate(item, change)
        }

        override suspend fun delete(kind: ItemKind, id: String): RepositoryResult<Unit> {
            heldBack()?.let { return it }
            deleted += id
            return onDelete(kind, id)
        }

        override suspend fun restore(id: String): RepositoryResult<Unit> {
            heldBack()?.let { return it }
            restored += id
            return onRestore(id)
        }

        override suspend fun deleteFollowing(item: WorkItem): RepositoryResult<Unit> {
            heldBack()?.let { return it }
            deletedFollowing += item
            return onDeleteFollowing(item)
        }

        override suspend fun updateFollowing(
            item: WorkItem,
            change: ItemChange,
            over: ItemChange?,
        ): RepositoryResult<WorkItem> {
            heldBack()?.let { return it }
            updatedOver += over
            updatesFollowing += item to change
            return onUpdateFollowing(item, change)
        }
    }

    val catalog: CatalogRepository get() = catalogRepository

    private val catalogRepository = object : CatalogRepository {
        override suspend fun projects(): RepositoryResult<List<ProjectRef>> {
            heldBack()?.let { return it }
            catalogCalls += 1
            return projectAnswer
        }

        override suspend fun projectTree(): RepositoryResult<ProjectTree> {
            heldBack()?.let { return it }
            treeReads += 1
            return onProjectTree()
        }

        override suspend fun people(): RepositoryResult<List<EntityRef>> = heldBack() ?: peopleAnswer
    }

    /** The app modules the window reports as on; Habits is on unless a test switches it off. */
    val enabledAppModules = MutableStateFlow(setOf(AppModuleKey.HABITS))
    /** The undo center the ViewModels of [factory] store their changes in. */
    val undo = UndoCenter { TestDevice.signedIn }

    fun factory(
        access: SpaceAccess? = null,
        directory: SpaceDirectory? = null,
        lists: TaskLists? = null,
        tenants: ItemTenants = ItemTenants(),
        me: () -> String? = { null },
        directoryOf: (String) -> SpaceDirectory? = { null },
        lostSpaces: Flow<String> = emptyFlow(),
        spaceChanges: Flow<Unit> = emptyFlow(),
        bindings: EventBindingRepository? = null,
        merges: EventMergeRepository? = null,
        foreignZone: (suspend () -> RepositoryResult<String?>)? = null,
        choices: ProjectChoices? = null,
        changeMarks: SempChangeMarks? = null,
    ) = WorkViewModelFactory(
        taskRepository,
        itemRepository,
        catalogRepository,
        changes,
        DetailRepositories(attendanceRepository, habitsRepository),
        serverChanges,
        calendarChanges,
        undo,
        enabledAppModules,
        access,
        directory,
        lists ?: TaskLists { scope -> taskRepository.tasks(scope).map { TaskList(it) } },
        tenants,
        me,
        directoryOf,
        lostSpaces,
        spaceChanges,
        bindings,
        merges,
        foreignZone,
        today = { WORK_TODAY },
        choices = choices,
        changeMarks = changeMarks,
    )
}

/** One call of [EventAttendanceRepository.changeInvitees]. */
data class InviteesCall(
    val eventId: String,
    val add: List<EventInvitee>,
    val remove: List<String>,
    val onlyOccurrence: Boolean,
    val mailboxId: String?,
)

/** The Add the native card sends when the person only typed [title] into a card that holds the list's presets. */
internal fun TasksViewModel.typed(title: String) = TasksAction.Add(
    title = title,
    notes = "",
    date = state.value.newTaskDate,
    timeFrom = null,
    projectId = state.value.projectId,
    flagged = false,
    openDetails = false,
)

private fun habit(seriesId: String, ended: Boolean) = Habit(
    seriesId = seriesId,
    name = null,
    ended = ended,
    enabledOn = "",
    endedOn = null,
    currentItemId = null,
    stats = HabitStats(0, 0, 0, null, null, null, emptyList(), null, null),
    days = emptyList(),
)
