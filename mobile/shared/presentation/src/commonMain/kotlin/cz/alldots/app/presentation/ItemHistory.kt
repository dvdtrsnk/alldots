package cz.alldots.app.presentation

import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.TaskTrail
import cz.alldots.app.domain.TrailLogEntry
import cz.alldots.app.domain.WorkItem

/** What a line of a task's history says; native code turns it into words. */
enum class ItemHistoryKind { PLANNED, NOT_DONE, DATE_CHANGED, TIME_CHANGED, REOPENED, HOSTED, UNHOSTED, DONE, WONT_DO }

/**
 * One line of a task's history. [day] is the day it happened on or began, [otherDay] the day a date was moved from or
 * the last day of a run of days not done. [time] is `HH:MM` or `HH:MM-HH:MM`, `null` for all day.
 */
data class ItemHistoryEntry(
    val kind: ItemHistoryKind,
    val day: String?,
    val otherDay: String? = null,
    val time: String? = null,
    val eventName: String? = null,
)

/**
 * The history of a task as lines, oldest first: the day and time it was first planned for, the days it was not done,
 * what the server logged (date and time changes, reopenings, the Events it was put into and taken out of) and how it
 * ended. A task that never moved has no history.
 */
internal fun WorkItem.history(): List<ItemHistoryEntry> {
    val trail = trail ?: return emptyList()
    val closed = status == TaskStatus.DONE || status == TaskStatus.WONT_DO
    val displayDay = trail.completedOn?.takeIf { closed } ?: effectiveDate ?: schedule.date
    return trail.plannedLines(displayDay) + trail.log.mapNotNull { it.toLine() } + listOfNotNull(endLine(trail))
}

/** The day and time first planned for, and the run of days not done from then to the day before [displayDay]. */
private fun TaskTrail.plannedLines(displayDay: String?): List<ItemHistoryEntry> {
    val since = since ?: return emptyList()
    val planned = ItemHistoryEntry(ItemHistoryKind.PLANNED, since, time = timeOf(firstFrom, firstTo))
    val lastMissed = displayDay?.let { previousDay(it) }?.takeIf { it >= since }
    return listOfNotNull(planned, lastMissed?.let { ItemHistoryEntry(ItemHistoryKind.NOT_DONE, since, otherDay = it) })
}

private fun WorkItem.endLine(trail: TaskTrail): ItemHistoryEntry? {
    val completedOn = trail.completedOn ?: return null
    return when (status) {
        TaskStatus.DONE -> ItemHistoryEntry(ItemHistoryKind.DONE, completedOn)
        TaskStatus.WONT_DO -> ItemHistoryEntry(ItemHistoryKind.WONT_DO, completedOn)
        TaskStatus.NOT_DONE, TaskStatus.MISSED -> null
    }
}

private fun TrailLogEntry.toLine(): ItemHistoryEntry? = when (kind) {
    "date" -> ItemHistoryEntry(ItemHistoryKind.DATE_CHANGED, day, otherDay = fromDay)
    "time" -> ItemHistoryEntry(ItemHistoryKind.TIME_CHANGED, day, time = timeOf(from, to))
    "reopened" -> ItemHistoryEntry(ItemHistoryKind.REOPENED, day)
    "hosted" -> ItemHistoryEntry(ItemHistoryKind.HOSTED, day, eventName = eventName)
    "unhosted" -> ItemHistoryEntry(ItemHistoryKind.UNHOSTED, day, eventName = eventName)
    else -> null
}

private fun timeOf(from: String?, to: String?): String? = when {
    from == null -> null
    to == null -> from
    else -> "$from-$to"
}

/** The day before [day] (`YYYY-MM-DD`), `null` for text that is no day. */
private fun previousDay(day: String): String? =
    CalendarDay.parse(day)?.let { CalendarDay.ofEpochDay(it.epochDay - 1).toString() }
