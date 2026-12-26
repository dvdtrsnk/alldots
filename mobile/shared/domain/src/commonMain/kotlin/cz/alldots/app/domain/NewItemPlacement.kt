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

/** What the person chose for a new item; [projectId], [calendarId] and [spaceId] are empty when not chosen. */
class NewItemChoice(
    val kind: CalendarEntryKind,
    val projectId: String,
    val calendarId: String,
    val spaceId: String,
    val assignees: List<String>?,
)

/**
 * Where [this] choice creates its item. A project alone decides the tenant: a shared one puts an event on its own
 * calendar, so none is named there, and a personal one takes no calendar of a space. Only a task of a shared project
 * carries the chosen assignees. Without a project an event is in the tenant of its calendar and a task in the space it
 * names. [offered] are the projects the person was offered and [calendarSpaces] the space of each offered calendar of a
 * space. `null` for a project or a space the item cannot be put in.
 */
fun NewItemChoice.place(offered: List<ProjectRef>, calendarSpaces: Map<String, String>): NewItemPlacement? {
    val named = calendarId.takeIf { it.isNotEmpty() }
    if (projectId.isEmpty()) {
        return tenantWithoutProject(calendarSpaces)?.let { NewItemPlacement(it, named, null, null) }
    }
    return offered.firstOrNull { it.id == projectId }?.let { project ->
        val personal = project.tenant == Tenant.Personal
        NewItemPlacement(
            tenant = project.tenant,
            calendarId = named?.takeIf { personal && it !in calendarSpaces },
            project = project,
            assignees = assignees.takeIf { !personal && kind == CalendarEntryKind.TASK },
        )
    }
}

private fun NewItemChoice.tenantWithoutProject(calendarSpaces: Map<String, String>): Tenant? {
    val space = if (kind == CalendarEntryKind.EVENT) {
        calendarSpaces[calendarId]
    } else {
        spaceId.takeIf { it in calendarSpaces.values }
    }
    return when {
        space != null -> Tenant.Space(space)
        kind == CalendarEntryKind.TASK && spaceId.isNotEmpty() -> null
        else -> Tenant.Personal
    }
}

/** Whether [this] is a new task given to others only, which the calendar of [me] is not answered with. */
fun NewCalendarItem.assignedElsewhere(me: String?): Boolean =
    kind == CalendarEntryKind.TASK && me != null && !assignees.isNullOrEmpty() && me !in assignees
