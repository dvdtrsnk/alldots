package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.LinkedValue
import cz.alldots.app.core.TaskReminder
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.ShownTarget
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.inverse
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * One task or event of the generic item API, with the relations the Podrobnosti sheet shows. [onlyReads] tells whether
 * the person is a member of the item's space who can only read it, and write their own values.
 */
internal class HttpItemRepository(
    private val items: ItemsApi,
    private val writes: ItemWrites,
    private val onlyReads: suspend () -> Boolean = { false },
    private val today: () -> String = ::localToday,
) : ItemRepository {
    private val clock = EventClock(items)

    /**
     * An occurrence of a series not stored yet (`series@YYYY-MM-DD`, as the calendar names it) reads as its series
     * moved to the occurrence's day, under the occurrence's id: it has no row of its own until it is changed. An
     * event series is an item itself; a task series is not, so it reads as one of its stored occurrences, the open
     * one when there is one, open again on a day from today on and missed on an earlier one, as the calendar shows a
     * day the series passed over. A stored occurrence of an event series has no rule of its own and reads its
     * series' rule and end from the series. An event's schedule is on the tenant's clock ([EventClock]), an occurrence's
     * from its own day; the rule day, the id and the end of its series stay as they are stored.
     */
    override suspend fun load(kind: ItemKind, id: String): RepositoryResult<WorkItem> {
        val derived = kind == ItemKind.EVENT
        val occurrence = SeriesOccurrence.parse(id)
        return when {
            occurrence == null ->
                items.get(id, WorkKeys.detailRelations(kind), links = true, derived = derived)
                    .then { onTenantClock(it.toWorkItem(kind), it.properties) }
                    .then { item -> withSeriesRule(item) }
            kind == ItemKind.TASK ->
                taskSeriesRow(occurrence.seriesId)
                    .then { row -> items.get(row, WorkKeys.detailRelations(kind), links = true) }
                    .map { occurrence.of(it.toWorkItem(kind)).copy(status = occurrence.taskStatus(today())) }
            else ->
                items.get(occurrence.seriesId, WorkKeys.detailRelations(kind), links = true, derived = derived)
                    .then { onTenantClock(occurrence.of(it.toWorkItem(kind)), it.properties) }
        }
    }

    /** [item], whose event stores [properties], with its schedule on the tenant's clock; a task is not changed. */
    private suspend fun onTenantClock(item: WorkItem, properties: JsonObject): RepositoryResult<WorkItem> =
        if (item.kind == ItemKind.EVENT) {
            clock.shown(item.schedule, properties.text(WorkKeys.TIME_ZONE)).map { item.copy(schedule = it) }
        } else {
            RepositoryResult.Content(item)
        }

    /**
     * A stored occurrence of the task series [seriesId] to read its unstored ones from: one that carries the series'
     * rule before one that does not, then its earliest open one (the series' current occurrence comes before any later
     * one stored in the calendar), else its latest; not found without one. Read from its latest-dated rows, where a
     * long series keeps its open occurrences.
     */
    private suspend fun taskSeriesRow(seriesId: String): RepositoryResult<String> =
        items.databaseId(WorkKeys.TASKS).then { database ->
            val query = ItemQuery(
                filter = Filter.equals(WorkKeys.SERIES_ID, seriesId),
                sort = listOf(WorkKeys.DATE to "desc"),
                limit = SERIES_ROWS,
            )
            items.query(database, query)
        }.then { page ->
            val ruled = page.items.filter { it.properties[WorkKeys.RECURRENCE] is JsonObject }.ifEmpty { page.items }
            val open = ruled.filter { it.properties.text(WorkKeys.STATUS) == "notDone" }
                .minByOrNull { it.properties.text(WorkKeys.DATE).orEmpty() }
            val row = open ?: ruled.maxByOrNull { it.properties.text(WorkKeys.DATE).orEmpty() }
            row?.let { RepositoryResult.Content(it.id) } ?: RepositoryResult.Failure(FailureKind.NOT_FOUND)
        }

    /**
     * [item] with the rule and the end of the event series it is a stored occurrence of. A series that is gone leaves
     * the occurrence without them.
     */
    private suspend fun withSeriesRule(item: WorkItem): RepositoryResult<WorkItem> {
        val place = item.series
        if (item.kind != ItemKind.EVENT || place == null || item.repeatRule != null) {
            return RepositoryResult.Content(item)
        }
        return when (val series = items.get(place.seriesId).map { it.toWorkItem(ItemKind.EVENT) }) {
            is RepositoryResult.Content -> RepositoryResult.Content(
                item.copy(
                    repeat = series.value.repeat,
                    repeatRule = series.value.repeatRule,
                    seriesEnd = series.value.seriesEnd,
                ),
            )
            is RepositoryResult.Failure ->
                if (series.kind == FailureKind.NOT_FOUND) RepositoryResult.Content(item) else series
        }
    }

    /**
     * A change to an occurrence not stored yet stores it first, and is made to the stored row. The end of a series is
     * written to the series itself, against the version it has now, and stores no occurrence. Neither does a value of
     * their own that a member who can only read gives such an occurrence: storing it is a write of the space, so the
     * value goes to the item the occurrence reads its values from and covers every occurrence not stored on its own.
     */
    override suspend fun update(item: WorkItem, change: ItemChange, over: ItemChange?): RepositoryResult<WorkItem> {
        val occurrence = SeriesOccurrence.parse(item.id)
        val own = change.ownProperties(item.kind)
        return when {
            change is ItemChange.SeriesEnd ->
                endSeries(item, change.date, shown = if (over is ItemChange.SeriesEnd) over.date else item.seriesEnd)
            occurrence != null && own != null && onlyReads() ->
                valuesItem(item.kind, occurrence)
                    .then { writes.setPersonal(it, own) }
                    .then { load(item.kind, item.id) }
            else -> stored(item.kind, item.id, item.version).then { (id, version) ->
                val row = item.copy(id = id, version = version)
                // An occurrence of a task is stored without the relations it is shown with.
                val bare = occurrence != null && item.kind == ItemKind.TASK
                write(if (bare) row.copy(project = null, parent = null) else row, change, over)
                    .then { load(item.kind, id) }
            }
        }
    }

    /** The item that [occurrence], which is not stored, reads its values from: its event, or a row of its task series. */
    private suspend fun valuesItem(kind: ItemKind, occurrence: SeriesOccurrence): RepositoryResult<String> =
        when (kind) {
            ItemKind.EVENT -> RepositoryResult.Content(occurrence.seriesId)
            ItemKind.TASK -> taskSeriesRow(occurrence.seriesId)
        }

    /** Ends the series of [item] on [date]; the person saw it end on [shown]. */
    private suspend fun endSeries(item: WorkItem, date: String?, shown: String?): RepositoryResult<WorkItem> {
        val seriesId = item.seriesEventId ?: return RepositoryResult.Failure(FailureKind.REJECTED)
        fun end(day: String?) = JsonObject(mapOf(WorkKeys.RECURRENCE_END to day.toJson()))
        return items.get(seriesId)
            .then { series -> writes.patch(seriesId, end(date), series.version, over = end(shown)) }
            .then { load(item.kind, item.id) }
    }

    /**
     * Splits the series at the occurrence's rule day (`POST /api/events/series/:seriesId/split`), moving the part from
     * it on by as many days as [change] moves the occurrence, writes [change] to the series that answers (the series
     * itself for its first occurrence), and then to the occurrence too when it is stored, so that a value it had
     * changed on its own takes the change as well. Answers the occurrence, which a split may have put in a new series.
     * What the change needs to know of the zones is read before the split, which cannot be taken back.
     *
     * In a space both writes carry what the person saw: [over], or what [item] holds. An occurrence stored on its own
     * may have a value of its own, which is not the series': without [over] the series is then compared with what the
     * device last knew of it, taken before anything is read, and with the item only when nothing of it is kept.
     */
    override suspend fun updateFollowing(
        item: WorkItem,
        change: ItemChange,
        over: ItemChange?,
    ): RepositoryResult<WorkItem> {
        val place = item.series
        val from = place?.occurrenceDate?.let(CalendarDay::parse)
        if (item.kind != ItemKind.EVENT || place == null || from == null) {
            return RepositoryResult.Failure(FailureKind.REJECTED)
        }
        val shift = (change as? ItemChange.Reschedule)?.let { daysBetween(item.schedule.date, it.schedule.date) } ?: 0
        val to = from.plusDays(shift)
        val body = buildJsonObject {
            put("from", from.toString())
            if (shift != 0) put("to", to.toString())
        }
        val shown = (over ?: item.inverse(change)).takeIf { items.inSpace }
        val known = if (over == null && !item.isUnstoredOccurrence) items.lastKnown(place.seriesId) else null
        return zonesToPlace(listOfNotNull(change, shown), place.seriesId).then { zones ->
            items.send(HttpMethod.Post, "/api/events/series/${place.seriesId}/split", body = body)
                .decode<CalendarStoredItem>()
                .then { series ->
                    seriesProperties(change, series.properties, zones).then { properties ->
                        val seen = known?.movedTo(series.properties, properties.keys) ?: shown?.let {
                            (seriesProperties(it, series.properties, zones) as? RepositoryResult.Content)?.value
                        }
                        writes.patch(series.id, properties, series.version, over = seen)
                    }.map { series.id }
                }
        }.then { seriesId ->
            if (item.isUnstoredOccurrence) {
                load(item.kind, "$seriesId@$to")
            } else {
                load(item.kind, item.id).then { occurrence -> update(occurrence, change, shown?.movedBy(shift)) }
            }
        }
    }

    /**
     * The zones [seriesProperties] places the last day of the series [seriesId] with; `null` for [changes] that need
     * none: only a timed one over several days counts its last day from the series' first day on the tenant's clock.
     */
    private suspend fun zonesToPlace(changes: List<ItemChange>, seriesId: String): RepositoryResult<EventZones?> {
        val placed = changes.filterIsInstance<ItemChange.Reschedule>().map { it.schedule }
            .any { it.timeFrom != null && daysBetween(it.date, it.endDate) != 0 }
        return if (placed) {
            items.get(seriesId).then { clock.zones(it.properties.schedule(), it.properties.text(WorkKeys.TIME_ZONE)) }
        } else {
            RepositoryResult.Content(null)
        }
    }

    /**
     * The properties [change] writes to a series whose row holds [series]: a new schedule keeps the series' first day
     * (the split already moved it) and gives it the times and the length of the change. The server reads them as the
     * tenant's clock, so the last day of a timed change counts from the first day there ([zones]); an all-day change
     * leaves the stored day in place, and its last day counts from that one.
     */
    private fun seriesProperties(
        change: ItemChange,
        series: JsonObject,
        zones: EventZones?,
    ): RepositoryResult<JsonObject> {
        if (change !is ItemChange.Reschedule) return RepositoryResult.Content(change.properties(ItemKind.EVENT))
        val schedule = change.schedule
        val length = daysBetween(schedule.date, schedule.endDate)
        return series.schedule().shownIn(zones).map { first ->
            val start = first.date?.let(CalendarDay::parse)
            JsonObject(
                buildMap {
                    put(WorkKeys.TIME_FROM, schedule.timeFrom.toJson())
                    put(WorkKeys.TIME_TO, schedule.timeTo.toJson())
                    // Without the series' first day its last one cannot be placed; the length then stays as it is.
                    if (start != null) {
                        put(WorkKeys.END_DATE, start.plusDays(length).takeIf { length > 0 }?.toString().toJson())
                    }
                },
            )
        }
    }

    override suspend fun delete(kind: ItemKind, id: String): RepositoryResult<Unit> =
        stored(kind, id, version = "").then { (storedId, _) -> writes.delete(storedId) }

    /** `POST /api/trash/restore` of the one item; an item the server did not restore is refused. */
    override suspend fun restore(id: String): RepositoryResult<Unit> {
        val body = buildJsonObject { put("itemIds", JsonArray(listOf(JsonPrimitive(id)))) }
        val answer = items.send(HttpMethod.Post, "/api/trash/restore", body = body).decode<AccountRestoreDto>()
        return answer.then { dto ->
            when {
                dto.results.any { it.id == id && it.status == "restored" } -> RepositoryResult.Content(Unit)
                else -> RepositoryResult.Failure(FailureKind.REJECTED)
            }
        }
    }

    /** `POST /api/events/series/:seriesId/end` from the occurrence's rule day on. */
    override suspend fun deleteFollowing(item: WorkItem): RepositoryResult<Unit> {
        val place = item.series
        if (item.kind != ItemKind.EVENT || place == null) return RepositoryResult.Failure(FailureKind.REJECTED)
        val body = buildJsonObject { put("from", place.occurrenceDate) }
        return items.send(HttpMethod.Post, "/api/events/series/${place.seriesId}/end", body = body).ignoreBody()
    }

    /** The id and version of the row behind [id]: itself, or the occurrence of a series stored just now. */
    private suspend fun stored(kind: ItemKind, id: String, version: String): RepositoryResult<Pair<String, String>> {
        val occurrence = SeriesOccurrence.parse(id) ?: return RepositoryResult.Content(id to version)
        val family = if (kind == ItemKind.EVENT) "events" else "tasks"
        val path = "/api/$family/series/${occurrence.seriesId}/occurrences/${occurrence.day}"
        return items.send(HttpMethod.Post, path).decode<CalendarStoredItem>().map { it.id to it.version }
    }

    /** Writes [change] to [item] over what the person saw: [over], else the targets and the version [item] holds. */
    private suspend fun write(
        item: WorkItem,
        change: ItemChange,
        over: ItemChange?,
    ): RepositoryResult<Unit> = when (change) {
        is ItemChange.Title,
        is ItemChange.Done,
        is ItemChange.WontDo,
        is ItemChange.Description,
        is ItemChange.Place,
        is ItemChange.Url,
        is ItemChange.Flagged,
        is ItemChange.Reminder,
        is ItemChange.Reschedule,
        is ItemChange.Arrange,
        is ItemChange.Assignees,
        -> writes.patch(
            item.id,
            change.properties(item.kind),
            item.version,
            WorkKeys.databaseKey(item.kind),
            over?.properties(item.kind),
        ).map { }
        is ItemChange.OwnValue ->
            writes.patch(item.id, JsonObject(change.properties()), item.version, WorkKeys.databaseKey(item.kind))
                .map { }
        is ItemChange.Repeat -> setRepeat(item, change)
        is ItemChange.SeriesEnd -> RepositoryResult.Failure(FailureKind.REJECTED)
        ItemChange.SkipOccurrence ->
            items.send(HttpMethod.Post, "/api/tasks/${item.id}/recurrence/skip").ignoreBody()
        is ItemChange.Project ->
            writes.setRelation(item.id, WorkKeys.PROJECT, change.projectId, over.target(item.project?.id))
        is ItemChange.Calendar ->
            writes.setRelation(item.id, WorkKeys.CALENDAR, change.calendarId, over.target(item.calendar?.id))
        is ItemChange.Parent ->
            writes.setRelation(item.id, WorkKeys.PARENT, change.parentId, over.target(item.parent?.id))
        is ItemChange.AddPerson -> writes.addRelation(item.id, WorkKeys.PEOPLE, change.personId)
        is ItemChange.RemovePerson -> writes.removeRelation(item.id, WorkKeys.PEOPLE, change.personId)
        is ItemChange.RemoveFile -> writes.removeRelation(item.id, WorkKeys.FILES, change.fileId)
        is ItemChange.Unlink -> writes.changeValueLink(item.id, change.value.key(), relink = false)
        is ItemChange.Relink -> writes.changeValueLink(item.id, change.value.key(), relink = true)
    }

    private suspend fun setRepeat(item: WorkItem, change: ItemChange.Repeat): RepositoryResult<Unit> {
        val path = "/api/tasks/${item.id}/recurrence"
        val preset = change.repeat.presetName()
        val rule = change.rule
        // The route names no version of its own accord, and the sheet may be older than what the device read since.
        val shown = ShownValues(version = item.version)
        return when {
            change.repeat == TaskRepeat.NONE -> items.send(HttpMethod.Delete, path, shown = shown).ignoreBody()
            change.repeat == TaskRepeat.CUSTOM && rule != null ->
                items.send(HttpMethod.Put, path, body = rule.toRecurrenceBody(), shown = shown).ignoreBody()
            preset == null -> RepositoryResult.Failure(FailureKind.REJECTED)
            else -> {
                val body = buildJsonObject { put("preset", preset) }
                items.send(HttpMethod.Put, path, body = body, shown = shown).ignoreBody()
            }
        }
    }
}

/** The target [this] change would set, or without one the target [held] by the item shown. */
private fun ItemChange?.target(held: String?) = ShownTarget(if (this is ItemChange.OneTarget) targetId else held)

/** [this] change with the days of a schedule [days] later. */
private fun ItemChange.movedBy(days: Int): ItemChange {
    if (this !is ItemChange.Reschedule || days == 0) return this
    fun moved(day: String?) = day?.let(CalendarDay::parse)?.plusDays(days)?.toString()
    return copy(schedule = schedule.copy(date = moved(schedule.date), endDate = moved(schedule.endDate)))
}

private fun LinkedValue.key(): String = if (this == LinkedValue.PROJECT) WorkKeys.PROJECT else WorkKeys.PEOPLE

/** The properties a change of a member's own values of an item of [kind] writes; `null` for a change of the item. */
private fun ItemChange.ownProperties(kind: ItemKind): JsonObject? =
    (this as? ItemChange.OwnValue)?.let { JsonObject(it.properties()) }
        ?: (this as? ItemChange.Reminder)?.properties(kind)

/** The properties a change of an item of [kind] writes; an end day only exists on an event. */
@Suppress("CyclomaticComplexMethod") // One branch per change.
private fun ItemChange.properties(kind: ItemKind): JsonObject = JsonObject(
    when (this) {
        is ItemChange.Title -> mapOf(WorkKeys.NAME to JsonPrimitive(text))
        is ItemChange.Done -> mapOf(WorkKeys.STATUS to JsonPrimitive(if (done) "done" else "notDone"))
        is ItemChange.WontDo -> mapOf(WorkKeys.STATUS to JsonPrimitive("wontDo"))
        is ItemChange.Description -> mapOf(WorkKeys.DESCRIPTION to JsonPrimitive(text))
        is ItemChange.Place -> mapOf(WorkKeys.PLACE to JsonPrimitive(text))
        is ItemChange.Url -> mapOf(WorkKeys.URL to text.ifEmpty { null }.toJson())
        is ItemChange.Flagged -> mapOf(WorkKeys.FLAGGED to JsonPrimitive(flagged))
        is ItemChange.Reminder -> mapOf(
            WorkKeys.NOTIFICATIONS to JsonPrimitive(reminder != TaskReminder.OFF),
            WorkKeys.ALARM to JsonPrimitive(reminder == TaskReminder.ALARM),
        )
        is ItemChange.Reschedule -> schedule.properties(kind)
        is ItemChange.Assignees ->
            mapOf(WorkKeys.ASSIGNEES to if (userIds.isEmpty()) JsonNull else JsonArray(userIds.map(::JsonPrimitive)))
        is ItemChange.Arrange ->
            mapOf(WorkKeys.MANUAL_ORDER to JsonPrimitive(order)) + schedule?.properties(kind).orEmpty()
        is ItemChange.OwnValue,
        is ItemChange.Repeat,
        is ItemChange.SeriesEnd,
        ItemChange.SkipOccurrence,
        is ItemChange.Project,
        is ItemChange.Calendar,
        is ItemChange.Parent,
        is ItemChange.AddPerson,
        is ItemChange.RemovePerson,
        is ItemChange.RemoveFile,
        is ItemChange.Unlink,
        is ItemChange.Relink,
        -> emptyMap()
    },
)

/** The days from [first] to [last] (`YYYY-MM-DD`), 0 when either is no day. */
internal fun daysBetween(first: String?, last: String?): Int {
    val start = first?.let(CalendarDay::parse)
    val end = last?.let(CalendarDay::parse)
    return if (start != null && end != null) (end.epochDay - start.epochDay).toInt() else 0
}

/** The properties that store [this] schedule of an item of [kind]; an end day only exists on an event. */
internal fun Schedule.properties(kind: ItemKind): Map<String, JsonElement> = buildMap {
    put(WorkKeys.DATE, date.toJson())
    put(WorkKeys.TIME_FROM, timeFrom.toJson())
    put(WorkKeys.TIME_TO, timeTo.toJson())
    if (kind == ItemKind.EVENT) put(WorkKeys.END_DATE, endDate.toJson())
}

/** How many stored occurrences of a task series are looked at to find the one an unstored occurrence reads as. */
private const val SERIES_ROWS = 50

/** An occurrence of a series that is not a stored row yet, named `series@YYYY-MM-DD` as the calendar names it. */
internal data class SeriesOccurrence(val seriesId: String, val day: CalendarDay) {

    /** [series] as this occurrence: under its id, on its day, a last day kept as far from the first. */
    fun of(series: WorkItem): WorkItem {
        val start = series.schedule.date?.let(CalendarDay::parse)
        val shift = start?.let { (day.epochDay - it.epochDay).toInt() } ?: 0
        val end = series.schedule.endDate?.let(CalendarDay::parse)?.plusDays(shift)
        return series.copy(
            id = "$seriesId@$day",
            schedule = series.schedule.copy(date = day.toString(), endDate = end?.toString()),
            series = SeriesPlace(seriesId, day.toString()),
        )
    }

    /** An occurrence not stored yet is open, unless its day is before [today] (`YYYY-MM-DD`): then it was missed. */
    fun taskStatus(today: String): TaskStatus =
        if (CalendarDay.parse(today)?.let { day < it } == true) TaskStatus.MISSED else TaskStatus.NOT_DONE

    companion object {
        fun parse(id: String): SeriesOccurrence? {
            val parts = id.split('@')
            if (parts.size != 2 || parts[0].isEmpty()) return null
            return CalendarDay.parse(parts[1])?.let { SeriesOccurrence(parts[0], it) }
        }
    }
}
