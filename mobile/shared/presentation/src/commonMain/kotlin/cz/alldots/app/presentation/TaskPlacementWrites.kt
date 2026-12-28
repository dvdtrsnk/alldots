package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.domain.IsoDate
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.TaskArrangement
import cz.alldots.app.domain.TaskDrop
import cz.alldots.app.domain.WorkItem

/**
 * The writes of the new place of a dragged task, of the tasks of its day when they are numbered again, and of its new
 * parent, read against the shown [groups]. Dropped onto a task it goes after that task's last shown subtask and
 * becomes its subtask; nothing is written when either of the two repeats or the task would go below itself.
 */
internal fun TasksAction.MoveTask.writes(
    loaded: List<WorkItem>,
    groups: List<TaskGroup>,
    today: IsoDate,
): List<TaskWrite> {
    val task = loaded.named(taskId) ?: return emptyList()
    val rows = groups.firstOrNull { it.kind == section }?.rows.orEmpty()
    val moving = loaded.withDescendantsOf(taskId).mapTo(mutableSetOf()) { it.id }
    val onto = ontoTaskId?.let { id -> rows.firstOrNull { it.id == id } }
    val parent = if (onto != null) EntityRef(onto.id, onto.title) else levelParent(task, rows, loaded)
    val nestable = parent == null || task.canGoUnder(parent, moving, loaded)
    val drop = when (onto) {
        null -> TaskDrop(taskId, section, afterTaskId, beforeTaskId)
        else -> rows.dropUnder(onto, moving).let { (after, before) -> TaskDrop(taskId, section, after, before) }
    }
    val placed = if (nestable || onto == null) placementWrites(loaded, today, drop) else emptyList()
    val placedTask = placed.firstOrNull { it.task.id == taskId }?.optimistic?.invoke(task) ?: task
    return placed + listOfNotNull(placedTask.takeIf { nestable }?.parentWrite(parent))
}

/**
 * The writes of the new place of the tasks dragged together: those of each one as [TasksAction.MoveTask] writes them,
 * read against the tasks as the moves before it left them, so that the tasks follow each other. An id that is not among
 * [loaded], such as a task a space shows, is passed over.
 */
internal fun TasksAction.MoveTasks.writes(
    loaded: List<WorkItem>,
    groups: List<TaskGroup>,
    today: IsoDate,
): List<TaskWrite> {
    val below = taskIds.flatMapTo(mutableSetOf()) { id -> loaded.withDescendantsOf(id).drop(1).map { it.id } }
    val moving = taskIds.filter { it !in below && loaded.named(it) != null }
    val written = mutableListOf<TaskWrite>()
    var items = loaded
    var after = afterTaskId
    // Each task dropped onto another goes right after its shown subtasks, before the ones dropped earlier.
    for (id in if (ontoTaskId == null) moving else moving.asReversed()) {
        val step = TasksAction.MoveTask(id, section, after, beforeTaskId, ontoTaskId).writes(items, groups, today)
        items = step.fold(items) { list, write ->
            list.map { if (it.id == write.task.id) write.optimistic(it) else it }
        }
        written += step
        after = id
    }
    return written
}

/**
 * Whether [this] may become a subtask of [parent]: not below itself ([moving]), both may be in a task tree and both are
 * of one tenant.
 */
private fun WorkItem.canGoUnder(parent: EntityRef, moving: Set<String>, loaded: List<WorkItem>): Boolean =
    parent.id !in moving && canJoinTaskTree &&
        loaded.named(parent.id)?.let { it.canJoinTaskTree && it.tenant == tenant } != false

/** The writes that put a task where [drop] says among the tasks of its day. */
private fun placementWrites(loaded: List<WorkItem>, today: IsoDate, drop: TaskDrop): List<TaskWrite> =
    TaskArrangement.place(loaded, today, drop).map { placement ->
        val schedule = placement.schedule
        val before = placement.task
        val inverse = before.manualOrder?.let { ItemChange.Arrange(it, before.schedule.takeIf { schedule != null }) }
        TaskWrite(
            before,
            ItemChange.Arrange(placement.order, schedule),
            reload = schedule != null,
            inverse = inverse,
            undoKind = UndoKind.MOVE_TASK,
        ) {
            when (schedule) {
                null -> it.copy(manualOrder = placement.order)
                else -> it.copy(manualOrder = placement.order, schedule = schedule, effectiveDate = null)
            }
        }
    }

/**
 * The parent a task put between two shown tasks takes: that of the task below it when that one is shown as a subtask,
 * the one it has when its parent is not shown in the group, which leaves a subtask shown on its own day where it is,
 * or none.
 */
private fun TasksAction.MoveTask.levelParent(task: WorkItem, rows: List<TaskRow>, loaded: List<WorkItem>): EntityRef? {
    val below = beforeTaskId?.let { id -> rows.firstOrNull { it.id == id } }
    val keeps = task.parent?.takeIf { parent -> rows.none { it.id == parent.id } }
    return if (below != null && below.depth > 0) loaded.named(below.id)?.parent else keeps
}

/** The shown tasks a task dropped onto [onto] goes between: after its last shown subtask, the [moving] ones passed over. */
private fun List<TaskRow>.dropUnder(onto: TaskRow, moving: Set<String>): Pair<String, String?> {
    val start = indexOf(onto)
    val end = (start + 1 until size).firstOrNull { this[it].depth <= onto.depth } ?: size
    val after = subList(start + 1, end).lastOrNull { it.id !in moving }?.id ?: onto.id
    val before = subList(end, size).firstOrNull { it.id !in moving }?.id
    return after to before
}

/** Puts a subtask under its parent's parent, or at the top when the parent is at the top or not among [loaded]. */
internal fun WorkItem.outdentWrite(loaded: List<WorkItem>): TaskWrite? =
    parent?.let { above -> parentWrite(loaded.named(above.id)?.parent) }

/** Makes [this] a subtask of [parent], or a task at the top for `null`; `null` when that is where it is. */
internal fun WorkItem.parentWrite(parent: EntityRef?): TaskWrite? = when {
    parent?.id == this.parent?.id -> null
    else -> TaskWrite(
        this,
        ItemChange.Parent(parent?.id),
        reload = true,
        inverse = ItemChange.Parent(this.parent?.id),
        undoKind = UndoKind.MOVE_TASK,
    ) { it.copy(parent = parent) }
}

internal fun List<WorkItem>.named(taskId: String): WorkItem? = firstOrNull { it.id == taskId }
