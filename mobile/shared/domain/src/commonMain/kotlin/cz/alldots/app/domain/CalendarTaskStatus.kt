package cz.alldots.app.domain

/** The status an event's row of a task says: done there or elsewhere is done, or given up when it was skipped. */
val EventTaskEntry.status: String
    get() = when {
        skipped -> CalendarEntry.STATUS_WONT_DO
        state == EventTaskState.DONE || state == EventTaskState.DONE_ELSEWHERE -> CalendarEntry.STATUS_DONE
        else -> CalendarEntry.STATUS_OPEN
    }

/** The status of a task as its check mark shows it: a missed one, like one without a status, is open. */
fun tickedTaskStatus(status: String?): String = when (status) {
    CalendarEntry.STATUS_DONE, CalendarEntry.STATUS_WONT_DO -> status
    else -> CalendarEntry.STATUS_OPEN
}

/**
 * The status a tap on the check mark wants of a task seen at [seen]: an open one is done, a done or given up one opens
 * again. The second quick tap, [skip], gives the task up.
 */
fun wantedTaskStatus(seen: String?, skip: Boolean): String = when {
    skip -> CalendarEntry.STATUS_WONT_DO
    tickedTaskStatus(seen) == CalendarEntry.STATUS_OPEN -> CalendarEntry.STATUS_DONE
    else -> CalendarEntry.STATUS_OPEN
}

/** Whether the task [taskId] was done elsewhere than in this event, so its row here cannot be ticked. */
fun CalendarEntry.isDoneElsewhere(taskId: String): Boolean =
    tasks.any { it.id == taskId && it.state == EventTaskState.DONE_ELSEWHERE }

/** A write of a task's status: [over] names what the person saw, and [byCommand] says the event's command makes it. */
class TaskStatusWrite(val status: String, val over: String?, val byCommand: Boolean)

/**
 * What a tick or a skip of a task of a space that wants [wanted] writes to [task] as it is now, in [event]. [saw] is
 * the status the person saw, and [own] what their last answered write set, unless the screen shows it by now. `null`
 * when the task has the status already, or when it would open in an event a task done elsewhere. The write names [saw]
 * when the task holds something else by now, and always for the command of an event.
 */
fun taskStatusWrite(
    task: CalendarEntry,
    event: CalendarEntry?,
    wanted: String,
    saw: String,
    own: String?,
): TaskStatusWrite? {
    val row = event?.tasks?.firstOrNull { it.id == task.id }
    val current = tickedTaskStatus(row?.status ?: task.status)
    val opens = wanted == CalendarEntry.STATUS_OPEN
    // The row of an event does not show a write that waits to be sent, so the own last one is asked for too.
    val held = current == wanted && (own == null || own == wanted)
    if (held || opens && event?.isDoneElsewhere(task.id) == true) return null
    val byCommand = row != null && !opens
    return TaskStatusWrite(wanted, saw.takeIf { byCommand || it != current }, byCommand)
}
