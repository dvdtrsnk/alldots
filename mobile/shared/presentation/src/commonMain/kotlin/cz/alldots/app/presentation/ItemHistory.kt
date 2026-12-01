package cz.alldots.app.presentation

import cz.alldots.app.core.TaskStatus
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
    val lines = mutableListOf<ItemHistoryEntry>()
    val since = trail.since
    val displayDay = when {
        trail.completedOn != null && (status == TaskStatus.DONE || status == TaskStatus.WONT_DO) -> trail.completedOn
        else -> effectiveDate ?: schedule.date
    }
    if (since != null) {
        lines += ItemHistoryEntry(ItemHistoryKind.PLANNED, since, time = timeOf(trail.firstFrom, trail.firstTo))
        val lastMissed = displayDay?.let { previousDay(it) }
        if (lastMissed != null && lastMissed >= since) {
            lines += ItemHistoryEntry(ItemHistoryKind.NOT_DONE, since, otherDay = lastMissed)
        }
    }
    lines += trail.log.mapNotNull { it.toLine() }
    if (trail.completedOn != null) {
        when (status) {
            TaskStatus.DONE -> lines += ItemHistoryEntry(ItemHistoryKind.DONE, trail.completedOn)
            TaskStatus.WONT_DO -> lines += ItemHistoryEntry(ItemHistoryKind.WONT_DO, trail.completedOn)
            else -> Unit
        }
    }
    return lines
}

private fun cz.alldots.app.domain.TrailLogEntry.toLine(): ItemHistoryEntry? = when (kind) {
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
    cz.alldots.app.domain.CalendarDay.parse(day)?.let { cz.alldots.app.domain.CalendarDay.ofEpochDay(it.epochDay - 1).toString() }
