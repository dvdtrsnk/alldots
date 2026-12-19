package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CalendarAgendaPage
import cz.alldots.app.domain.CalendarAgendaRepository
import cz.alldots.app.domain.CalendarCancellationImpact
import cz.alldots.app.domain.CalendarCatalogRepository
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEdit
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarInfo
import cz.alldots.app.domain.CalendarRepository
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.CalendarWindow
import cz.alldots.app.domain.NewCalendarItem
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer

/** What the calendar reads and writes of one space the person is in: the repositories bound to that space. */
class SpaceCalendars(
    val calendar: CalendarRepository,
    val agenda: CalendarAgendaRepository,
    val catalog: CalendarCatalogRepository,
)

/**
 * The active spaces of the person, as the spaces list gives them. A list that cannot be read leaves the calendar
 * with the personal tenant alone, as the overview does.
 */
private suspend fun SpacesRepository.activeSpaces(): List<Space> =
    (spaces() as? RepositoryResult.Content)?.value.orEmpty()

/** [this] as the entries of [space], read-only for a member who is a viewer. */
private fun List<CalendarEntry>.of(space: Space): List<CalendarEntry> =
    map { it.copy(tenant = Tenant.Space(space.id), memberReadOnly = space.role == SpaceRole.VIEWER) }

private val byTime = compareBy<CalendarEntry>({ it.date }, { it.timeFrom != null }, { it.timeFrom?.minutes })

/**
 * The calendar of the personal tenant with the calendars of every active space merged in on the device: one request
 * per tenant, each answer kept apart by the tenant's api. The window merges the entries by time and keeps the
 * personal tenant's header (today, the time, the zone) and invitation count; a space whose read fails is left out and
 * named in [CalendarWindow.unavailableSpaces], while a failed personal read fails the window. A write goes to the
 * tenant of the entry it is for; a new item is created in the tenant its draft names.
 */
class MergedCalendarRepository(
    private val personal: CalendarRepository,
    private val spaces: SpacesRepository,
    private val spaceOf: (String) -> SpaceCalendars,
) : CalendarRepository {

    override suspend fun window(from: CalendarDay, to: CalendarDay): RepositoryResult<CalendarWindow> = coroutineScope {
        val personalRead = async { personal.window(from, to) }
        val active = spaces.activeSpaces()
        val spaceReads = active.map { space ->
            async { space to spaceOf(space.id).calendar.window(from, to) }
        }.awaitAll()
        when (val own = personalRead.await()) {
            is RepositoryResult.Failure -> own
            is RepositoryResult.Content -> RepositoryResult.Content(own.value.withSpaces(spaceReads))
        }
    }

    private fun CalendarWindow.withSpaces(reads: List<Pair<Space, RepositoryResult<CalendarWindow>>>): CalendarWindow {
        if (reads.isEmpty()) return this
        val entries = timeline.entries.toMutableList()
        val calendars = this.calendars.toMutableList()
        val unavailable = mutableListOf<String>()
        reads.forEach { (space, read) ->
            when (read) {
                is RepositoryResult.Failure -> unavailable += space.name
                is RepositoryResult.Content -> {
                    entries += read.value.timeline.entries.of(space)
                    calendars += read.value.calendars.map {
                        it.copy(tenant = Tenant.Space(space.id), spaceName = space.name)
                    }
                }
            }
        }
        return copy(
            timeline = timeline.copy(entries = entries.sortedWith(byTime)),
            calendars = calendars,
            unavailableSpaces = unavailable,
        )
    }

    private fun writer(entry: CalendarEntry): CalendarRepository = when (val tenant = entry.tenant) {
        Tenant.Personal -> personal
        is Tenant.Space -> spaceOf(tenant.id).calendar
    }

    override suspend fun reschedule(entry: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> =
        writer(entry).reschedule(entry, schedule)

    override suspend fun setTaskDone(entry: CalendarEntry, done: Boolean): RepositoryResult<Unit> =
        writer(entry).setTaskDone(entry, done)

    override suspend fun skipTask(entry: CalendarEntry): RepositoryResult<Unit> = writer(entry).skipTask(entry)

    override suspend fun setTraceDayTime(trace: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> =
        writer(trace).setTraceDayTime(trace, schedule)

    override suspend fun duplicate(entry: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<String> =
        writer(entry).duplicate(entry, schedule)

    override suspend fun delete(entry: CalendarEntry): RepositoryResult<Unit> = writer(entry).delete(entry)

    override suspend fun deleteFollowing(entry: CalendarEntry): RepositoryResult<Unit> =
        writer(entry).deleteFollowing(entry)

    override suspend fun rescheduleFollowing(
        entry: CalendarEntry,
        schedule: CalendarSchedule,
    ): RepositoryResult<String> = writer(entry).rescheduleFollowing(entry, schedule)

    override suspend fun putTaskInEvent(task: CalendarEntry, event: CalendarEntry): RepositoryResult<Unit> =
        writer(task).putTaskInEvent(task, event)

    override suspend fun completeTaskInEvent(task: CalendarEntry, event: CalendarEntry): RepositoryResult<Unit> =
        writer(task).completeTaskInEvent(task, event)

    override suspend fun skipTaskInEvent(task: CalendarEntry, event: CalendarEntry): RepositoryResult<Unit> =
        writer(task).skipTaskInEvent(task, event)

    override suspend fun pullTaskOutOfEvents(task: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> =
        writer(task).pullTaskOutOfEvents(task, schedule)

    override suspend fun create(draft: NewCalendarItem): RepositoryResult<String> =
        when (val tenant = draft.tenant) {
            Tenant.Personal -> personal.create(draft)
            is Tenant.Space -> spaceOf(tenant.id).calendar.create(draft)
        }
}

/**
 * The agenda of the personal tenant and of every active space, a page from each tenant that has one, merged by day and
 * time. Each tenant pages with its own cursor: [CalendarAgendaPage.nextCursor] holds the cursors of the tenants that
 * have a further page, and the next call reads those tenants only. A space whose page fails is left out of that page
 * and named in [CalendarAgendaPage.unavailableSpaces], and is not read again; a failed personal page fails the page,
 * and so does a spaces list that cannot be read when the page continues cursors, because the spaces they name cannot
 * be told from the ones that were lost.
 */
class MergedCalendarAgendaRepository(
    private val personal: CalendarAgendaRepository,
    private val spaces: SpacesRepository,
    private val spaceOf: (String) -> SpaceCalendars,
) : CalendarAgendaRepository {

    override suspend fun page(from: CalendarDay, cursor: String?): RepositoryResult<CalendarAgendaPage> =
        coroutineScope {
            val cursors = if (cursor == null) null else (decodeCursors(cursor) ?: return@coroutineScope invalid())
            val personalRead = if (cursors == null || PERSONAL in cursors) {
                async { personal.page(from, cursors?.get(PERSONAL)) }
            } else {
                null
            }
            val listed = spaces.spaces()
            if (cursors != null && listed is RepositoryResult.Failure) {
                personalRead?.cancel()
                return@coroutineScope listed
            }
            val active = (listed as? RepositoryResult.Content)?.value.orEmpty()
            val reads = active.filter { cursors == null || it.id in cursors }.map { space ->
                async { space to spaceOf(space.id).agenda.page(from, cursors?.get(space.id)) }
            }.awaitAll()
            when (val own = personalRead?.await()) {
                is RepositoryResult.Failure -> own
                is RepositoryResult.Content -> RepositoryResult.Content(merged(own.value, reads))
                null -> RepositoryResult.Content(merged(null, reads))
            }
        }

    private fun merged(
        own: CalendarAgendaPage?,
        reads: List<Pair<Space, RepositoryResult<CalendarAgendaPage>>>,
    ): CalendarAgendaPage {
        val pages = reads.mapNotNull { (space, read) -> (read as? RepositoryResult.Content)?.let { space to it.value } }
        val unavailable = reads.filter { it.second is RepositoryResult.Failure }.map { it.first.name }
        val entries = own?.entries.orEmpty() + pages.flatMap { (space, page) -> page.entries.of(space) }
        val next = buildMap {
            own?.nextCursor?.let { put(PERSONAL, it) }
            pages.forEach { (space, page) -> page.nextCursor?.let { put(space.id, it) } }
        }
        val cursor = next.takeIf { it.isNotEmpty() }?.let(::encodeCursors)
        return CalendarAgendaPage(entries.sortedWith(byTime), cursor, unavailable)
    }

    private fun invalid() = RepositoryResult.Failure(FailureKind.INVALID_DATA)

    private companion object {
        /** The key of the personal tenant in a cursor; a space is named by its id. */
        const val PERSONAL = ""
        val cursorSerializer = MapSerializer(String.serializer(), String.serializer())

        fun encodeCursors(cursors: Map<String, String>): String = ApiJson.encodeToString(cursorSerializer, cursors)

        fun decodeCursors(text: String): Map<String, String>? = try {
            ApiJson.decodeFromString(cursorSerializer, text)
        } catch (_: SerializationException) {
            null
        }
    }
}

/**
 * The calendars of the personal tenant followed by those of every active space, each of a space marked read-only for a
 * member who is a viewer there. A calendar is changed in its own tenant; adding and deleting are the personal tenant's.
 * A space whose calendars cannot be read is left out of the list.
 */
class MergedCalendarCatalogRepository(
    private val personal: CalendarCatalogRepository,
    private val spaces: SpacesRepository,
    private val spaceOf: (String) -> SpaceCalendars,
) : CalendarCatalogRepository {

    override suspend fun calendars(): RepositoryResult<List<CalendarInfo>> = coroutineScope {
        val personalRead = async { personal.calendars() }
        val reads = spaces.activeSpaces().map { space -> async { space to spaceOf(space.id).catalog.calendars() } }
            .awaitAll()
        when (val own = personalRead.await()) {
            is RepositoryResult.Failure -> own
            is RepositoryResult.Content -> RepositoryResult.Content(
                own.value + reads.flatMap { (space, read) ->
                    (read as? RepositoryResult.Content)?.value.orEmpty().map {
                        it.copy(
                            tenant = Tenant.Space(space.id),
                            spaceName = space.name,
                            memberReadOnly = space.role == SpaceRole.VIEWER,
                        )
                    }
                },
            )
        }
    }

    override suspend fun edit(calendar: CalendarInfo, change: CalendarEdit): RepositoryResult<Unit> =
        when (val tenant = calendar.tenant) {
            Tenant.Personal -> personal.edit(calendar, change)
            is Tenant.Space -> spaceOf(tenant.id).catalog.edit(calendar, change)
        }

    override suspend fun create(name: String, color: String): RepositoryResult<String> = personal.create(name, color)

    override suspend fun cancellationImpact(calendarId: String): RepositoryResult<CalendarCancellationImpact> =
        personal.cancellationImpact(calendarId)

    override suspend fun delete(calendarId: String): RepositoryResult<Unit> = personal.delete(calendarId)
}
