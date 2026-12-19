package cz.alldots.app.domain

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.ProjectRef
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
}

/** Reading and changing one task or event: the shared Podrobnosti sheet. */
interface ItemRepository {
    suspend fun load(kind: ItemKind, id: String): RepositoryResult<WorkItem>

    /** Writes [change] to [item] (naming its version) and answers the item as the server now holds it. */
    suspend fun update(item: WorkItem, change: ItemChange): RepositoryResult<WorkItem>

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
     * answers the occurrence as the server now holds it. A repository that cannot split a series refuses.
     */
    suspend fun updateFollowing(item: WorkItem, change: ItemChange): RepositoryResult<WorkItem> =
        RepositoryResult.Failure(FailureKind.REJECTED)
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
