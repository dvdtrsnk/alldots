package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.inZone
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import kotlinx.datetime.IllegalTimeZoneException
import kotlinx.datetime.TimeZone
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

/**
 * The clock of the tenant that [items] reads. The server stores the days and times of an event with a zone of its own
 * as the wall clock of that zone, and reads those of a person's edit as the tenant's, as the calendar shows them.
 */
internal class EventClock(private val items: ItemsApi) {
    /**
     * [stored], the schedule of an event of the zone [timeZone] (`null` for the tenant's), on the tenant's clock. An
     * event without a zone or a start time is answered without a request. The tenant's zone is asked for each time,
     * since the owner of a space can change it. A read of it that fails, or an answer without one, is the failure.
     */
    suspend fun shown(stored: Schedule, timeZone: String?): RepositoryResult<Schedule> =
        zones(stored, timeZone).then { stored.shownIn(it) }

    /**
     * What [shown] converts [stored] between, `null` when it is shown as it is stored. Content tells that [stored] can be
     * converted, so that a write of several steps can ask before the first one.
     */
    suspend fun zones(stored: Schedule, timeZone: String?): RepositoryResult<EventZones?> =
        if (timeZone == null || stored.timeFrom == null) {
            RepositoryResult.Content(null)
        } else {
            tenantZone().map { EventZones(event = timeZone, tenant = it) }
                .then { zones -> stored.shownIn(zones).map { zones } }
        }

    private suspend fun tenantZone(): RepositoryResult<String> =
        items.send(HttpMethod.Get, "/api/schema").decode<TenantZoneDto>().then { schema ->
            schema.tenant.timezone.ifBlank { null }?.let { RepositoryResult.Content(it) }
                ?: RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }
}

/** The names of the zone an event stores its times in and of its tenant's. */
internal class EventZones(val event: String, val tenant: String)

/** [this] schedule, stored in the event's zone, on the tenant's clock; as it is without [zones]. */
internal fun Schedule.shownIn(zones: EventZones?): RepositoryResult<Schedule> =
    if (zones == null) RepositoryResult.Content(this) else inZone(from = zones.event, to = zones.tenant)

private val SCHEDULE_KEYS = setOf(WorkKeys.DATE, WorkKeys.END_DATE, WorkKeys.TIME_FROM, WorkKeys.TIME_TO)

/**
 * [this] change of the item that stores [before], as the server stores it. A change of days or times is on the clock of
 * the tenant, whose zone is [tenant], and an event of another zone keeps its own: the change is laid over the stored
 * schedule on the tenant's clock, and the result is taken back to the event's zone. Any other change, one that leaves
 * the event all-day, and one whose zones are not known are stored as they are.
 */
internal fun JsonObject.storedOver(before: JsonObject, tenant: String?): JsonObject {
    val zone = before.text(WorkKeys.TIME_ZONE)
    val zoned = zone != null && tenant != null && zone != tenant && keys.any { it in SCHEDULE_KEYS }
    if (!zoned) return this
    val stored = before.schedule().inZone(from = zone, to = tenant)
        .map { shown -> JsonObject(shown.properties(ItemKind.EVENT) + this).schedule() }
        .then { edited -> edited.inZone(from = tenant, to = zone) }
    val timed = (stored as? RepositoryResult.Content)?.value?.takeIf { it.timeFrom != null }
    return if (timed == null) this else JsonObject(this + timed.properties(ItemKind.EVENT))
}

/**
 * What [this], the properties a person saw of a series, holds for [keys] once the series starts where [split] does, the
 * properties of the series a split answered: its first day is that one's, and its last day keeps its distance.
 */
internal fun JsonObject.movedTo(split: JsonObject, keys: Set<String>): JsonObject {
    val length = daysBetween(text(WorkKeys.DATE), text(WorkKeys.END_DATE))
    val first = split.text(WorkKeys.DATE)?.let(CalendarDay::parse)
    val last = first?.takeIf { length > 0 }?.plusDays(length)?.toString()
    val moved = this + mapOf(WorkKeys.DATE to (split[WorkKeys.DATE] ?: JsonNull), WorkKeys.END_DATE to last.toJson())
    return JsonObject(keys.associateWith { moved[it] ?: JsonNull })
}

/** The schedule as an item stores it. */
internal fun JsonObject.schedule(): Schedule = Schedule(
    date = text(WorkKeys.DATE),
    timeFrom = text(WorkKeys.TIME_FROM),
    timeTo = text(WorkKeys.TIME_TO),
    endDate = text(WorkKeys.END_DATE),
)

/** `GET /api/schema`, reduced to the tenant. */
@Serializable
private data class TenantZoneDto(val tenant: TenantDto)

/**
 * [this] schedule of an event, read as the wall clock of the zone named [from], as the wall clock of the one named [to].
 * A schedule without a start time names days and is not moved. A zone the device does not know, or a day or time it
 * cannot read, is [FailureKind.INVALID_DATA].
 */
internal fun Schedule.inZone(from: String, to: String): RepositoryResult<Schedule> {
    if (from == to || timeFrom == null) return RepositoryResult.Content(this)
    val moved = try {
        toCalendarSchedule()?.inZone(CalendarEntryKind.EVENT, TimeZone.of(from), TimeZone.of(to))
    } catch (_: IllegalTimeZoneException) {
        null
    }
    return moved?.let { RepositoryResult.Content(it.toSchedule()) }
        ?: RepositoryResult.Failure(FailureKind.INVALID_DATA)
}

/** [this] with its days and times read, or `null` when one of them cannot be read. */
private fun Schedule.toCalendarSchedule(): CalendarSchedule? {
    val first = parseDay(date) ?: return null
    val read = CalendarSchedule(
        date = first,
        endDate = parseDay(endDate),
        timeFrom = parseTime(timeFrom),
        timeTo = parseTime(timeTo),
    )
    val unread = (endDate != null && read.endDate == null) || (timeFrom != null && read.timeFrom == null) ||
        (timeTo != null && read.timeTo == null)
    return read.takeUnless { unread }
}

private fun CalendarSchedule.toSchedule(): Schedule =
    Schedule(date.toString(), timeFrom?.toString(), timeTo?.toString(), endDate?.toString())
