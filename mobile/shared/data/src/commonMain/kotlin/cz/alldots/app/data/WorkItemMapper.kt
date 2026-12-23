package cz.alldots.app.data

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.LinkState
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.TaskReminder
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.core.ValueLink
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.TaskTrail
import cz.alldots.app.domain.TrailLogEntry
import cz.alldots.app.domain.WorkItem
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

private val STATUSES = mapOf(
    "notDone" to TaskStatus.NOT_DONE,
    "done" to TaskStatus.DONE,
    "wontDo" to TaskStatus.WONT_DO,
    "missed" to TaskStatus.MISSED,
)

private val PRESETS = mapOf(
    "daily" to TaskRepeat.DAILY,
    "weekdays" to TaskRepeat.WEEKDAYS,
    "weekly" to TaskRepeat.WEEKLY,
    "monthly" to TaskRepeat.MONTHLY,
    "yearly" to TaskRepeat.YEARLY,
)

/** The stored key of [status]. */
internal fun TaskStatus.wireName(): String = STATUSES.entries.first { it.value == this }.key

/** The preset the recurrence route takes for [repeat], or `null` for a repeat the app does not set. */
internal fun TaskRepeat.presetName(): String? = PRESETS.entries.firstOrNull { it.value == this }?.key

/** An item of the generic API as the task or event it is; a target the reader may not see is left out. */
internal fun ItemDto.toWorkItem(kind: ItemKind): WorkItem {
    val people = relations["people"].visible().map { it.toEntity() }
    val recurrence = properties[WorkKeys.RECURRENCE] as? JsonObject
    val seriesEnd = properties.text(WorkKeys.RECURRENCE_END)
    // An event carries its fixed rule itself; a task's recurrence names its preset and mode around its rule.
    val rule = if (kind == ItemKind.EVENT) recurrence?.toEventRepeatRule(seriesEnd) else recurrence?.toRepeatRule()
    return WorkItem(
        kind = kind,
        id = id,
        version = version,
        title = properties.text(WorkKeys.NAME).orEmpty(),
        schedule = Schedule(
            date = properties.text(WorkKeys.DATE),
            timeFrom = properties.text(WorkKeys.TIME_FROM),
            timeTo = properties.text(WorkKeys.TIME_TO),
            endDate = properties.text(WorkKeys.END_DATE),
        ),
        description = properties.text(WorkKeys.DESCRIPTION).orEmpty(),
        status = STATUSES[properties.text(WorkKeys.STATUS)] ?: TaskStatus.NOT_DONE,
        effectiveDate = properties.text(WorkKeys.EFFECTIVE_DATE),
        flagged = properties.flag(WorkKeys.FLAGGED),
        manualOrder = properties.number(WorkKeys.MANUAL_ORDER),
        // A task's two switches as one: an alarm without notifications reminds of nothing; an event never reminds.
        reminder = when {
            kind != ItemKind.TASK || !properties.flag(WorkKeys.NOTIFICATIONS) -> TaskReminder.OFF
            properties.flag(WorkKeys.ALARM) -> TaskReminder.ALARM
            else -> TaskReminder.NOTIFICATION
        },
        repeat = if (kind == ItemKind.EVENT && rule == null) TaskRepeat.NONE else properties.repeat(),
        repeatRule = rule,
        place = properties.text(WorkKeys.PLACE).orEmpty(),
        project = relations[WorkKeys.PROJECT].visible().firstOrNull()?.toProject(),
        parent = relations[WorkKeys.PARENT].visible().firstOrNull()?.toEntity(),
        people = people,
        files = relations[WorkKeys.FILES].visible().map { it.toEntity() },
        hostEvents = relations[WorkKeys.HOST_EVENTS].visible().map { it.toEntity() },
        company = relations[WorkKeys.COMPANY].visible().firstOrNull()?.toEntity()
            ?: derived?.company?.values?.firstOrNull()?.let { EntityRef(it.id, it.title, it.color) },
        onWritableAccountCalendar = relations[WorkKeys.CALENDAR].visible().firstOrNull().isWritableAccountCalendar(),
        projectLink = links[WorkKeys.PROJECT]?.toValueLink(),
        peopleLink = links["people"]?.toValueLink(),
        trail = if (kind == ItemKind.TASK) properties.trail() else null,
        series = properties.seriesPlace(),
        seriesEnd = seriesEnd.takeIf { kind == ItemKind.EVENT && rule != null },
        assignees = properties.texts(WorkKeys.ASSIGNEES),
        createdBy = createdBy,
        lastEditedBy = lastEditedBy,
        calendar = relations[WorkKeys.CALENDAR].visible().firstOrNull()?.toEntity(),
        alertMinutes = properties.number(WorkKeys.ALERT_MINUTES)?.toInt(),
        travelMinutes = properties.number(WorkKeys.TRAVEL_MINUTES)?.toInt(),
        url = properties.text(WorkKeys.URL).orEmpty(),
        response = eventResponseOf(properties.text(WorkKeys.RESPONSE)),
        privateNote = properties.text(WorkKeys.PRIVATE_NOTE).orEmpty(),
        timelineVisibility = timelineVisibilityOf(properties.text(WorkKeys.TIMELINE_VISIBILITY)),
        cancelled = kind == ItemKind.EVENT && properties.flag(WorkKeys.CANCELLED),
    )
}

/** The series a stored occurrence belongs to and the rule day it stands for, when it is one. */
private fun JsonObject.seriesPlace(): SeriesPlace? {
    val seriesId = text(WorkKeys.SERIES_ID)
    val day = text(WorkKeys.OCCURRENCE_DATE)
    return if (seriesId != null && day != null) SeriesPlace(seriesId, day) else null
}

private fun List<RelationTargetDto>?.visible(): List<RelationTargetDto> = orEmpty().filterNot { it.hidden }

internal fun RelationTargetDto.toEntity(): EntityRef = EntityRef(id, title, color)

private fun RelationTargetDto.toProject(): ProjectRef = ProjectRef(id, title, color)

/** The trail the server keeps in `sinceTime`: its first planned time, and its log. `null` when there is nothing. */
private fun JsonObject.trail(): TaskTrail? {
    val since = text(WorkKeys.SINCE)
    val stored = this[WorkKeys.SINCE_TIME] as? JsonObject
    val log = (stored?.get("log") as? JsonArray).orEmpty().mapNotNull { element ->
        val entry = element as? JsonObject ?: return@mapNotNull null
        val kind = entry.text("kind") ?: return@mapNotNull null
        TrailLogEntry(
            kind = kind,
            day = entry.text("day"),
            fromDay = entry.text("fromDay"),
            from = entry.text("from"),
            to = entry.text("to"),
            eventName = entry.text("eventName"),
        )
    }
    if (since == null && log.isEmpty()) return null
    return TaskTrail(since, text(WorkKeys.COMPLETED_ON), stored?.text("from"), stored?.text("to"), log)
}

private fun JsonObject.repeat(): TaskRepeat {
    val recurrence = this[WorkKeys.RECURRENCE]
    if (recurrence !is JsonObject) return TaskRepeat.NONE
    return PRESETS[recurrence.text("preset")] ?: TaskRepeat.CUSTOM
}

private fun ValueLinkDto.toValueLink(): ValueLink? {
    val state = when (valueKind) {
        "inherited" -> LinkState.INHERITED
        "inheritedBroken" -> LinkState.BROKEN
        "derived" -> LinkState.DERIVED
        else -> return null
    }
    return ValueLink(state, sources.firstOrNull { it.kind == "item" }?.title, brokenBySemp = brokenBy == "agent")
}
