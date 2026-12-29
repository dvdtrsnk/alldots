package cz.alldots.app.domain

import cz.alldots.app.core.ProjectRef

/** The projects a new item can be put in: those in a tenant the person may write to. */
fun List<ProjectRef>.takingNewItems(): List<ProjectRef> = filterNot { it.readOnly }

/** Where a new item is created: in [tenant], on the calendar [calendarId] names there, in [project]. */
class NewItemPlacement(
    val tenant: Tenant,
    val calendarId: String?,
    val project: ProjectRef?,
    val assignees: List<String>?
)

/** What the person chose for a new item; [projectId] and [calendarId] are empty when not chosen. */
class NewItemChoice(
    val kind: CalendarEntryKind,
    val projectId: String,
    val calendarId: String,
    val assignees: List<String>?,
)

/**
 * Where [this] choice creates its item. A project alone decides the tenant: a shared one puts an event on its own
 * calendar, so none is named there, and only a task of a shared project carries the chosen assignees. Without a project
 * the item is the person's own. [offered] are the projects the person was offered; `null` for another project.
 */
fun NewItemChoice.place(offered: List<ProjectRef>): NewItemPlacement? {
    val named = calendarId.takeIf { it.isNotEmpty() }
    if (projectId.isEmpty()) return NewItemPlacement(Tenant.Personal, named, null, null)
    return offered.firstOrNull { it.id == projectId }?.let { project ->
        val personal = project.tenant == Tenant.Personal
        NewItemPlacement(
            tenant = project.tenant,
            calendarId = named?.takeIf { personal },
            project = project,
            assignees = assignees.takeIf { !personal && kind == CalendarEntryKind.TASK },
        )
    }
}

/** Whether a task with [assignees] is given to others only, so the calendar of [me] is not answered with it. */
fun isForOthersOnly(assignees: List<String>?, me: String?): Boolean =
    me != null && !assignees.isNullOrEmpty() && me !in assignees
