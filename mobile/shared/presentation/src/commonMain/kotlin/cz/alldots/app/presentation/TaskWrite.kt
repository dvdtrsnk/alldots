package cz.alldots.app.presentation

import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.singleLineTitle

/**
 * One write to [task]: the [change] the server is asked for and what the row shows until it answers ([optimistic]).
 * The tasks are read again after the answer when [reload] is set, and the task stays in the list a moment while done
 * tasks are hidden when it [lingers].
 */
internal class TaskWrite(
    val task: WorkItem,
    val change: ItemChange,
    val reload: Boolean,
    val lingers: Boolean = false,
    val optimistic: (WorkItem) -> WorkItem,
)

/** The write [this] asks for on the task it names among [loaded], or `null` when there is none or it changes nothing. */
internal fun TasksAction.taskWrite(loaded: List<WorkItem>, projects: List<ProjectRef>): TaskWrite? = when (this) {
    is TasksAction.ToggleDone -> loaded.named(taskId)?.toggleDoneWrite()
    is TasksAction.SkipTask -> loaded.named(taskId)?.skipWrite()
    is TasksAction.Rename -> loaded.named(taskId)?.renameWrite(singleLineTitle(title))
    is TasksAction.SetNotes -> loaded.named(taskId)?.notesWrite(notes.trim())
    is TasksAction.FlagTask -> loaded.named(taskId)?.flagWrite(flagged)
    is TasksAction.Reschedule -> loaded.named(taskId)?.rescheduleWrite(date, timeFrom, timeTo)
    is TasksAction.MoveToProject -> loaded.named(taskId)?.projectWrite(projectId, projects)
    is TasksAction.MoveTask,
    is TasksAction.SelectTab, TasksAction.ToggleHideDone, is TasksAction.SetProject, is TasksAction.SetFlaggedOnly,
    is TasksAction.SetIncludeSubprojects, TasksAction.ClearFilters, TasksAction.Retry, TasksAction.Refresh,
    is TasksAction.Search, is TasksAction.Add, is TasksAction.OpenDetails, TasksAction.DismissNotice,
    -> null
}

private fun List<WorkItem>.named(taskId: String): WorkItem? = firstOrNull { it.id == taskId }

private fun WorkItem.toggleDoneWrite(): TaskWrite {
    val done = status == TaskStatus.NOT_DONE || status == TaskStatus.MISSED
    return TaskWrite(this, ItemChange.Done(done), reload = true, lingers = done) {
        it.copy(status = if (done) TaskStatus.DONE else TaskStatus.NOT_DONE)
    }
}

private fun WorkItem.skipWrite(): TaskWrite =
    TaskWrite(this, ItemChange.WontDo, reload = true, lingers = true) { it.copy(status = TaskStatus.WONT_DO) }

private fun WorkItem.renameWrite(newTitle: String): TaskWrite? = when {
    newTitle.isEmpty() || newTitle == title -> null
    else -> TaskWrite(this, ItemChange.Title(newTitle), reload = false) { it.copy(title = newTitle) }
}

private fun WorkItem.notesWrite(notes: String): TaskWrite? = when {
    notes == description.trim() -> null
    else -> TaskWrite(this, ItemChange.Description(notes), reload = false) { it.copy(description = notes) }
}

private fun WorkItem.flagWrite(flag: Boolean): TaskWrite? = when {
    flag == flagged -> null
    else -> TaskWrite(this, ItemChange.Flagged(flag), reload = false) { it.copy(flagged = flag) }
}

private fun WorkItem.rescheduleWrite(date: String?, from: String?, to: String?): TaskWrite? {
    val timeFrom = from.takeIf { date != null }
    val timeTo = to.takeIf { timeFrom != null && it != null && it > timeFrom }
    val next = schedule.copy(date = date, timeFrom = timeFrom, timeTo = timeTo)
    return when (next) {
        schedule -> null
        else -> TaskWrite(this, ItemChange.Reschedule(next), reload = true) {
            it.copy(schedule = next, effectiveDate = null)
        }
    }
}

private fun WorkItem.projectWrite(projectId: String?, projects: List<ProjectRef>): TaskWrite? {
    val target = projectId?.let { id -> projects.firstOrNull { it.id == id } }
    return when {
        projectId == project?.id -> null
        projectId != null && target == null -> null
        else -> TaskWrite(this, ItemChange.Project(projectId), reload = true) { it.copy(project = target) }
    }
}
