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
    /** The task's notes as written, empty for none. */
    val notes: String = "",
    val done: Boolean,
    val flagged: Boolean,
    val date: String?,
    val timeFrom: String?,
    val timeTo: String?,
    val movedFrom: String?,
    /** The id of the project the task is in, `null` without one. */
    val projectId: String? = null,
    val projectTitle: String?,
    /** The project's `#RRGGBB` colour, which its area gives it; `null` without a project or a colour. */
    val projectColor: String? = null,
    val repeat: TaskRepeat,
    /** The rule of a repeating task, for its label; `null` when it does not repeat. */
    val repeatRule: RepeatRule? = null,
    /** The series of the task is tracked as a habit. */
    val habit: Boolean = false,
    val overdue: Boolean,
    val missed: Boolean,
    /** The person decided not to do the task: a cross where a done one has a check. */
    val skipped: Boolean = false,
    /** The task belongs to a project below the one the list is filtered to, whose name [projectTitle] is. */
    val fromSubproject: Boolean = false,
    /** How many levels below the top of its group the task is shown: under its parent when that is in the group. */
    val depth: Int = 0,
    /**
     * The titles of the tasks the task is a subtask of, the top one first, when it is not shown under its parent;
     * empty for a task at the top or one shown under its parent.
     */
    val parentTrail: List<String> = emptyList(),
    /** Tasks are stored below this one: deleting it deletes them too. */
    val hasSubtasks: Boolean = false,
    /** The id of the space the task of a space is in, `null` for a personal task; such a task opens and changes there. */
    val spaceId: String? = null,
    /** The member can only read the space the task is in: the row offers no change. */
    val readOnly: Boolean = false,
    /** The task can be deleted from the list it is shown in; a viewer of its tenant cannot. */
    val canDelete: Boolean = true,
    /** The task can become a subtask of the task shown above it on its level. */
    val canIndent: Boolean = false,
    /** The tasks of its group it can be dropped onto to become their subtask. */
    val nestTargets: List<String> = emptyList(),
    /** The task is a subtask and can move one level up. */
    val canOutdent: Boolean = false,
    /** The row's project is the root of a shared one. */
    val projectShared: Boolean = false,
    /** Who a task of a shared project is assigned to, as far as the members list named them. */
    val assignees: List<MemberView> = emptyList(),
) {
    /**
     * Tasks with the same key can be below one another: a task tree is of one tenant. `null` for a task the person
     * only reads, which keeps its place in its tree, its own and as a parent.
     */
    val treeKey: String? get() = if (readOnly) null else spaceId.orEmpty()
}

/** A task just moved to the trash, which the person can still bring back, the first of [count] deleted together. */
data class DeletedTask(val id: String, val title: String, val count: Int = 1)

data class TaskGroup(val kind: TaskSectionKind, val rows: List<TaskRow>)

/**
 * One choice of the filter sheet and the number of tasks it leaves. [ancestors] are the names above the project, the
 * top-level project's first, so two projects of one name under different parents can be told apart as "Parent > Child".
 */
data class TaskFilterOption(
    val id: String,
    val title: String,
    val color: String?,
    val count: Int,
    val ancestors: List<String> = emptyList(),
    /** The shared space the project lives in; `null` for the person's own tenant. */
    val spaceId: String? = null,
    val isShared: Boolean = false,
)

/**
 * The Tasks screen. The filter is [projectId], [flaggedOnly] and [habitsOnly] (the tasks of tracked habits); with [includeSubprojects] the project stands for the
 * projects below it too, which is what the count of each of [projectOptions] follows. [groups] are what the filter
 * leaves, grouped by day, and [matchesNothing] says a filter or the [search] text hid every task. [switching] is a
 * tab whose tasks are still on their way, while the list shows the ones it had. [newTaskDate] is the day a task added
 * here starts on (`null` is no day). [saving] is a task being created or changed that the server has not answered
 * yet. [notice] is a failed write; the list shows what the server holds again. [deleted] is the task deleted last,
 * offered back for a moment.
 */
data class TasksState(
    val phase: TasksPhase = TasksPhase.LOADING,
    val failure: FailureKind? = null,
    val tab: TasksTab = TasksTab.TODAY,
    val hideDone: Boolean = false,
    val projectId: String? = null,
    val flaggedOnly: Boolean = false,
    val habitsOnly: Boolean = false,
    /** Whether the Habits app module is on, which the habit filter and the habit mark of a row depend on. */
    val habitsEnabled: Boolean = false,
    val includeSubprojects: Boolean = true,
    val search: String = "",
    val switching: Boolean = false,
    val newTaskDate: String? = null,
    val saving: Boolean = false,
    val groups: List<TaskGroup> = emptyList(),
    val openCount: Int = 0,
    val projectOptions: List<TaskFilterOption> = emptyList(),
    val projectAllCount: Int = 0,
    val matchesNothing: Boolean = false,
    val notice: FailureKind? = null,
    /** The task deleted last, offered back for a moment; `null` when there is none. */
    val deleted: DeletedTask? = null,
    /** The tasks are those of a shared space, which offers no habit, attendance or Semp. */
    val inSpace: Boolean = false,
    /** The member can only read: the list offers no create, edit, delete or reorder. */
    val readOnly: Boolean = false,
    /** The signed-in person. */
    val me: String? = null,
    /** The names of the shared projects whose tasks could not be read and so are not listed. */
    val unavailableProjects: List<String> = emptyList(),
    val assignedToMeOnly: Boolean = false,
    /** Whether there is a shared project, and so a filter to the tasks assigned to the person. */
    val offersAssignedToMe: Boolean = false,
    /** The move of a task to a project of another tenant. */
    val move: ItemMoveView = ItemMoveView(),
) {
    val filterActive: Boolean get() = projectId != null || flaggedOnly || habitsOnly || assignedToMeOnly
}
