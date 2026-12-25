package cz.alldots.app.domain

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.ProjectRef
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.merge

/** The task lists. */
interface TaskRepository {
    /**
     * The tasks of [scope] the person may see, each with its project; with [assignee] only those assigned to that
     * member of the space.
     */
    suspend fun tasks(scope: TaskScope, assignee: String? = null): RepositoryResult<List<WorkItem>>

    suspend fun create(task: NewTask): RepositoryResult<WorkItem>

    /**
     * The tasks of today in the day of the member [userId] of a space: those of [TaskScope.TODAY] whose own value of
     * `timelineVisibility` is `shown`, or is empty while the task is assigned to them.
     */
    suspend fun todayOfMember(userId: String): RepositoryResult<List<WorkItem>>
}

/** What one space answered of the tasks in the member's day today: [tasks], or why it could not. */
class SpaceToday(val space: Space, val tasks: RepositoryResult<List<WorkItem>>)

/**
 * The tasks of every shared space the person is an active member of, which the personal Today list shows below its
 * own, and the repository each space's tasks are changed through.
 */
interface SpaceTasks {
    /** Each active space's tasks of today in the member's day, one request per space; none when no space is listed. */
    suspend fun today(): List<SpaceToday>

    /** The repository that changes the tasks of the space [spaceId]. */
    fun items(spaceId: String): ItemRepository
}

/**
 * [SpaceTasks] over the spaces list and, for each space, its own repositories. A spaces list that cannot be read, and
 * a person nobody is signed in as, list no space.
 */
class SpaceTodayTasks(
    private val spaces: SpacesRepository,
    private val tasksOf: (String) -> TaskRepository,
    private val itemsOf: (String) -> ItemRepository,
    private val me: () -> String?,
) : SpaceTasks {
    override suspend fun today(): List<SpaceToday> {
        val userId = me() ?: return emptyList()
        val active = (spaces.spaces() as? RepositoryResult.Content)?.value.orEmpty()
        return coroutineScope {
            active.map { space ->
                async {
                    SpaceToday(
                        space,
                        tasksOf(space.id).todayOfMember(userId)
                            .map { tasks -> tasks.map { it.copy(tenant = Tenant.Space(space.id)) } },
                    )
                }
            }.awaitAll()
        }
    }

    override fun items(spaceId: String): ItemRepository = itemsOf(spaceId)
}

/** Reading and changing one task or event: the shared Podrobnosti sheet. */
interface ItemRepository {
    suspend fun load(kind: ItemKind, id: String): RepositoryResult<WorkItem>

    /**
     * Writes [change] to [item] (naming its version) and answers the item as the server now holds it. [over] is the
     * change that would set what the person saw where this one writes, passed by a caller who read the item again since
     * or shows something else than [item]: in a space the change is refused when another member wrote a third value.
     */
    suspend fun update(item: WorkItem, change: ItemChange, over: ItemChange? = null): RepositoryResult<WorkItem>

    /** Moves the item to the trash, from where it can be restored for 30 days. */
    suspend fun delete(kind: ItemKind, id: String): RepositoryResult<Unit>

    /** Brings an item [delete] moved to the trash back, with what was deleted with it. */
    suspend fun restore(id: String): RepositoryResult<Unit> = RepositoryResult.Failure(FailureKind.REJECTED)

    /**
     * Ends the series of [item], an occurrence of a repeating event, before its day: it and every later occurrence
     * are gone. A repository that cannot end a series refuses.
     */
    suspend fun deleteFollowing(item: WorkItem): RepositoryResult<Unit> = RepositoryResult.Failure(FailureKind.REJECTED)

    /**
     * Writes [change] to [item], an occurrence of a repeating event, and to every later occurrence of its series, and
     * answers the occurrence as the server now holds it. A repository that cannot split a series refuses. [over] is
     * what [update] takes, for a change that takes back or repeats one of the later occurrences; without it the person
     * saw what [item] holds.
     */
    suspend fun updateFollowing(
        item: WorkItem,
        change: ItemChange,
        over: ItemChange? = null,
    ): RepositoryResult<WorkItem> = RepositoryResult.Failure(FailureKind.REJECTED)
}

/** The projects and people a task or an event can be filtered or tied by. */
interface CatalogRepository {
    /**
     * The projects work can be tied to: neither done, archived nor a project a module keeps for itself, by name. Each
     * knows its parent and the names above it, so a picker can show "Parent > Child".
     */
    suspend fun projects(): RepositoryResult<List<ProjectRef>>

    /** Every live project, closed and system ones too, as the tree they form. */
    suspend fun projectTree(): RepositoryResult<ProjectTree>

    suspend fun people(): RepositoryResult<List<EntityRef>>
}

/**
 * Tells the open screens of a window that its data changed, so that they load again: the window's signed-in API
 * client announces every write it made, and the Podrobnosti sheet its own saves
 * (docs/adr/2026-11-16-open-mobile-screens-reload-after-any-write-of-their-window.md). Every window has its own
 * instance. [elsewhere] are the changes the window learns of from outside itself: the offline layer every window of
 * the process shares emits when the connection came back
 * (docs/adr/2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect.md),
 * and the sync socket tells of
 * every item, page or summary written on the server; [events] adds the window's own writes to them.
 */
class ItemChanges(val elsewhere: Flow<Unit> = emptyFlow()) {
    private val mutable = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val events: Flow<Unit> = merge(mutable.asSharedFlow(), elsewhere)

    fun announce() {
        mutable.tryEmit(Unit)
    }
}
