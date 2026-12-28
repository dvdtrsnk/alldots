package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarRepeat
import cz.alldots.app.domain.CalendarRepository
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.CalendarTimeline
import cz.alldots.app.domain.CalendarWindow
import cz.alldots.app.domain.NewCalendarItem
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext

/**
 * The calendar over the backend: the timeline (`GET /api/calendar/timeline`), the calendars and the count of new
 * invitations beside it, and the writes of an event or a task through the item routes. A series occurrence that is
 * not stored yet is stored first (`POST /api/events|tasks/series/:id/occurrences/:date`), and every write is made
 * against the version the timeline carried. A new event is created together with its calendar, and every create
 * sends its submission key as `Idempotency-Key`. Each successful write raises [changes]. On the api of a space the
 * window holds the space's own timeline and calendars, with no count of invitations (a space has none), and its entries
 * and calendars are that space's. In a space a new item is created without the member's personal values, which are
 * written to the member's own values of the item right after.
 * A timeline is decoded in [decoding]: months of a full calendar take longer than a frame of a scroll lasts.
 */
class HttpCalendarRepository(
    private val api: AuthenticatedApi,
    private val changes: CalendarChanges,
    private val decoding: CoroutineContext = EmptyCoroutineContext,
) : CalendarRepository {
    private val databases = CalendarDatabases(api)
    private val personal = PersonalProperties(api)
    private val writes = ItemWrites(api)

    /**
     * The timeline, the calendars and the badge are read together; the first that fails, in this order, is the
     * answer. A space has no badge to read.
     */
    override suspend fun window(from: CalendarDay, to: CalendarDay): RepositoryResult<CalendarWindow> = coroutineScope {
        val tenant = api.tenant
        val query = listOf("from" to from.toString(), "to" to to.toString())
        val timelineRead = async {
            val answer = api.send(HttpMethod.Get, "/api/calendar/timeline", query = query)
            // A request that failed has nothing to decode, so its caller does not wait for the other thread.
            withContext(if (answer is ApiResponse.Success) decoding else EmptyCoroutineContext) {
                answer.decode<TimelineResponse>().toTimeline(tenant)
            }
        }
        val calendarsRead = async { databases.items(CalendarDatabaseKeys.CALENDARS) }
        val badgeRead = async {
            if (tenant == Tenant.Personal) {
                api.send(HttpMethod.Get, "/api/badge-counts").decode<BadgeCountsResponse>()
            } else {
                RepositoryResult.Content(BadgeCountsResponse())
            }
        }
        val timeline = timelineRead.await()
        val calendars = calendarsRead.await()
        val badge = badgeRead.await()
        when {
            timeline is RepositoryResult.Failure -> timeline
            calendars is RepositoryResult.Failure -> calendars
            badge is RepositoryResult.Failure -> badge
            timeline is RepositoryResult.Content && calendars is RepositoryResult.Content &&
                badge is RepositoryResult.Content -> RepositoryResult.Content(
                CalendarWindow(
                    timeline.value,
                    calendars.value.mapNotNull { it.toCalendar()?.copy(tenant = tenant) },
                    badge.value.pendingInvites,
                ),
            )
            else -> RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }
    }

    override suspend fun reschedule(
        entry: CalendarEntry,
        schedule: CalendarSchedule,
        over: CalendarSchedule?,
    ): RepositoryResult<Unit> = patch(entry, schedule.toProperties(entry.kind), over?.toProperties(entry.kind))

    override suspend fun setTaskDone(entry: CalendarEntry, done: Boolean, over: String?): RepositoryResult<Unit> {
        val status = if (done) CalendarEntry.STATUS_DONE else CalendarEntry.STATUS_OPEN
        return patch(entry, statusProperties(status), over?.let(::statusProperties))
    }

    override suspend fun skipTask(entry: CalendarEntry, over: String?): RepositoryResult<Unit> =
        patch(entry, statusProperties(CalendarEntry.STATUS_WONT_DO), over?.let(::statusProperties))

    override suspend fun skipTaskInEvent(
        task: CalendarEntry,
        event: CalendarEntry,
        over: String?,
    ): RepositoryResult<Unit> {
        val storedTask = stored(task)
        val storedEvent = stored(event)
        return when {
            storedTask is RepositoryResult.Failure -> storedTask
            storedEvent is RepositoryResult.Failure -> storedEvent
            storedTask is RepositoryResult.Content && storedEvent is RepositoryResult.Content ->
                api.send(
                    HttpMethod.Put,
                    "/api/tasks/${storedTask.value.id}/completed-in-event/${storedEvent.value.id}",
                    body = """{"status":"wontDo"}""",
                    shown = over?.let { ShownValues(over = statusProperties(it)) },
                ).ignoreBody().alsoChanged()
            else -> RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }
    }

    override suspend fun pullTaskOutOfEvents(task: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> =
        when (val item = stored(task)) {
            is RepositoryResult.Failure -> item
            is RepositoryResult.Content -> {
                val body = buildJsonObject {
                    put("date", JsonPrimitive(schedule.date.toString()))
                    put("timeFrom", schedule.timeFrom?.let { JsonPrimitive(it.toString()) } ?: JsonNull)
                    put("timeTo", schedule.timeTo?.let { JsonPrimitive(it.toString()) } ?: JsonNull)
                }
                api.send(HttpMethod.Delete, "/api/tasks/${item.value.id}/host-events", body = body.toString())
                    .ignoreBody().alsoChanged()
            }
        }

    override suspend fun setTraceDayTime(trace: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> {
        val taskId = trace.sourceTaskId ?: return RepositoryResult.Failure(FailureKind.INVALID_DATA)
        val body = buildJsonObject {
            put("timeFrom", schedule.timeFrom?.let { JsonPrimitive(it.toString()) } ?: JsonNull)
            put("timeTo", schedule.timeTo?.let { JsonPrimitive(it.toString()) } ?: JsonNull)
        }
        return api.send(HttpMethod.Put, "/api/tasks/$taskId/day-time/${trace.date}", body = body.toString())
            .ignoreBody().alsoChanged()
    }

    override suspend fun putTaskInEvent(task: CalendarEntry, event: CalendarEntry): RepositoryResult<Unit> {
        val storedTask = stored(task)
        val storedEvent = stored(event)
        return when {
            storedTask is RepositoryResult.Failure -> storedTask
            storedEvent is RepositoryResult.Failure -> storedEvent
            storedTask is RepositoryResult.Content && storedEvent is RepositoryResult.Content ->
                api.send(HttpMethod.Put, "/api/tasks/${storedTask.value.id}/host-events/${storedEvent.value.id}")
                    .ignoreBody().alsoChanged()
            else -> RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }
    }

    override suspend fun completeTaskInEvent(
        task: CalendarEntry,
        event: CalendarEntry,
        over: String?,
    ): RepositoryResult<Unit> {
        val storedTask = stored(task)
        val storedEvent = stored(event)
        return when {
            storedTask is RepositoryResult.Failure -> storedTask
            storedEvent is RepositoryResult.Failure -> storedEvent
            storedTask is RepositoryResult.Content && storedEvent is RepositoryResult.Content ->
                api.send(
                    HttpMethod.Put,
                    "/api/tasks/${storedTask.value.id}/completed-in-event/${storedEvent.value.id}",
                    shown = over?.let { ShownValues(over = statusProperties(it)) },
                ).ignoreBody().alsoChanged()
            else -> RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }
    }

    override suspend fun duplicate(entry: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<String> =
        when (val item = stored(entry)) {
            is RepositoryResult.Failure -> item
            is RepositoryResult.Content -> {
                val body = DuplicateRequest(
                    date = schedule.date.toString(),
                    timeFrom = schedule.timeFrom?.toString(),
                    timeTo = schedule.timeTo?.toString(),
                    endDate = schedule.endDate?.toString().takeIf { entry.kind == CalendarEntryKind.EVENT },
                )
                val path = "/api/calendar/items/${item.value.id}/duplicate"
                when (
                    val copy = api.send(HttpMethod.Post, path, body = ApiJson.encodeToString(body))
                        .decode<CalendarStoredItem>()
                ) {
                    is RepositoryResult.Failure -> copy
                    is RepositoryResult.Content -> RepositoryResult.Content(copy.value.id).alsoChanged()
                }
            }
        }

    override suspend fun delete(entry: CalendarEntry): RepositoryResult<Unit> =
        when (val item = stored(entry)) {
            is RepositoryResult.Failure -> item
            is RepositoryResult.Content ->
                api.send(HttpMethod.Delete, "/api/items/${item.value.id}").ignoreBody().alsoChanged()
        }

    /** `POST /api/events/series/:seriesId/end` from the occurrence's rule day on. */
    override suspend fun deleteFollowing(entry: CalendarEntry): RepositoryResult<Unit> {
        val series = entry.seriesId
        val occurrence = entry.occurrenceDate
        if (!entry.isRepeatingEvent || series == null || occurrence == null) {
            return RepositoryResult.Failure(FailureKind.REJECTED)
        }
        val body = buildJsonObject { put("from", JsonPrimitive(occurrence.toString())) }
        return api.send(HttpMethod.Post, "/api/events/series/$series/end", body = body.toString())
            .ignoreBody().alsoChanged()
    }

    /**
     * Splits the series at the occurrence's rule day (`POST /api/events/series/:seriesId/split`), the part from it on
     * starting on [schedule]'s day, and then gives that series [schedule]'s times, against the version the split
     * answered. A split of the first occurrence answers the series itself, which then moves as a whole. Answers the
     * series the split answered.
     *
     * In a space the person saw the schedule of the entry, or [over], which they moved it from. An occurrence stored on
     * its own may have a schedule of its own, so what the device last knew of the series stands in its place, taken
     * before the split; only with nothing kept of the series it is the entry's.
     */
    override suspend fun rescheduleFollowing(
        entry: CalendarEntry,
        schedule: CalendarSchedule,
        over: CalendarSchedule?,
    ): RepositoryResult<String> {
        val series = entry.seriesId
        val occurrence = entry.occurrenceDate
        if (!entry.isRepeatingEvent || series == null || occurrence == null) {
            return RepositoryResult.Failure(FailureKind.REJECTED)
        }
        val body = buildJsonObject {
            put("from", JsonPrimitive(occurrence.toString()))
            put("to", JsonPrimitive(schedule.date.toString()))
        }
        val known = if (entry.isVirtualOccurrence) null else api.lastKnown(series)
        val shown = known ?: (over ?: entry.schedule).toProperties(CalendarEntryKind.EVENT)
        val split = api.send(HttpMethod.Post, "/api/events/series/$series/split", body = body.toString())
            .decode<CalendarStoredItem>()
        return when (split) {
            is RepositoryResult.Failure -> split
            is RepositoryResult.Content -> {
                val properties = schedule.toProperties(CalendarEntryKind.EVENT)
                val patch = ApiJson.encodeToString(CalendarPatchRequest(properties, split.value.version))
                val first = if (known != null) split.value.properties else properties
                val seen = ShownValues(over = shown.movedTo(first, properties.keys))
                api.send(HttpMethod.Patch, "/api/items/${split.value.id}", body = patch, shown = seen)
                    .ignoreBody().alsoChanged().map { split.value.id }
            }
        }
    }

    override suspend fun create(draft: NewCalendarItem): RepositoryResult<String> {
        val key = if (draft.kind == CalendarEntryKind.EVENT) CalendarDatabaseKeys.EVENTS else CalendarDatabaseKeys.TASKS
        return when (val database = databases.id(key)) {
            is RepositoryResult.Failure -> database
            is RepositoryResult.Content -> createIn(database.value, key, draft)
        }
    }

    /**
     * Creates the item in one request. The chosen calendar of an event is an initial relation, because the server
     * links an event created without one to the default calendar, and an event has one calendar only. The project is
     * one too, so the item is never there without it.
     */
    private suspend fun createIn(
        databaseId: String,
        databaseKey: String,
        draft: NewCalendarItem,
    ): RepositoryResult<String> {
        val calendar = draft.calendarId.takeIf { draft.kind == CalendarEntryKind.EVENT }
        val relations = listOfNotNull(
            calendar?.let { CalendarCreateRelation(CALENDAR_RELATION, listOf(it)) },
            draft.projectId?.let { CalendarCreateRelation(WorkKeys.PROJECT, listOf(it)) },
        ).ifEmpty { null }

        val values = personal.split(databaseKey, draft.toProperties())
        val body = ApiJson.encodeToString(CalendarCreateRequest(values.shared, relations))
        val created = api.send(
            HttpMethod.Post,
            "/api/databases/$databaseId/items",
            body = body,
            extraHeaders = listOf(IDEMPOTENCY_KEY_HEADER to draft.submissionKey),
        ).decode<CalendarStoredItem>()
        return when (created) {
            is RepositoryResult.Failure -> created
            is RepositoryResult.Content -> when (val followed = followUp(created.value.id, values.personal, draft)) {
                is RepositoryResult.Failure -> followed
                is RepositoryResult.Content -> RepositoryResult.Content(created.value.id).alsoChanged()
            }
        }
    }

    /** What a new item needs beyond its creation: the member's own values in a space, then a task's repetition. */
    private suspend fun followUp(itemId: String, own: JsonObject, draft: NewCalendarItem): RepositoryResult<Unit> {
        if (own.isNotEmpty()) {
            val written = writes.setPersonal(itemId, own)
            if (written is RepositoryResult.Failure) return written
        }
        return repeatTask(itemId, draft)
    }

    /**
     * Sets the repetition of a new task (`PUT /api/tasks/:id/recurrence`), which lives beside the task rather than in
     * its properties; an event carries its rule in its properties instead.
     */
    private suspend fun repeatTask(taskId: String, draft: NewCalendarItem): RepositoryResult<Unit> {
        val preset = draft.repeat.taskPreset
        if (draft.kind != CalendarEntryKind.TASK || preset == null) return RepositoryResult.Content(Unit)
        val body = ApiJson.encodeToString(buildJsonObject { put("preset", JsonPrimitive(preset)) })
        return api.send(HttpMethod.Put, "/api/tasks/$taskId/recurrence", body = body).ignoreBody()
    }

    /**
     * Patches the stored item of [entry] with [properties], against the version the timeline gave; the server refuses
     * the change of an entry that came without a version (a task listed inside an event). [over] holds what the person
     * saw where the change writes, when the kept answers do not tell.
     */
    private suspend fun patch(
        entry: CalendarEntry,
        properties: JsonObject,
        over: JsonObject? = null,
    ): RepositoryResult<Unit> =
        when (val item = stored(entry)) {
            is RepositoryResult.Failure -> item
            is RepositoryResult.Content -> {
                val version = item.value.version.takeIf { it.isNotEmpty() }
                val body = ApiJson.encodeToString(CalendarPatchRequest(properties, version))
                val shown = over?.let { ShownValues(over = it) }
                api.send(HttpMethod.Patch, "/api/items/${item.value.id}", body = body, shown = shown)
                    .ignoreBody().alsoChanged()
            }
        }

    /** The stored item behind [entry]: itself, or the occurrence of a series stored just now. */
    private suspend fun stored(entry: CalendarEntry): RepositoryResult<StoredRef> {
        val series = entry.seriesId
        val occurrence = entry.occurrenceDate
        if (!entry.isVirtualOccurrence || series == null || occurrence == null) {
            return RepositoryResult.Content(StoredRef(entry.id, entry.version.orEmpty()))
        }
        val family = if (entry.kind == CalendarEntryKind.EVENT) "events" else "tasks"
        val response = api.send(HttpMethod.Post, "/api/$family/series/$series/occurrences/$occurrence")
        return when (val item = response.decode<CalendarStoredItem>()) {
            is RepositoryResult.Failure -> item
            is RepositoryResult.Content -> RepositoryResult.Content(StoredRef(item.value.id, item.value.version))
        }
    }

    private fun <T> RepositoryResult<T>.alsoChanged(): RepositoryResult<T> {
        if (this is RepositoryResult.Content) changes.changed()
        return this
    }

    private data class StoredRef(val id: String, val version: String)
}

private fun statusProperties(status: String) = buildJsonObject { put("status", JsonPrimitive(status)) }

private fun RepositoryResult<TimelineResponse>.toTimeline(tenant: Tenant): RepositoryResult<CalendarTimeline> =
    when (this) {
        is RepositoryResult.Failure -> this
        is RepositoryResult.Content -> value.toDomain(tenant)
    }

private fun NewCalendarItem.toProperties(): JsonObject = buildJsonObject {
    put("name", JsonPrimitive(title))
    put("date", JsonPrimitive(schedule.date.toString()))
    schedule.timeFrom?.let { put("timeFrom", JsonPrimitive(it.toString())) }
    schedule.timeTo?.let { put("timeTo", JsonPrimitive(it.toString())) }
    notes?.let { put("description", JsonPrimitive(it)) }
    assignees?.let { put(WorkKeys.ASSIGNEES, JsonArray(it.map(::JsonPrimitive))) }
    if (kind == CalendarEntryKind.EVENT) {
        schedule.endDate?.let { put("endDate", JsonPrimitive(it.toString())) }
        place?.let { put("place", JsonPrimitive(it)) }
        url?.let { put("url", JsonPrimitive(it)) }
        alertMinutes?.let { put("alertMinutes", JsonPrimitive(it)) }
        travelMinutes?.let { put("travelMinutes", JsonPrimitive(it)) }
        eventRecurrence(repeat, schedule.date)?.let { rule ->
            put("recurrence", rule)
            repeatEnd?.let { put("recurrenceEnd", JsonPrimitive(it.toString())) }
        }
    } else if (flagged) {
        put("flagged", JsonPrimitive(true))
    }
}

private val ISO_WEEKDAYS = listOf("mon", "tue", "wed", "thu", "fri", "sat", "sun")

/**
 * The fixed rule an event repeats by, from its first [day]: every weekday, Monday to Friday, its own weekday or its
 * day of the month. An event never repeats yearly; the rules leave that out.
 */
private fun eventRecurrence(repeat: CalendarRepeat, day: CalendarDay): JsonObject? {
    fun weekdays(days: List<String>) = buildJsonObject {
        put("kind", JsonPrimitive("weekdays"))
        put("days", JsonArray(days.map(::JsonPrimitive)))
    }
    return when (repeat) {
        CalendarRepeat.NEVER, CalendarRepeat.YEARLY -> null
        CalendarRepeat.DAILY -> weekdays(ISO_WEEKDAYS)
        CalendarRepeat.WEEKDAYS -> weekdays(ISO_WEEKDAYS.take(WORKING_DAYS))
        CalendarRepeat.WEEKLY -> weekdays(listOf(ISO_WEEKDAYS[day.isoDayOfWeek - 1]))
        CalendarRepeat.MONTHLY -> buildJsonObject {
            put("kind", JsonPrimitive("monthDates"))
            put("dates", JsonArray(listOf(JsonPrimitive(day.day))))
        }
    }
}

private const val WORKING_DAYS = 5

/** The relation of an event to its one calendar. */
private const val CALENDAR_RELATION = "calendar"

private const val IDEMPOTENCY_KEY_HEADER = "Idempotency-Key"

/** The server's preset for a repeating task, `null` for one that does not repeat. */
private val CalendarRepeat.taskPreset: String?
    get() = when (this) {
        CalendarRepeat.NEVER -> null
        CalendarRepeat.DAILY -> "daily"
        CalendarRepeat.WEEKDAYS -> "weekdays"
        CalendarRepeat.WEEKLY -> "weekly"
        CalendarRepeat.MONTHLY -> "monthly"
        CalendarRepeat.YEARLY -> "yearly"
    }
