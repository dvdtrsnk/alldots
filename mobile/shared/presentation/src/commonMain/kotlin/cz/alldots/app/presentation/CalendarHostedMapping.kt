package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.EventTaskEntry
import cz.alldots.app.domain.EventTaskState

/**
 * The tasks listed inside events, as entries of their own so that they can be opened and ticked off. They carry no
 * version, because the server lists a hosted task only by its id, title and state. A task sits only in events of its own
 * tenant, so it is in its event's; an event that is read-only because it is synced still lets its tasks be ticked off.
 */
internal fun hostedTasks(entries: List<CalendarEntry>): Map<String, CalendarEntry> =
    entries.filter { it.kind == CalendarEntryKind.EVENT }
        .flatMap { event -> event.tasks.map { task -> task.toEntry(event) } }
        .associateBy { it.id }

/** The status an event's row of a task says: done there or elsewhere is done, or given up when it was skipped. */
internal val EventTaskEntry.status: String
    get() = when {
        skipped -> CalendarEntry.STATUS_WONT_DO
        state == EventTaskState.DONE || state == EventTaskState.DONE_ELSEWHERE -> CalendarEntry.STATUS_DONE
        else -> CalendarEntry.STATUS_OPEN
    }

private fun EventTaskEntry.toEntry(event: CalendarEntry): CalendarEntry {
    return CalendarEntry(
        id = id,
        kind = CalendarEntryKind.TASK,
        title = title,
        calendarId = null,
        date = event.date,
        endDate = null,
        timeFrom = null,
        timeTo = null,
        effectiveTo = null,
        allDay = true,
        status = status,
        place = null,
        readOnly = false,
        version = null,
        tenant = event.tenant,
        memberReadOnly = event.memberReadOnly,
        spaceSchedule = event.spaceSchedule?.let { CalendarSchedule(it.date, null, null, null) },
    )
}
