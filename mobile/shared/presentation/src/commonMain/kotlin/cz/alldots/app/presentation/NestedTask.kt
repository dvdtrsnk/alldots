package cz.alldots.app.presentation

import cz.alldots.app.domain.WorkItem

/** A task of a group and how many levels below the top of the group it is shown. */
internal data class NestedTask(val task: WorkItem, val depth: Int)

/**
 * [this], the tasks of one group in their order, with every subtask whose parent is in the group right below its
 * parent, one level deeper, the subtasks in the order they had. A subtask whose parent is elsewhere stays at the top.
 */
internal fun List<WorkItem>.nestedForDisplay(): List<NestedTask> {
    val ids = mapTo(mutableSetOf()) { it.id }
    val children = groupBy { task -> task.parent?.id?.takeIf { it in ids } }
    val shown = mutableListOf<NestedTask>()
    fun add(task: WorkItem, depth: Int) {
        shown += NestedTask(task, depth)
        children[task.id].orEmpty().forEach { add(it, depth + 1) }
    }
    children[null].orEmpty().forEach { add(it, 0) }
    return shown
}

/**
 * The titles of the tasks above [task], the top one first: each parent as [loaded] holds it, and the last one known
 * by its name alone when [loaded] does not hold it.
 */
internal fun trailOf(task: WorkItem, loaded: Map<String, WorkItem>): List<String> {
    val trail = mutableListOf<String>()
    var parent = task.parent
    val seen = mutableSetOf(task.id)
    while (parent != null && seen.add(parent.id)) {
        val stored = loaded[parent.id]
        trail.add(0, stored?.title ?: parent.title)
        parent = stored?.parent
    }
    return trail
}

/**
 * The rows of [rows] the task [taskId] may go under: neither it nor the row stays out of task trees, both are of one
 * tenant and the person can change both, and the row is not the task itself or below it among [loaded].
 */
internal fun nestTargets(
    taskId: String,
    rows: List<TaskRow>,
    loaded: List<WorkItem>,
    byId: Map<String, WorkItem>,
): List<String> {
    val changeable = rows.none { it.id == taskId && it.readOnly }
    val task = byId[taskId]?.takeIf { changeable && it.canJoinTaskTree } ?: return emptyList()
    val moving = loaded.withDescendantsOf(taskId).mapTo(mutableSetOf()) { it.id }
    return rows.filterNot { it.readOnly }.map { it.id }.filter { id ->
        id !in moving && byId[id]?.let { it.canJoinTaskTree && it.tenant == task.tenant } == true
    }
}

/**
 * The row [taskId] becomes a subtask of when it is indented in [rows], one shown group: the nearest row above it on its
 * own level. `null` when there is none, or when the task may not go under it ([TaskRow.nestTargets]).
 */
internal fun List<TaskRow>.indentTarget(taskId: String): TaskRow? {
    val index = indexOfFirst { it.id == taskId }
    if (index < 0) return null
    val row = this[index]
    val target = subList(0, index).asReversed()
        .takeWhile { it.depth >= row.depth }
        .firstOrNull { it.depth == row.depth }
    return target?.takeIf { it.id in row.nestTargets }
}

/** [this] and every loaded task below it, the task first. */
internal fun List<WorkItem>.withDescendantsOf(taskId: String): List<WorkItem> {
    val below = groupBy { it.parent?.id }
    val found = mutableListOf<WorkItem>()
    val seen = mutableSetOf<String>()
    fun add(task: WorkItem) {
        if (!seen.add(task.id)) return
        found += task
        below[task.id].orEmpty().forEach(::add)
    }
    firstOrNull { it.id == taskId }?.let(::add)
    return found
}
