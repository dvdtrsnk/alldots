package cz.alldots.app.presentation

import cz.alldots.app.core.TaskSectionKind
import cz.alldots.app.core.TasksTab

sealed interface TasksAction {
    data class SelectTab(val tab: TasksTab) : TasksAction
    data object ToggleHideDone : TasksAction

    /** `null` is every project. */
    data class SetProject(val projectId: String?) : TasksAction
    data class SetFlaggedOnly(val flaggedOnly: Boolean) : TasksAction

    /** Narrows the list to the tasks of tracked habits. */
    data class SetHabitsOnly(val habitsOnly: Boolean) : TasksAction

    /**
     * Whether a project stands for its subprojects too (`true`) or only itself ("Only this project"); the tasks of the
     * chosen project and the count beside each project of the filter follow it.
     */
    data class SetIncludeSubprojects(val include: Boolean) : TasksAction

    /** Narrows the list to the tasks assigned to the person, or stops to. */
    data class SetAssignedToMeOnly(val only: Boolean) : TasksAction
    data object ClearFilters : TasksAction

    /** Loads the tasks again behind the failure screen. */
    data object Retry : TasksAction

    /** Loads the tasks again without leaving the list (pull to refresh). */
    data object Refresh : TasksAction
    data class ToggleDone(val taskId: String) : TasksAction

    /** The task will not be done: a quick second tap on its check mark. */
    data class SkipTask(val taskId: String) : TasksAction
    data class Rename(val taskId: String, val title: String) : TasksAction
    data class SetNotes(val taskId: String, val notes: String) : TasksAction
    data class FlagTask(val taskId: String, val flagged: Boolean) : TasksAction

    /** Moves the task, with every task below it, to the trash; it is offered back for a moment. */
    data class DeleteTask(val taskId: String) : TasksAction

    /** Moves the tasks, each with every task below it, to the trash as one gesture: one undo brings them all back. */
    data class DeleteTasks(val taskIds: List<String>) : TasksAction

    /**
     * The writes of one gesture, such as the fields of a card that was closed: one undo takes them all back. Only the
     * actions that write a task count. [shown] is what the card showed of its task when it was opened, passed when the
     * list shows the task otherwise by now.
     */
    data class Batch(val actions: List<TasksAction>, val shown: ShownTask? = null) : TasksAction

    /** Makes the task a subtask of the task shown above it on its level, when it [TaskRow.canIndent]. */
    data class IndentTask(val taskId: String) : TasksAction

    /** Moves a subtask one level up: it becomes a subtask of its parent's parent, or a task at the top. */
    data class OutdentTask(val taskId: String) : TasksAction

    /** A new day and times for a task (`null` is none); an end that does not come after the start is dropped. */
    data class Reschedule(
        val taskId: String,
        val date: String?,
        val timeFrom: String?,
        val timeTo: String?,
    ) : TasksAction

    /** `null` takes the task out of its project. */
    data class MoveToProject(val taskId: String, val projectId: String?) : TasksAction

    /**
     * The task dragged to the group [section], between the shown tasks [afterTaskId] and [beforeTaskId] (`null` at the
     * group's start or end), or onto the shown task [ontoTaskId], which makes it that task's last subtask. It takes the
     * day of the task above it (`TaskArrangement`); a move into the late group from another group, or one that leaves
     * the task where it was, changes nothing. Put between tasks it takes the level of the task below it: a subtask of
     * that task's parent, or a task at the top.
     */
    /** Assigns a task of a shared project to the members [userIds], to nobody when it is empty. */
    data class SetAssignees(val taskId: String, val userIds: List<String>) : TasksAction

    /** Moves the task the shown offer is about. */
    data object ConfirmMove : TasksAction

    /** Takes down what is shown of a move and drops the moves that wait for it. */
    data object DismissMove : TasksAction

    data class MoveTask(
        val taskId: String,
        val section: TaskSectionKind,
        val afterTaskId: String?,
        val beforeTaskId: String?,
        val ontoTaskId: String?,
    ) : TasksAction

    /**
     * The tasks dragged together, in the order they are shown, to one place as [MoveTask] says: they follow each other
     * there, and a task below another of them stays below it. One undo takes the whole move back.
     */
    data class MoveTasks(
        val taskIds: List<String>,
        val section: TaskSectionKind,
        val afterTaskId: String?,
        val beforeTaskId: String?,
        val ontoTaskId: String?,
    ) : TasksAction

    /** The text of the search field; an empty text clears the search. */
    data class Search(val text: String) : TasksAction

    /**
     * A new task. A blank [title] adds nothing, and a [timeFrom] without a [date] is dropped. With [openDetails] the
     * Podrobnosti of the created task open once it is stored.
     */
    data class Add(
        val title: String,
        val notes: String,
        val date: String?,
        val timeFrom: String?,
        val projectId: String?,
        val flagged: Boolean,
        val openDetails: Boolean,
        /** Whom the person assigned the task to; `null` when they did not choose. */
        val assignees: List<String>? = null,
    ) : TasksAction
    data class OpenDetails(val taskId: String) : TasksAction
    data object DismissNotice : TasksAction
}

/** What a task's card shows of the task it is opened on, in the fields a person changes there. */
data class ShownTask(
    val title: String,
    val notes: String,
    val date: String?,
    val timeFrom: String?,
    val timeTo: String?,
    val projectId: String?,
    val flagged: Boolean,
)

sealed interface TasksEffect {
    /** Opens the task; a task of a shared space opens in the space [spaceId]. */
    data class OpenDetails(val taskId: String, val spaceId: String? = null) : TasksEffect

    /** A new task whose details are not to open was stored. */
    data object Added : TasksEffect

    /** The new [task] was not stored, for the person to send it again; the state says why in its notice. */
    data class AddRefused(val task: TasksAction.Add) : TasksEffect
}
