package cz.alldots.app.data

import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.EventAttendanceRepository
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.MailboxRepository
import cz.alldots.app.domain.PeopleDirectory
import cz.alldots.app.domain.TaskRepository

/**
 * The task, event and catalog repositories of one signed-in session, over the generic item API, the attendance of an
 * event, and the people and mailboxes its invitations are picked from.
 */
class WorkData(api: AuthenticatedApi) {
    private val items = ItemsApi(api)
    private val writes = ItemWrites(api)

    val tasks: TaskRepository = HttpTaskRepository(items, writes)
    val details: ItemRepository = HttpItemRepository(items, writes, onlyReads = api::memberOnlyReads)
    val catalog: CatalogRepository = HttpCatalogRepository(items)
    val attendance: EventAttendanceRepository = HttpEventAttendanceRepository(api)
    val people: PeopleDirectory = HttpPeopleDirectory(items, writes)
    val mailboxes: MailboxRepository = HttpMailboxRepository(api, writes, items)
}

/** Whether the person can only read the space of [this] api; the role is read when nothing said so yet. */
private suspend fun AuthenticatedApi.memberOnlyReads(): Boolean {
    val access = spaceId?.let(::spaceAccess) ?: return false
    if (!access.readOnly.value) access.refresh()
    return access.readOnly.value
}
