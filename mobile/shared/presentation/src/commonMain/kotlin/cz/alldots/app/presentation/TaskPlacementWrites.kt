package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.domain.IsoDate
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.TaskArrangement
import cz.alldots.app.domain.TaskDrop
import cz.alldots.app.domain.WorkItem

/** The writes of the new place of a dragged task, and of the tasks of its day when they are numbered again. */
internal fun TasksAction.MoveTask.writes(loaded: List<WorkItem>, today: IsoDate): List<TaskWrite> {
    val drop = TaskDrop(taskId, section, afterTaskId, beforeTaskId)
    return TaskArrangement.place(loaded, today, drop).map { placement ->
        val schedule = placement.schedule
        TaskWrite(placement.task, ItemChange.Arrange(placement.order, schedule), reload = schedule != null) {
            when (schedule) {
                null -> it.copy(manualOrder = placement.order)
                else -> it.copy(manualOrder = placement.order, schedule = schedule, effectiveDate = null)
            }
        }
    }
}

/** Puts a subtask under its parent's parent, or at the top when the parent is at the top or not among [loaded]. */
internal fun WorkItem.outdentWrite(loaded: List<WorkItem>): TaskWrite? =
    parent?.let { above -> parentWrite(loaded.named(above.id)?.parent) }

/** Makes [this] a subtask of [parent], or a task at the top for `null`; `null` when that is where it is. */
internal fun WorkItem.parentWrite(parent: EntityRef?): TaskWrite? = when {
    parent?.id == this.parent?.id -> null
    else -> TaskWrite(this, ItemChange.Parent(parent?.id), reload = true) { it.copy(parent = parent) }
}
