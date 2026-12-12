package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskSectionKind
import cz.alldots.app.core.TasksTab

enum class TasksPhase { LOADING, CONTENT, ERROR }

/**
 * One task of a list. [date] is the day it is on (the server moves a task not done forward at midnight), [movedFrom]
 * the day it was planned for when that is earlier; native code turns both into words. [overdue] marks a task still not
 * done on a day before today, [missed] a repeating task that was not done on its day.
 */
data class TaskRow(
    val id: String,
    val title: String,
    val done: Boolean,
    val flagged: Boolean,
    val date: String?,
    val timeFrom: String?,
    val timeTo: String?,
    val movedFrom: String?,
    val projectTitle: String?,
    /** The project's `#RRGGBB` colour, which its area gives it; `null` without a project or a colour. */
    val projectColor: String? = null,
    val repeat: TaskRepeat,
    /** The rule of a repeating task, for its label; `null` when it does not repeat. */
    val repeatRule: RepeatRule? = null,
    val overdue: Boolean,
    val missed: Boolean,
    /** The person decided not to do the task: a cross where a done one has a check. */
    val skipped: Boolean = false,
)

data class TaskGroup(val kind: TaskSectionKind, val rows: List<TaskRow>)

/** One choice of the filter sheet and the number of tasks it leaves. */
data class TaskFilterOption(val id: String, val title: String, val color: String?, val count: Int)

/**
 * The Tasks screen. The filter is [projectId] and [flaggedOnly]; [groups] are what it leaves, grouped by
 * day, and [matchesNothing] says a filter hid every task. [notice] is a failed write; the list shows what the server
 * holds again.
 */
data class TasksState(
    val phase: TasksPhase = TasksPhase.LOADING,
    val failure: FailureKind? = null,
    val tab: TasksTab = TasksTab.TODAY,
    val hideDone: Boolean = false,
    val projectId: String? = null,
    val flaggedOnly: Boolean = false,
    val groups: List<TaskGroup> = emptyList(),
    val openCount: Int = 0,
    val projectOptions: List<TaskFilterOption> = emptyList(),
    val projectAllCount: Int = 0,
    val matchesNothing: Boolean = false,
    val notice: FailureKind? = null,
) {
    val filterActive: Boolean get() = projectId != null || flaggedOnly
}
