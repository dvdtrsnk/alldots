package cz.alldots.app.domain

import cz.alldots.app.core.TaskSectionKind

/** A task the person dragged to the group [to], between the shown tasks [after] and [before] of that group. */
data class TaskDrop(val taskId: String, val to: TaskSectionKind, val after: String?, val before: String?)

/** What a task is given to stand where it was put: its [order] among the tasks of its day, and a new [schedule]. */
data class TaskPlacement(val task: WorkItem, val order: Double, val schedule: Schedule? = null)

/**
 * Where a dragged task lands in a list grouped by [TaskSections]. It takes the day of the task above it, or of the
 * one below it when it is put on top, or the first day of the group when the group shows no task; the late group
 * takes no task from another group. Among the tasks of that day, the hidden ones too, it goes right after the task
 * above it, or right before the one below it. Usually only the task itself is written; when the tasks around it have
 * no order that leaves room between them, every task of the day is numbered again.
 */
object TaskArrangement {

    /** The writes that make [drop], the dragged task first; none when the move is refused or moves nothing. */
    fun place(items: List<WorkItem>, today: IsoDate, drop: TaskDrop): List<TaskPlacement> {
        val task = items.firstOrNull { it.id == drop.taskId }
        val refused = task == null ||
            (drop.to == TaskSectionKind.LATE && TaskSections.kindOf(task, today) != TaskSectionKind.LATE)
        return if (refused || task == null) emptyList() else Day(items, today, drop).placements(task)
    }

    /** The day the task lands on, with the other tasks of that day in their order. */
    private class Day(items: List<WorkItem>, private val today: IsoDate, drop: TaskDrop) {
        private val above = drop.after?.let { id -> items.firstOrNull { it.id == id } }
        private val below = drop.before?.let { id -> items.firstOrNull { it.id == id } }
        private val order = TaskSections.order(today)
        val landing: String? = when {
            above != null -> TaskSections.dayOf(above, today)
            below != null -> TaskSections.dayOf(below, today)
            else -> TaskSections.firstDay(drop.to, today)
        }
        private val others = items
            .filter { it.id != drop.taskId && TaskSections.dayOf(it, today) == landing }
            .sortedWith(order)
        private val index = when {
            above != null -> others.indexOf(above) + 1
            below != null -> others.indexOf(below)
            else -> others.size
        }

        fun placements(task: WorkItem): List<TaskPlacement> {
            val sameDay = TaskSections.dayOf(task, today) == landing
            val unmoved = sameDay && (others + task).sortedWith(order).indexOf(task) == index
            val schedule = if (sameDay) null else task.schedule.onDay(landing)
            val between = between(others.getOrNull(index - 1), others.getOrNull(index))
            return when {
                unmoved -> emptyList()
                between != null -> listOf(TaskPlacement(task, between, schedule))
                else -> numbered(task, schedule)
            }
        }

        /** The day numbered from 1 in its new order: the dragged task, and each other whose number changes. */
        private fun numbered(task: WorkItem, schedule: Schedule?): List<TaskPlacement> {
            val sequence = others.toMutableList().apply { add(index, task) }
            return sequence.mapIndexedNotNull { position, item ->
                val number = (position + 1).toDouble()
                when {
                    item.id == task.id -> TaskPlacement(task, number, schedule)
                    item.manualOrder == number -> null
                    else -> TaskPlacement(item, number)
                }
            }.sortedBy { it.task.id != task.id }
        }
    }

    /**
     * An order that sorts after [previous] and before [next], or `null` when there is none without numbering again: the
     * task above has no order, or the two leave no room between them.
     */
    private fun between(previous: WorkItem?, next: WorkItem?): Double? {
        val low = previous?.manualOrder
        val high = next?.manualOrder
        val value = when {
            previous != null && low == null -> null
            low != null && high != null -> low + (high - low) / 2
            low != null -> low + 1
            high != null -> high - 1
            else -> 1.0
        }
        return value?.takeIf { (low == null || it > low) && (high == null || it < high) }
    }

    /** The schedule on [day] with its times, or without them when the task has no day any more. */
    private fun Schedule.onDay(day: String?): Schedule =
        if (day == null) Schedule(date = null, timeFrom = null, timeTo = null) else copy(date = day)
}
