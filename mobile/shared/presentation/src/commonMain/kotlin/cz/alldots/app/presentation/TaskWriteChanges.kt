package cz.alldots.app.presentation

import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem

internal fun WorkItem.assigneesWrite(userIds: List<String>): TaskWrite? = when {
    tenant == Tenant.Personal || userIds == assignees -> null
    else -> TaskWrite(
        this,
        ItemChange.Assignees(userIds),
        reload = true,
        inverse = ItemChange.Assignees(assignees),
        undoKind = UndoKind.EDIT_TASK,
    ) { it.copy(assignees = userIds) }
}

internal fun WorkItem.flagWrite(flag: Boolean): TaskWrite? = when {
    flag == flagged -> null
    else -> TaskWrite(
        this,
        ItemChange.Flagged(flag),
        reload = false,
        inverse = ItemChange.Flagged(flagged),
        undoKind = UndoKind.FLAG_TASK,
    ) { it.copy(flagged = flag) }
}

internal fun WorkItem.rescheduleWrite(date: String?, from: String?, to: String?): TaskWrite? {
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

internal fun WorkItem.projectWrite(projectId: String?, projects: List<ProjectRef>): TaskWrite? {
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
