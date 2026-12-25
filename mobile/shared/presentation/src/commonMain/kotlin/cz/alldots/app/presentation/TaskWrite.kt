package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.IsoDate
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.holding
import cz.alldots.app.domain.singleLineTitle

/**
 * One write to [task]: the [change] the server is asked for and what the row shows until it answers ([optimistic]).
 * The tasks are read again after the answer when [reload] is set, and the task stays in the list a moment while done
 * tasks are hidden when it [lingers]. [inverse] is the change that puts the task back as it was and [undoKind] says
 * what the person did; without an [inverse] the write cannot be undone. [over] is the change that would set what the
 * person saw, for a write whose task shows something else by the time it is sent: the row shows the project just picked,
 * so the one it showed before is named.
 */
internal class TaskWrite(
    val task: WorkItem,
    val change: ItemChange,
    val reload: Boolean,
    val lingers: Boolean = false,
    val inverse: ItemChange? = null,
    val undoKind: UndoKind? = null,
    val over: ItemChange? = inverse?.takeIf { it is ItemChange.OneTarget },
    val optimistic: (WorkItem) -> WorkItem,
) {
    /** The change that sets what the row showed where this write goes when the person made it. */
    val shown: ItemChange? get() = task.holding(change)

    /** This write, made in a card that showed [shown] of the task. */
    fun over(shown: ShownTask): TaskWrite =
        TaskWrite(task, change, reload, lingers, inverse, undoKind, shown.where(change, task) ?: over, optimistic)

    /**
     * The change that sets what [this] showed of [task] where [change] writes; `null` where the row still shows the
     * same, whatever the server holds behind it, and for a change no card makes.
     */
    private fun ShownTask.where(change: ItemChange, task: WorkItem): ItemChange? {
        val day = task.effectiveDate ?: task.schedule.date
        val now = task.schedule
        val moved = Triple(date, timeFrom, timeTo) != Triple(day, now.timeFrom, now.timeTo)
        return when {
            change is ItemChange.Title && title != task.title -> ItemChange.Title(title)
            change is ItemChange.Description && notes != task.description.trim() -> ItemChange.Description(notes)
            change is ItemChange.Flagged && flagged != task.flagged -> ItemChange.Flagged(flagged)
            change is ItemChange.Project && projectId != task.project?.id -> ItemChange.Project(projectId)
            change is ItemChange.Reschedule && moved ->
                ItemChange.Reschedule(now.copy(date = date, timeFrom = timeFrom, timeTo = timeTo))
            else -> null
        }
    }
}

/**
 * The writes [this] asks for: those of the new place and parent of a dragged task and of the tasks of its day on
 * [today] among [inDay], read against the shown [groups], or the one [taskWrite] names.
 */
internal fun TasksAction.taskWrites(
    loaded: List<WorkItem>,
    projects: List<ProjectRef>,
    groups: List<TaskGroup>,
    today: IsoDate?,
    inDay: List<WorkItem>,
): List<TaskWrite> = when {
    this is TasksAction.MoveTask -> today?.let { writes(inDay, groups, it) }.orEmpty()
    this is TasksAction.MoveTasks -> today?.let { writes(inDay, groups, it) }.orEmpty()
    this is TasksAction.Batch -> actions.flatMap { it.taskWrites(loaded, projects, groups, today, inDay) }
        .map { write -> shown?.let(write::over) ?: write }
    else -> listOfNotNull(taskWrite(loaded, projects, groups))
}

/**
 * The write [this] asks for on the task it names among [loaded], or `null` when there is none or it changes nothing.
 * An indent reads the task above in the shown [groups].
 */
internal fun TasksAction.taskWrite(
    loaded: List<WorkItem>,
    projects: List<ProjectRef>,
    groups: List<TaskGroup>,
): TaskWrite? = when (this) {
    is TasksAction.ToggleDone -> loaded.named(taskId)?.toggleDoneWrite()
    is TasksAction.SkipTask -> loaded.named(taskId)?.skipWrite()
    is TasksAction.Rename -> loaded.named(taskId)?.renameWrite(singleLineTitle(title))
    is TasksAction.SetNotes -> loaded.named(taskId)?.notesWrite(notes.trim())
    is TasksAction.FlagTask -> loaded.named(taskId)?.flagWrite(flagged)
    is TasksAction.Reschedule -> loaded.named(taskId)?.rescheduleWrite(date, timeFrom, timeTo)
    is TasksAction.MoveToProject -> loaded.named(taskId)?.projectWrite(projectId, projects)
    is TasksAction.IndentTask -> groups.firstOrNull { group -> group.rows.any { it.id == taskId } }
        ?.rows?.indentTarget(taskId)
        ?.let { target -> loaded.named(taskId)?.parentWrite(EntityRef(target.id, target.title)) }
    is TasksAction.OutdentTask -> loaded.named(taskId)?.outdentWrite(loaded)
    is TasksAction.SetAssignees -> loaded.named(taskId)?.assigneesWrite(userIds)
    is TasksAction.MoveTask, is TasksAction.MoveTasks, is TasksAction.DeleteTask, is TasksAction.DeleteTasks,
    is TasksAction.Batch,
    is TasksAction.SelectTab, TasksAction.ToggleHideDone, is TasksAction.SetProject, is TasksAction.SetFlaggedOnly,
    is TasksAction.SetHabitsOnly, is TasksAction.SetIncludeSubprojects, TasksAction.ClearFilters, TasksAction.Retry,
    TasksAction.Refresh, is TasksAction.SetAssignedToMeOnly, TasksAction.ConfirmMove, TasksAction.DismissMove,
    is TasksAction.Search, is TasksAction.Add, is TasksAction.OpenDetails, TasksAction.DismissNotice,
    -> null
}

internal fun List<WorkItem>.named(taskId: String): WorkItem? = firstOrNull { it.id == taskId }

private fun WorkItem.toggleDoneWrite(): TaskWrite {
    val done = finishesOnTick
    return TaskWrite(
        this,
        ItemChange.Done(done),
        reload = true,
        lingers = done,
        inverse = ItemChange.Done(!done).takeIf { repeat == TaskRepeat.NONE },
        undoKind = UndoKind.COMPLETE_TASK,
    ) {
        it.copy(status = if (done) TaskStatus.DONE else TaskStatus.NOT_DONE)
    }
}

private fun WorkItem.skipWrite(): TaskWrite =
    TaskWrite(this, ItemChange.WontDo, reload = true, lingers = true) { it.copy(status = TaskStatus.WONT_DO) }

private fun WorkItem.renameWrite(newTitle: String): TaskWrite? = when {
    newTitle.isEmpty() || newTitle == title -> null
    else -> TaskWrite(
        this,
        ItemChange.Title(newTitle),
        reload = false,
        inverse = ItemChange.Title(title),
        undoKind = UndoKind.EDIT_TASK,
    ) { it.copy(title = newTitle) }
}

private fun WorkItem.notesWrite(notes: String): TaskWrite? = when {
    notes == description.trim() -> null
    else -> TaskWrite(
        this,
        ItemChange.Description(notes),
        reload = false,
        inverse = ItemChange.Description(description),
        undoKind = UndoKind.EDIT_TASK,
    ) { it.copy(description = notes) }
}

private fun WorkItem.assigneesWrite(userIds: List<String>): TaskWrite? = when {
    tenant == Tenant.Personal || userIds == assignees -> null
    else -> TaskWrite(
        this,
        ItemChange.Assignees(userIds),
        reload = true,
        inverse = ItemChange.Assignees(assignees),
        undoKind = UndoKind.EDIT_TASK,
    ) { it.copy(assignees = userIds) }
}

private fun WorkItem.flagWrite(flag: Boolean): TaskWrite? = when {
    flag == flagged -> null
    else -> TaskWrite(
        this,
        ItemChange.Flagged(flag),
        reload = false,
        inverse = ItemChange.Flagged(flagged),
        undoKind = UndoKind.FLAG_TASK,
    ) { it.copy(flagged = flag) }
}

private fun WorkItem.rescheduleWrite(date: String?, from: String?, to: String?): TaskWrite? {
    val timeFrom = from.takeIf { date != null }
    val timeTo = to.takeIf { timeFrom != null && it != null && it > timeFrom }
    val next = schedule.copy(date = date, timeFrom = timeFrom, timeTo = timeTo)
    return when (next) {
        schedule -> null
        else -> TaskWrite(
            this,
            ItemChange.Reschedule(next),
            reload = true,
            inverse = ItemChange.Reschedule(schedule),
            undoKind = UndoKind.EDIT_TASK,
        ) { it.copy(schedule = next, effectiveDate = null) }
    }
}

private fun WorkItem.projectWrite(projectId: String?, projects: List<ProjectRef>): TaskWrite? {
    val target = projectId?.let { id -> projects.firstOrNull { it.id == id } }
    return when {
        projectId == project?.id -> null
        projectId != null && target == null -> null
        else -> TaskWrite(
            this,
            ItemChange.Project(projectId),
            reload = true,
            inverse = ItemChange.Project(project?.id),
            undoKind = UndoKind.EDIT_TASK,
        ) { it.copy(project = target) }
    }
}
