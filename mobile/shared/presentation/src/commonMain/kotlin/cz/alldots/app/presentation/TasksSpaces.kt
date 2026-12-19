package cz.alldots.app.presentation

import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.IsoDate
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceTasks
import cz.alldots.app.domain.SpaceToday
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.foldForSearch

/** The tasks of today one space holds in the member's day. */
internal class SpaceTaskList(val space: Space, val tasks: List<WorkItem>) {
    val readOnly: Boolean get() = space.role == SpaceRole.VIEWER
}

/** The tasks of the spaces the Today tab lists, and the spaces that did not answer. */
internal class SpaceRows {
    var lists: List<SpaceTaskList> = emptyList()
        private set
    var unavailable: List<Space> = emptyList()
        private set

    fun read(answers: List<SpaceToday>, current: (WorkItem) -> WorkItem) {
        lists = answers.mapNotNull { answer ->
            (answer.tasks as? RepositoryResult.Content)?.let { SpaceTaskList(answer.space, it.value.map(current)) }
        }
        unavailable = answers.filter { it.tasks is RepositoryResult.Failure }.map { it.space }
    }

    fun lose(spaceId: String) {
        lists = lists.filterNot { it.space.id == spaceId }
        unavailable = unavailable.filterNot { it.id == spaceId }
    }

    fun tasks(): List<WorkItem> = lists.flatMap { it.tasks }

    fun find(taskId: String): WorkItem? = tasks().firstOrNull { it.id == taskId }

    fun spaceOf(taskId: String): Space? = lists.firstOrNull { list -> list.tasks.any { it.id == taskId } }?.space

    fun replace(task: WorkItem) {
        lists = lists.map { list -> SpaceTaskList(list.space, list.tasks.map { if (it.id == task.id) task else it }) }
    }

    /** Whether [write] may be made: a viewer's tasks do not change, and a project says nothing in another space. */
    fun allows(write: TaskWrite): Boolean {
        val space = spaceOf(write.task.id) ?: return true
        return space.role != SpaceRole.VIEWER && write.change !is ItemChange.Project
    }

    /** The repository that writes [task]: the personal [items], or those of the space the task is in. */
    fun itemsOf(task: WorkItem, items: ItemRepository, spaces: SpaceTasks?): ItemRepository =
        when (val tenant = task.tenant) {
            Tenant.Personal -> items
            is Tenant.Space -> checkNotNull(spaces).items(tenant.id)
        }
}

/**
 * [this] with the tasks of each space below the personal ones. The hidden done tasks, the flag and the search text
 * narrow them as they narrow the personal ones; a project or habit filter names personal ones, so it leaves no space
 * task. A space with no task left is not listed. [unavailable] are the spaces that did not answer.
 */
internal fun TasksState.withSpaces(
    lists: List<SpaceTaskList>,
    unavailable: List<Space>,
    today: String,
    lingering: Set<String>,
): TasksState {
    val day = IsoDate.parse(today)
    if (phase != TasksPhase.CONTENT || day == null) return this
    val needle = foldForSearch(search)
    val groups = lists.filter { projectId == null && !habitsOnly }.mapNotNull { list ->
        val rows = list.tasks
            .filter { !flaggedOnly || it.flagged }
            .filter { needle.isEmpty() || it.holds(needle) }
            .filter { !hideDone || !it.isClosed || it.id in lingering }
            .map {
                it.toRow(day, null, emptyMap())
                    .copy(spaceId = list.space.id, readOnly = list.readOnly, canDelete = false)
            }
        rows.takeIf { it.isNotEmpty() }?.let { SpaceTaskGroup(list.space.id, list.space.name, list.readOnly, it) }
    }
    return copy(
        spaceGroups = groups,
        unavailableSpaces = unavailable.map { it.name },
        matchesNothing = matchesNothing && groups.isEmpty(),
    )
}
