package cz.alldots.app.data

import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.JournalEvent
import cz.alldots.app.domain.JournalInboxEntry
import cz.alldots.app.domain.JournalPeriod
import cz.alldots.app.domain.JournalPeriodPage
import cz.alldots.app.domain.JournalPeriodType
import cz.alldots.app.domain.JournalRepository
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.SpaceClock
import cz.alldots.app.domain.SpaceZones
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

private const val EVENT_KIND = "event"

/** All-day events first, then by their start, then by their title, as the diary lists a day. */
private val asListed = compareBy<JournalEvent>({ !it.allDay }, { it.timeFrom?.minutes }, { it.title })

/**
 * The diary of the person, whose day also holds the events of the shared projects, on the person's clock. A shared
 * project that cannot be read is left out and named, one without a calendar is left out unnamed, and a failed personal
 * read fails the day. Every other period, the pages, the birthdays and the Inbox are the personal ones.
 */
class MergedJournalRepository(
    private val personal: JournalRepository,
    private val shared: SharedContent,
    private val zones: SpaceZones,
) : JournalRepository by personal {

    override suspend fun period(period: JournalPeriod): RepositoryResult<JournalPeriodPage> = coroutineScope {
        val asked = shared.tenants.asking()
        val own = async { personal.period(period) }
        val day = CalendarDay.parse(period.key).takeIf { period.type == JournalPeriodType.DAY }
        val projects = day?.let {
            (shared.sharedProjects.sharedProjects() as? RepositoryResult.Content)?.value
        }.orEmpty()
        val others = if (day != null && projects.isNotEmpty()) eventsOf(day, projects) else SharedEvents()
        own.await().map { it.with(others, asked) }
    }

    private class SharedEvents(
        val events: List<JournalEvent> = emptyList(),
        val unavailable: List<String> = emptyList(),
    )

    /** [others] joined into this page, and the Inbox targets given the tenant their item is in. */
    private fun JournalPeriodPage.with(others: SharedEvents, asked: StoredSession?): JournalPeriodPage {
        val joined = if (others.events.isEmpty()) {
            events
        } else {
            (others.events + events).distinctBy { it.id }.sortedWith(asListed)
        }
        joined.groupBy { it.tenant }.forEach { (tenant, group) ->
            shared.tenants.learn(group.map { it.id }, tenant, asked)
        }
        return copy(
            events = joined,
            unavailableProjects = others.unavailable,
            inbox = inbox.map { it.withTenant(asked) },
        )
    }

    private fun JournalInboxEntry.withTenant(asked: StoredSession?): JournalInboxEntry {
        val found = target ?: return this
        return if (found.tenant != Tenant.Personal) {
            shared.tenants.learn(listOf(found.itemId), found.tenant, asked)
            this
        } else {
            copy(target = found.copy(tenant = shared.tenants.of(found.itemId)))
        }
    }

    private suspend fun eventsOf(day: CalendarDay, projects: List<SharedProject>): SharedEvents {
        val clocks = zones.clocksOf(projects.map { it.space })
        val requests = projects.map { project ->
            val margin = if ((clocks[project.space.id] as? RepositoryResult.Content)?.value?.differs == true) 1 else 0
            TenantRequest(
                Tenant.Space(project.space.id),
                HttpMethod.Get,
                "/api/calendar/timeline",
                listOf("from" to day.plusDays(-margin).toString(), "to" to day.plusDays(margin).toString()),
            )
        }
        val read = mutableListOf<Pair<JournalEvent, String?>>()
        val unavailable = mutableListOf<String>()
        projects.zip(shared.reads.send(requests))
            .filterNot { (_, answer) -> answer.isMissing() }
            .forEach { (project, answer) ->
                val clock = (clocks[project.space.id] as? RepositoryResult.Content)?.value
                val found = clock?.let { eventsIn(answer, Tenant.Space(project.space.id), day, it) }
                if (found == null) unavailable += project.name else read += found
            }
        val projectIds = read.mapNotNull { (event, projectId) -> projectId?.let { event.id to it } }.toMap()
        return SharedEvents(read.map { it.first }.withAreaColors(projectIds), unavailable)
    }

    private fun ApiResponse.isMissing(): Boolean =
        (this as? ApiResponse.Failure)?.status == AuthenticatedApi.NOT_FOUND_STATUS

    /** The events of one tenant that touch [day] on the person's clock, each with its project; `null` if unreadable. */
    private fun eventsIn(
        answer: ApiResponse,
        tenant: Tenant,
        day: CalendarDay,
        clock: SpaceClock,
    ): List<Pair<JournalEvent, String?>>? {
        val timeline = (answer.decode<TimelineResponse>() as? RepositoryResult.Content)?.value ?: return null
        val entries = timeline.items.filter { (it["kind"] as? JsonPrimitive)?.contentOrNull == EVENT_KIND }
        val events = entries.map { it.toEvent(tenant, day, clock) }
        return if (null in events) null else events.mapNotNull { it?.value }
    }

    /** An event of the timeline, `value` `null` when it does not touch [day]. */
    private class Read(val value: Pair<JournalEvent, String?>?)

    private fun JsonObject.toEvent(tenant: Tenant, day: CalendarDay, clock: SpaceClock): Read? {
        val dto = try {
            ApiJson.decodeFromJsonElement(JournalEventDto.serializer(), this)
        } catch (_: SerializationException) {
            null
        }
        val date = dto?.date?.let(CalendarDay::parse)
        if (dto == null || date == null) return null
        val shown = clock.shown(
            CalendarEntry(
                id = dto.id,
                kind = CalendarEntryKind.EVENT,
                title = dto.title,
                calendarId = null,
                date = date,
                endDate = dto.endDate?.let(CalendarDay::parse),
                timeFrom = dto.timeFrom?.let(ClockTime::parse),
                timeTo = dto.timeTo?.let(ClockTime::parse),
                effectiveTo = null,
                allDay = dto.allDay,
                status = null,
                place = null,
                readOnly = true,
                version = null,
            ),
        )
        val touches = shown.date <= day && (shown.endDate ?: shown.date) >= day
        val event = dto.toDomain().copy(timeFrom = shown.timeFrom, timeTo = shown.timeTo, tenant = tenant)
        return Read((event to dto.project?.id).takeIf { touches })
    }

    /** Each event in the colour of the area of its project, where the person filed it under one. */
    private suspend fun List<JournalEvent>.withAreaColors(projectIds: Map<String, String>): List<JournalEvent> {
        val tree: ProjectTree? = if (projectIds.isEmpty()) {
            null
        } else {
            (shared.catalog.projectTree() as? RepositoryResult.Content)?.value
        }
        return map { event ->
            val color = projectIds[event.id]?.let { tree?.node(it) }?.areaColor
            color?.let { event.copy(projectColor = it) } ?: event
        }
    }
}
