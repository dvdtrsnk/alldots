package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CalendarAgendaPage
import cz.alldots.app.domain.CalendarAgendaRepository
import cz.alldots.app.domain.CalendarCancellationImpact
import cz.alldots.app.domain.CalendarCatalogRepository
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEdit
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarInfo
import cz.alldots.app.domain.CalendarRepository
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.CalendarWindow
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.NewCalendarItem
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SHARED_EVENT_COLOR
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceClock
import cz.alldots.app.domain.SpaceZones
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.map
import cz.alldots.app.domain.sharedIds
import cz.alldots.app.domain.then
import cz.alldots.app.domain.withoutShadowedBy
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.Serializable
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

/**
 * [this] as the entries of [space] on the person's clock, read-only for a member who is a viewer. The holidays are left
 * out: the personal tenant gives the same days, on a calendar the person can hide.
 */
private fun List<CalendarEntry>.of(space: Space, clock: SpaceClock): List<CalendarEntry> =
    filter { it.kind != CalendarEntryKind.HOLIDAY }.map {
        clock.shown(it).copy(tenant = Tenant.Space(space.id), memberReadOnly = space.role == SpaceRole.VIEWER)
    }

private val CalendarEntry.lastDay: CalendarDay get() = endDate ?: date

/** Whether this is the clock of a space in another zone than the person's; one that is not known is not. */
private val RepositoryResult<SpaceClock>?.differs: Boolean
    get() = (this as? RepositoryResult.Content)?.value?.differs == true

/**
 * [this] in the colour it has in the person's own projects: that of the person's area, which the space does not know,
 * before the one the entry was answered with, before the project's in [tree].
 */
private fun CalendarEntry.coloredBy(tree: ProjectTree?): CalendarEntry {
    val project = projectId?.let { tree?.node(it) } ?: return this
    return copy(projectColor = project.areaColor ?: projectColor ?: project.color)
}

/** Holds which tenant each of [entries] is in; an id with `@` is not an item's. */
private fun ItemTenants.learnOf(entries: List<CalendarEntry>, tenant: Tenant, asked: StoredSession?) =
    learn(entries.map { it.id }.filterNot { '@' in it }, tenant, asked)

/** Runs [reads] of the tenants, many in one request when [spaces] are read beside the personal tenant. */
private suspend fun <T> AuthenticatedApi.together(spaces: List<Space>, reads: suspend CoroutineScope.() -> T): T =
    if (spaces.isEmpty()) coroutineScope(reads) else batched(reads)

/** The project tree, read beside the calendars of [spaces] only when there is one. */
private fun CoroutineScope.treeFor(
    spaces: List<Space>,
    projects: suspend () -> RepositoryResult<ProjectTree>,
): Deferred<RepositoryResult<ProjectTree>>? =
    if (spaces.isNotEmpty()) async { projects() } else null

private suspend fun Deferred<RepositoryResult<ProjectTree>>?.treeOrNull(): ProjectTree? =
    (this?.await() as? RepositoryResult.Content)?.value

/** The person whose birthday this is, as its id `birthday:<personId>:<year>` names them. */
private val CalendarEntry.birthdayOf: String?
    get() = if (kind == CalendarEntryKind.BIRTHDAY) id.split(':').getOrNull(1) else null

/**
 * The people among the birthdays of [entries] that are copies of the person's own, as [copies] tell: the person's own
 * calendar has each such birthday from the original. [copies] are read only when there is a birthday.
 */
private suspend fun copiedAmong(entries: List<CalendarEntry>, copies: suspend () -> Set<String>): Set<String> =
    if (entries.any { it.birthdayOf != null }) copies() else emptySet()

private val byTime = compareBy<CalendarEntry>({ it.date }, { it.timeFrom != null }, { it.timeFrom?.minutes })

/**
 * The calendar of the personal tenant with the calendars of every active space merged in on the device: each tenant is
 * read by its own repository, so each answer is kept apart by the tenant's api, and with spaces the reads go out many
 * in one request. The window merges the entries by time and keeps the personal tenant's header (today, the time, the
 * zone) and invitation count; a space whose read fails is left out and named in [CalendarWindow.unavailableSpaces],
 * while a failed personal read fails the window. An item both the personal tenant and a space answer is shown as the
 * space has it, and [tenants] learns where each item is. An entry of a space in a shared project takes the colour of
 * [projects], and a birthday of a space's person who is one of [copies] is left out. A write goes to the tenant of the
 * entry it is for; a new item is created in the tenant its draft names. Every schedule it takes and answers is on the
 * person's clock: a space's are converted from the zone its timeline names to the personal timeline's and back in a
 * write of a schedule, which uses the zones of the last window read or, before one was read, those of [zones]. A space
 * that [zones] show to be in another zone is asked for a day more on each side; without the person's zone there the
 * request stays as it is. A space whose timeline names a zone the device does not know is left out as unavailable and
 * takes no write of a schedule.
 */
@Suppress("LongParameterList") // What both tenants' reads and their colors need.
class MergedCalendarRepository(
    private val personal: CalendarRepository,
    private val spaces: SpacesRepository,
    private val zones: SpaceZones,
    private val spaceOf: (String) -> SpaceCalendars,
    private val projects: suspend () -> RepositoryResult<ProjectTree>,
    private val api: AuthenticatedApi,
    private val tenants: ItemTenants,
    private val copies: suspend () -> Set<String> = { emptySet() },
) : CalendarRepository {

    /** The clock the timeline of each space named in the last window read, by the space's id. */
    private val clocks = MutableStateFlow<Map<String, RepositoryResult<SpaceClock>>>(emptyMap())

    override suspend fun window(from: CalendarDay, to: CalendarDay): RepositoryResult<CalendarWindow> {
        val asked = tenants.asking()
        val active = spaces.activeSpaces()
        val expected = zones.clocksOf(active)
        val (personalRead, spaceReads, tree) = api.together(active) {
            val own = async { personal.window(from, to) }
            val theirs = active.map { space ->
                val margin = if (expected[space.id].differs) 1 else 0
                async { space to spaceOf(space.id).calendar.window(from.plusDays(-margin), to.plusDays(margin)) }
            }
            val projectTree = treeFor(active, projects)
            Triple(own.await(), theirs.awaitAll(), projectTree.treeOrNull())
        }
        return when (personalRead) {
            is RepositoryResult.Failure -> personalRead
            is RepositoryResult.Content -> {
                val theirs = spaceReads.flatMap { (_, read) ->
                    (read as? RepositoryResult.Content)?.value?.timeline?.entries.orEmpty()
                }
                val copied = copiedAmong(theirs, copies)
                RepositoryResult.Content(
                    personalRead.value.withSpaces(spaceReads, tree, asked) { space, clock, entry ->
                        val moved = clock.differs || expected[space.id].differs
                        entry.birthdayOf !in copied && (!moved || (entry.date <= to && entry.lastDay >= from))
                    },
                )
            }
        }
    }

    /** The window with what the [reads] of the spaces found; an entry of theirs that is not [inRange] is left out. */
    private fun CalendarWindow.withSpaces(
        reads: List<Pair<Space, RepositoryResult<CalendarWindow>>>,
        tree: ProjectTree?,
        asked: StoredSession?,
        inRange: (Space, SpaceClock, CalendarEntry) -> Boolean,
    ): CalendarWindow {
        tenants.learnOf(timeline.entries, Tenant.Personal, asked)
        if (reads.isEmpty()) return also { clocks.value = emptyMap() }
        val entries = mutableListOf<CalendarEntry>()
        val shared = mutableSetOf<String>()
        val calendars = this.calendars.toMutableList()
        val unavailable = mutableListOf<String>()
        val named = mutableMapOf<String, RepositoryResult<SpaceClock>>()
        reads.forEach { (space, read) ->
            val clock = read.then { SpaceClock.of(space = it.timeline.timezone, person = timeline.timezone) }
            if (read is RepositoryResult.Content) named[space.id] = clock
            if (read is RepositoryResult.Content && clock is RepositoryResult.Content) {
                val theirs = read.value.timeline.entries.of(space, clock.value)
                tenants.learnOf(theirs, Tenant.Space(space.id), asked)
                shared += theirs.map { it.id }
                entries += theirs.filter { inRange(space, clock.value, it) }.map { it.coloredBy(tree) }
                calendars += read.value.calendars.map {
                    it.copy(tenant = Tenant.Space(space.id), spaceName = space.project.name)
                }
            } else {
                unavailable += space.project.name
            }
        }
        clocks.value = named
        val own = timeline.entries.withoutShadowedBy(shared)
        return copy(
            timeline = timeline.copy(entries = (own + entries).sortedWith(byTime)),
            calendars = calendars,
            unavailableSpaces = unavailable,
        )
    }

    private fun writer(entry: CalendarEntry): CalendarRepository = when (val tenant = entry.tenant) {
        Tenant.Personal -> personal
        is Tenant.Space -> spaceOf(tenant.id).calendar
    }

    /** [write] with the repository of [tenant] and its clock; without a known clock nothing is written. */
    private suspend fun <T> scheduling(
        tenant: Tenant,
        write: suspend CalendarRepository.(SpaceClock) -> RepositoryResult<T>,
    ): RepositoryResult<T> = when (tenant) {
        Tenant.Personal -> personal.write(SpaceClock.Same)
        is Tenant.Space -> (clocks.value[tenant.id] ?: zones.clockOf(tenant.id)).then { clock ->
            spaceOf(tenant.id).calendar.write(clock)
        }
    }

    override suspend fun reschedule(
        entry: CalendarEntry,
        schedule: CalendarSchedule,
        over: CalendarSchedule?,
    ): RepositoryResult<Unit> = scheduling(entry.tenant) { clock ->
        reschedule(clock.stored(entry), clock.stored(schedule, entry), over?.let { clock.stored(it, entry) })
    }

    override suspend fun setTaskDone(entry: CalendarEntry, done: Boolean, over: String?): RepositoryResult<Unit> =
        writer(entry).setTaskDone(entry, done, over)

    override suspend fun skipTask(entry: CalendarEntry, over: String?): RepositoryResult<Unit> =
        writer(entry).skipTask(entry, over)

    override suspend fun storedSchedule(entry: CalendarEntry, schedule: CalendarSchedule): CalendarSchedule {
        val stored = scheduling(entry.tenant) { clock -> RepositoryResult.Content(clock.stored(schedule, entry)) }
        return (stored as? RepositoryResult.Content)?.value ?: schedule
    }

    /** A trace keeps the day its tenant stores: a time that is on another day there is refused. */
    override suspend fun setTraceDayTime(trace: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> =
        scheduling(trace.tenant) { clock ->
            val stored = clock.stored(trace)
            val target = clock.stored(schedule, trace)
            if (target.allDay || target.date == stored.date) {
                setTraceDayTime(stored, target.copy(date = stored.date))
            } else {
                RepositoryResult.Failure(FailureKind.REJECTED)
            }
        }

    override suspend fun duplicate(entry: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<String> {
        val asked = tenants.asking()
        return scheduling(entry.tenant) { clock -> duplicate(clock.stored(entry), clock.stored(schedule, entry)) }
            .learnedIn(entry.tenant, asked)
    }

    override suspend fun delete(entry: CalendarEntry): RepositoryResult<Unit> = writer(entry).delete(entry)

    override suspend fun deleteFollowing(entry: CalendarEntry): RepositoryResult<Unit> =
        writer(entry).deleteFollowing(entry)

    override suspend fun rescheduleFollowing(
        entry: CalendarEntry,
        schedule: CalendarSchedule,
        over: CalendarSchedule?,
    ): RepositoryResult<String> = scheduling(entry.tenant) { clock ->
        rescheduleFollowing(clock.stored(entry), clock.stored(schedule, entry), over?.let { clock.stored(it, entry) })
    }

    override suspend fun putTaskInEvent(task: CalendarEntry, event: CalendarEntry): RepositoryResult<Unit> =
        writer(task).putTaskInEvent(task, event)

    override suspend fun completeTaskInEvent(
        task: CalendarEntry,
        event: CalendarEntry,
        over: String?,
    ): RepositoryResult<Unit> = writer(task).completeTaskInEvent(task, event, over)

    override suspend fun skipTaskInEvent(
        task: CalendarEntry,
        event: CalendarEntry,
        over: String?,
    ): RepositoryResult<Unit> = writer(task).skipTaskInEvent(task, event, over)

    override suspend fun pullTaskOutOfEvents(task: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> =
        scheduling(task.tenant) { clock -> pullTaskOutOfEvents(clock.stored(task), clock.stored(schedule, task)) }

    /** A draft whose repetition the space has no rule for on its own days is refused. */
    override suspend fun create(draft: NewCalendarItem): RepositoryResult<String> {
        val asked = tenants.asking()
        return scheduling(draft.tenant) { clock ->
            clock.stored(draft)?.let { create(it) } ?: RepositoryResult.Failure(FailureKind.REJECTED)
        }.learnedIn(draft.tenant, asked)
    }

    /** A new item is one no read has told of yet, so its tenant is learned before the undo of it asks. */
    private fun RepositoryResult<String>.learnedIn(
        tenant: Tenant,
        asked: StoredSession?,
    ): RepositoryResult<String> {
        if (this is RepositoryResult.Content) tenants.learn(listOf(value), tenant, asked)
        return this
    }

    override suspend fun firstOccurrenceOf(draft: NewCalendarItem): CalendarDay {
        val day = scheduling(draft.tenant) { RepositoryResult.Content(it.stored(draft.schedule, draft.kind).date) }
        return (day as? RepositoryResult.Content)?.value ?: draft.schedule.date
    }
}

/**
 * The agenda of the personal tenant and of every active space, a page from each tenant that has one, merged by day and
 * time; with spaces the reads of one page go out many in one request. An item of a space is told, coloured and shown
 * once as in [MergedCalendarRepository]. Each tenant pages with its own cursor: [CalendarAgendaPage.nextCursor] holds the cursors of the tenants that
 * have a further page, and the next call reads those tenants only. A space whose page fails is left out of that page
 * and named in [CalendarAgendaPage.unavailableSpaces], and is not read again; a failed personal page fails the page,
 * and so does a spaces list that cannot be read when the page continues cursors, because the spaces they name cannot
 * be told from the ones that were lost.
 *
 * A page lists nothing that comes after the last entry read of a tenant that has a further page, so that the pages
 * follow the order of time. What it holds back comes later: the cursor keeps the page it was read on, which is read
 * again, and the place up to which it has been listed. Beside another tenant, a page without an entry is read over to
 * the next one.
 *
 * The days and times are on the person's clock, by which the pages are merged. An agenda names no zone, so they are
 * converted with those of [zones]; a space whose clock is not known counts as one whose page failed. A space in another
 * zone is asked from the day before on, and what ended before the asked day is left out.
 */
@Suppress("LongParameterList") // What both tenants' reads and their colors need.
class MergedCalendarAgendaRepository(
    private val personal: CalendarAgendaRepository,
    private val spaces: SpacesRepository,
    private val zones: SpaceZones,
    private val spaceOf: (String) -> SpaceCalendars,
    private val projects: suspend () -> RepositoryResult<ProjectTree>,
    private val api: AuthenticatedApi,
    private val tenants: ItemTenants,
    private val copies: suspend () -> Set<String> = { emptySet() },
) : CalendarAgendaRepository {

    override suspend fun page(from: CalendarDay, cursor: String?): RepositoryResult<CalendarAgendaPage> {
        val cursors = cursor?.let { decodeCursors(it) ?: return invalid() }
        val asking = tenants.asking()
        val listed = spaces.spaces()
        val unlisted = listed.takeIf { cursors != null && it is RepositoryResult.Failure }
        return (unlisted as? RepositoryResult.Failure) ?: read(from, cursors, listed, asking)
    }

    private suspend fun read(
        from: CalendarDay,
        cursors: Map<String, AgendaPlace>?,
        listed: RepositoryResult<List<Space>>,
        asking: StoredSession?,
    ): RepositoryResult<CalendarAgendaPage> {
        val active = (listed as? RepositoryResult.Content)?.value.orEmpty()
        val asked = active.filter { cursors == null || it.id in cursors }
        val clocks = zones.clocksOf(asked)
        val beside = asked.isNotEmpty()
        val (own, reads, tree) = api.together(asked) {
            val personalRead = if (cursors == null || PERSONAL in cursors) {
                async { pageAt(cursors?.get(PERSONAL), beside) { personal.page(from, it) } }
            } else {
                null
            }
            val theirs = asked.map { space ->
                async {
                    space to clocks.getValue(space.id).then { clock ->
                        pageAt(cursors?.get(space.id), beside) { read(space, clock, from, it) }
                    }
                }
            }
            val projectTree = treeFor(asked, projects)
            Triple(personalRead?.await(), theirs.awaitAll(), projectTree.treeOrNull())
        }
        val theirs = reads.flatMap { (_, read) ->
            (read as? RepositoryResult.Content)?.value?.page?.entries.orEmpty()
        }
        val copied = copiedAmong(theirs, copies)
        return when (own) {
            is RepositoryResult.Failure -> own
            is RepositoryResult.Content -> RepositoryResult.Content(merged(own.value, reads, tree, asking, copied))
            null -> RepositoryResult.Content(merged(null, reads, tree, asking, copied))
        }
    }

    /**
     * The page of one tenant at [place] as [read] answers it. With [beside] other tenants, one without an entry says
     * nothing of how far the tenant was read, so the pages after it are read until one has an entry.
     */
    private suspend fun pageAt(
        place: AgendaPlace?,
        beside: Boolean,
        read: suspend (String?) -> RepositoryResult<CalendarAgendaPage>,
    ): RepositoryResult<TenantPage> {
        var at = place?.at
        var page = read(at)
        var skipped = 0
        while (beside && skipped < MAX_EMPTY_PAGES) {
            val next = (page as? RepositoryResult.Content)?.value?.takeIf { it.entries.isEmpty() }?.nextCursor ?: break
            at = next
            page = read(at)
            skipped += 1
        }
        // A place listed up to is one of the page it was read on alone.
        return page.map { TenantPage(it, at, place?.after?.takeIf { at == place.at }) }
    }

    private suspend fun read(
        space: Space,
        clock: SpaceClock,
        from: CalendarDay,
        cursor: String?,
    ): RepositoryResult<CalendarAgendaPage> {
        val agenda = spaceOf(space.id).agenda
        return agenda.page(if (clock.differs) from.plusDays(-1) else from, cursor).map { page ->
            val entries = page.entries.of(space, clock)
            page.copy(entries = if (clock.differs) entries.filter { it.lastDay >= from } else entries)
        }
    }

    private fun merged(
        own: TenantPage?,
        reads: List<Pair<Space, RepositoryResult<TenantPage>>>,
        tree: ProjectTree?,
        asking: StoredSession?,
        copied: Set<String>,
    ): CalendarAgendaPage {
        val pages = reads.mapNotNull { (space, read) -> (read as? RepositoryResult.Content)?.let { space to it.value } }
        val unavailable = reads.filter { it.second is RepositoryResult.Failure }.map { it.first.project.name }
        tenants.learnOf(own?.page?.entries.orEmpty(), Tenant.Personal, asking)
        pages.forEach { (space, read) -> tenants.learnOf(read.page.entries, Tenant.Space(space.id), asking) }
        val theirs = pages.associate { (space, read) ->
            space.id to read.page.entries.filterNot { it.birthdayOf in copied }.map { it.coloredBy(tree) }
        }
        val shared = theirs.values.flatten().sharedIds()
        val byTenant = buildMap {
            own?.let { put(PERSONAL, it) }
            pages.forEach { (space, read) -> put(space.id, read) }
        }
        val unlisted = byTenant.mapValues { (tenant, read) ->
            val entries = theirs[tenant] ?: read.page.entries.withoutShadowedBy(shared)
            entries.filter { entry -> read.after?.let { entry.mark() > it } ?: true }
        }
        // As far as every tenant with a further page has been read; `null` when none has one.
        val end = byTenant.values.filter { it.page.nextCursor != null }
            .mapNotNull { read -> read.page.entries.maxOfOrNull { it.mark() } }
            .minOrNull()
        val (entries, held) = unlisted.values.flatten().partition { end == null || it.mark() <= end }
        val heldBack = held.toSet()
        val next = byTenant.mapNotNull { (tenant, read) ->
            val place = if (unlisted.getValue(tenant).any { it in heldBack }) {
                AgendaPlace(read.at, listOfNotNull(read.after, end).maxOrNull())
            } else {
                read.page.nextCursor?.let { AgendaPlace(it) }
            }
            place?.let { tenant to it }
        }.toMap()
        val cursor = next.takeIf { it.isNotEmpty() }?.let(::encodeCursors)
        return CalendarAgendaPage(entries.sortedWith(byTime), cursor, unavailable)
    }

    private fun invalid() = RepositoryResult.Failure(FailureKind.INVALID_DATA)

    private companion object {
        /** The key of the personal tenant in a cursor; a space is named by its id. */
        const val PERSONAL = ""

        /** More pages without an entry than a server's agenda of five years has, scanned a year at a time. */
        const val MAX_EMPTY_PAGES = 6
        val cursorSerializer = MapSerializer(String.serializer(), AgendaPlace.serializer())

        fun encodeCursors(cursors: Map<String, AgendaPlace>): String =
            ApiJson.encodeToString(cursorSerializer, cursors)

        fun decodeCursors(text: String): Map<String, AgendaPlace>? = try {
            ApiJson.decodeFromString(cursorSerializer, text)
        } catch (_: SerializationException) {
            null
        }
    }
}

/** A page of one tenant, the cursor it was read with and the place of it listed before. */
private class TenantPage(val page: CalendarAgendaPage, val at: String?, val after: AgendaMark?)

/** Where a tenant of the agenda goes on: the page at the cursor [at], past [after] when a part of it was listed. */
@Serializable
private data class AgendaPlace(val at: String? = null, val after: AgendaMark? = null)

/** Where an entry stands in the order of time: its day, then without a time before with one ([byTime]). */
@Serializable
private data class AgendaMark(val day: Long, val minutes: Int? = null) : Comparable<AgendaMark> {
    override fun compareTo(other: AgendaMark): Int = compareValuesBy(this, other, { it.day }, { it.minutes ?: -1 })
}

private fun CalendarEntry.mark() = AgendaMark(date.epochDay, timeFrom?.minutes)

/**
 * The calendars of the personal tenant followed by those of every active space, each of a space marked read-only for a
 * member who is a viewer there. A calendar is changed in its own tenant; adding and deleting are the personal tenant's.
 * A space whose calendars cannot be read is left out of the list. A calendar of a shared project is named by the project
 * and shown in the colour of the person's area of it, else the project's in [projects], else [SHARED_EVENT_COLOR].
 */
class MergedCalendarCatalogRepository(
    private val personal: CalendarCatalogRepository,
    private val spaces: SpacesRepository,
    private val spaceOf: (String) -> SpaceCalendars,
    private val projects: suspend () -> RepositoryResult<ProjectTree>,
    private val api: AuthenticatedApi,
) : CalendarCatalogRepository {

    override suspend fun calendars(): RepositoryResult<List<CalendarInfo>> {
        val active = spaces.activeSpaces()
        val (personalRead, reads, tree) = api.together(active) {
            val own = async { personal.calendars() }
            val theirs = active.map { space -> async { space to spaceOf(space.id).catalog.calendars() } }
            val projectTree = treeFor(active, projects)
            Triple(own.await(), theirs.awaitAll(), projectTree.treeOrNull())
        }
        return when (personalRead) {
            is RepositoryResult.Failure -> personalRead
            is RepositoryResult.Content -> RepositoryResult.Content(
                personalRead.value + reads.flatMap { (space, read) ->
                    (read as? RepositoryResult.Content)?.value.orEmpty().map { it.of(space, tree) }
                },
            )
        }
    }

    private fun CalendarInfo.of(space: Space, tree: ProjectTree?): CalendarInfo {
        val theirs = copy(
            tenant = Tenant.Space(space.id),
            spaceName = space.project.name,
            memberReadOnly = space.role == SpaceRole.VIEWER,
        )
        val projectId = space.project.id
        val project = tree?.node(projectId)
        return theirs.copy(color = project?.eventColor ?: SHARED_EVENT_COLOR)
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

    /** Only a calendar of the personal tenant is added, so only one has an id of this device for a while. */
    override suspend fun lastingId(id: String): String = personal.lastingId(id)
}
