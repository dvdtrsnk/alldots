package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind

/** The longest range the timeline route serves, both days included. */
const val CALENDAR_MAX_WINDOW_DAYS: Int = 93

/**
 * Loads a window of the calendar and takes out what a hidden calendar owns. Hiding is a view preference: the items
 * stay where they are, so a hidden calendar's events are only left out here. A range the server would refuse is
 * [FailureKind.REJECTED] without a request.
 */
class LoadCalendarWindow(private val repository: CalendarRepository) {
    suspend operator fun invoke(from: CalendarDay, to: CalendarDay): RepositoryResult<CalendarWindow> {
        val days = to.epochDay - from.epochDay + 1
        if (days < 1 || days > CALENDAR_MAX_WINDOW_DAYS) return RepositoryResult.Failure(FailureKind.REJECTED)
        return when (val result = repository.window(from, to)) {
            is RepositoryResult.Failure -> result
            is RepositoryResult.Content -> RepositoryResult.Content(result.value.withoutHidden())
        }
    }
}

private const val SYSTEM_SLEEP = "sleep"
private const val SYSTEM_TASKS = "tasks"
private const val SYSTEM_BIRTHDAYS = "birthdays"

/**
 * Sleep nights, the traces of carried-over tasks and a space's birthdays carry no calendar of their own: those of any
 * tenant follow the personal system calendars Sleep, Tasks and Birthdays, so hiding those hides them too. The tasks of
 * a space follow the personal calendar Tasks as well.
 */
private fun CalendarWindow.withoutHidden(): CalendarWindow {
    val hidden = calendars.filter { it.hidden }
    val hiddenIds = hidden.map { it.tenant to it.id }.toSet()
    val hiddenKeys = hidden.filter { it.tenant == Tenant.Personal }.mapNotNull { it.systemKey }.toSet()
    val shown = timeline.entries.filter { entry ->
        val byCalendar = entry.calendarId == null || (entry.tenant to entry.calendarId) !in hiddenIds
        val bySleep = entry.kind != CalendarEntryKind.SLEEP || SYSTEM_SLEEP !in hiddenKeys
        val followsTasks = entry.kind == CalendarEntryKind.TRACE ||
            (entry.kind == CalendarEntryKind.TASK && entry.tenant is Tenant.Space)
        val byTasks = !followsTasks || SYSTEM_TASKS !in hiddenKeys
        val byBirthdays = entry.kind != CalendarEntryKind.BIRTHDAY || SYSTEM_BIRTHDAYS !in hiddenKeys
        byCalendar && bySleep && byTasks && byBirthdays
    }
    return copy(timeline = timeline.copy(entries = shown))
}

/**
 * Whether a person may change an entry: a stored event or task, or an occurrence of a series, unless it is in a space
 * the member can only read.
 */
val CalendarEntry.isEditable: Boolean
    get() = (kind == CalendarEntryKind.EVENT || kind == CalendarEntryKind.TASK || kind == CalendarEntryKind.TRACE) &&
        (!readOnly || isVirtualOccurrence) && !memberReadOnly

/** Whether a person may move, resize, cut or delete an entry: an [isEditable] one that no calendar lock keeps. */
val CalendarEntry.isMovable: Boolean
    get() = isEditable && calendarLock == null

/**
 * The writes of the calendar, each guarded by the rule that decides whether it applies: only a stored event or task
 * can be moved, finished, copied or removed, only a task can be done, and only a task can be put into an event.
 */
class EditCalendarEntry(internal val repository: CalendarRepository) {
    /**
     * Gives [entry] [schedule]; [rescheduleFollowing] moves the later occurrences of a repeating event with it. [over]
     * is the schedule the person moved it from, for an entry read again since ([CalendarRepository.reschedule]).
     */
    suspend fun reschedule(
        entry: CalendarEntry,
        schedule: CalendarSchedule,
        over: CalendarSchedule? = null,
    ): RepositoryResult<Unit> = when {
        !entry.isMovable || schedule == entry.schedule -> refused(entry.isMovable)
        // A trace is a past day of a task's chain: only its time changes, the day stays.
        entry.kind == CalendarEntryKind.TRACE ->
            if (schedule.date == entry.date) repository.setTraceDayTime(entry, schedule) else refused(true)
        else -> repository.reschedule(entry, schedule, over)
    }

    suspend fun toggleDone(entry: CalendarEntry): RepositoryResult<Unit> =
        if (entry.isEditable && entry.kind == CalendarEntryKind.TASK) {
            repository.setTaskDone(entry, wantedTaskStatus(entry.status, skip = false) == CalendarEntry.STATUS_DONE)
        } else {
            refused(false)
        }

    /** The quick second tap on a task's check mark: the task will not be done. */
    suspend fun skip(entry: CalendarEntry): RepositoryResult<Unit> =
        if (entry.isEditable && entry.kind == CalendarEntryKind.TASK) repository.skipTask(entry) else refused(false)

    /** The quick second tap on a task's check mark in [event]: the task will not be done there. */
    suspend fun skipInEvent(task: CalendarEntry, event: CalendarEntry): RepositoryResult<Unit> {
        val fits = task.canSitIn(event)
        return if (fits) repository.skipTaskInEvent(task, event) else refused(false)
    }

    /** A task dragged out of its events to [schedule]: it sits in none of them afterwards. */
    suspend fun pullOutOfEvents(task: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> =
        // A task without a time gets the day the person dropped it on, also when that is the day it is shown on.
        repository.pull(if (task.schedule.allDay) task.copy(spaceSchedule = null) else task, schedule)

    /**
     * Takes [task] out of the events it sits in, keeping its day and time, and puts it into [event]. When it cannot be
     * put there, it is put back into [formerEvents], the events it sat in, so it is not left in none; the answer is
     * the failure of putting it into [event].
     */
    suspend fun moveToEvent(
        task: CalendarEntry,
        event: CalendarEntry,
        formerEvents: List<CalendarEntry>,
    ): RepositoryResult<Unit> {
        val out = if (task.tenant == event.tenant) repository.pull(task, task.schedule) else refused(false)
        if (out is RepositoryResult.Failure) return out
        val moved = putTaskInEvent(task, event)
        // A put back that fails too leaves the failure of the move as the answer: that is what the person tried.
        if (moved is RepositoryResult.Failure) formerEvents.forEach { putTaskInEvent(task, it) }
        return moved
    }

    suspend fun putTaskInEvent(task: CalendarEntry, event: CalendarEntry): RepositoryResult<Unit> {
        return if (task.canSitIn(event)) repository.putTaskInEvent(task, event) else refused(false)
    }

    /**
     * The checkbox of [task] in [event]. A task done there opens again, and any other is marked done in that event:
     * one missed there, still open, or done elsewhere, whose completion then counts in this event. A task the event
     * does not list is toggled as on its own row. Only an editable task is changed; the event only says where.
     */
    suspend fun toggleDoneInEvent(task: CalendarEntry, event: CalendarEntry): RepositoryResult<Unit> {
        val stateThere = event.tasks.firstOrNull { it.id == task.id }?.state
        return when {
            stateThere == null -> toggleDone(task)
            // Done or given up somewhere else: its state is changed there, not in this event.
            stateThere == EventTaskState.DONE_ELSEWHERE -> refused(true)
            stateThere == EventTaskState.DONE -> toggleDone(task.copy(status = CalendarEntry.STATUS_DONE))
            task.isEditable && task.kind == CalendarEntryKind.TASK && event.kind == CalendarEntryKind.EVENT &&
                task.tenant == event.tenant -> repository.completeTaskInEvent(task, event)
            else -> refused(false)
        }
    }

    suspend fun duplicate(entry: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<String> =
        if (entry.isEditable && entry.kind != CalendarEntryKind.TRACE) {
            repository.duplicate(entry, schedule)
        } else {
            RepositoryResult.Failure(FailureKind.REJECTED)
        }

    /** Removes [entry]; with [following], an occurrence of a repeating event goes with every later one of its series. */
    suspend fun delete(entry: CalendarEntry, following: Boolean = false): RepositoryResult<Unit> = when {
        !entry.isMovable || entry.kind == CalendarEntryKind.TRACE -> refused(false)
        !following -> repository.delete(entry)
        entry.isRepeatingEvent -> repository.deleteFollowing(entry)
        else -> refused(false)
    }
}

private suspend fun CalendarRepository.pull(task: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> =
    if (task.isEditable && task.kind == CalendarEntryKind.TASK) {
        pullTaskOutOfEvents(task, schedule)
    } else {
        refused(false)
    }

/** Whether an editable task may sit in the editable [event]: both are stored in the same tenant. */
private fun CalendarEntry.canSitIn(event: CalendarEntry): Boolean =
    isEditable && kind == CalendarEntryKind.TASK && event.isEditable && event.kind == CalendarEntryKind.EVENT &&
        tenant == event.tenant

/**
 * Gives [entry], an occurrence of a repeating event, and every later occurrence of its series [schedule]. Answers the id
 * of the series that holds them afterwards. [over] is what [EditCalendarEntry.reschedule] takes.
 */
suspend fun EditCalendarEntry.rescheduleFollowing(
    entry: CalendarEntry,
    schedule: CalendarSchedule,
    over: CalendarSchedule? = null,
): RepositoryResult<String> = when {
    !entry.isRepeatingEvent || !entry.isMovable -> RepositoryResult.Failure(FailureKind.REJECTED)
    schedule == entry.schedule -> RepositoryResult.Content(entry.seriesId.orEmpty())
    else -> repository.rescheduleFollowing(entry, schedule, over)
}

/** Makes [write] of [task]: by the command of [event] when it says so, else on the task itself. */
suspend fun EditCalendarEntry.setStatus(
    task: CalendarEntry,
    event: CalendarEntry?,
    write: TaskStatusWrite,
): RepositoryResult<Unit> {
    val host = event?.takeIf { write.byCommand }
    val done = write.status == CalendarEntry.STATUS_DONE
    // A task is marked done also in an event nobody can edit; only the event's kind and tenant matter there.
    val fits = task.isEditable && task.kind == CalendarEntryKind.TASK && when {
        host == null -> true
        done -> host.kind == CalendarEntryKind.EVENT && task.tenant == host.tenant
        else -> task.canSitIn(host)
    }
    return when {
        !fits -> refused(false)
        host != null && done -> repository.completeTaskInEvent(task, host, write.over)
        host != null -> repository.skipTaskInEvent(task, host, write.over)
        write.status == CalendarEntry.STATUS_WONT_DO -> repository.skipTask(task, write.over)
        else -> repository.setTaskDone(task, done, write.over)
    }
}

/**
 * What a write that changes nothing answers: no error for an editable entry (a move to where it already is, a change
 * that only applies elsewhere), a refusal for one that cannot be edited.
 */
private fun refused(editable: Boolean): RepositoryResult<Unit> =
    if (editable) RepositoryResult.Content(Unit) else RepositoryResult.Failure(FailureKind.REJECTED)

/** What creating a new item came to: the item, or a form the checks refused before the server was asked. */
sealed interface NewCalendarItemOutcome {
    data class Created(val itemId: String) : NewCalendarItemOutcome

    /** No title, a kind that is neither an event nor a task, or an option out of its range. */
    data object BreaksRules : NewCalendarItemOutcome
}

/**
 * Creates a new event or task after the checks that need no server: a title and a schedule that fits its kind. The
 * calendar is told of it at once, unless it is a task given to others than [me].
 */
class CreateCalendarItem(
    private val repository: CalendarRepository,
    private val changes: CalendarChanges? = null,
    private val me: () -> String? = { null },
) {
    suspend operator fun invoke(draft: NewCalendarItem): RepositoryResult<NewCalendarItemOutcome> {
        val kindFits = draft.kind == CalendarEntryKind.EVENT || draft.kind == CalendarEntryKind.TASK
        val title = singleLineTitle(draft.title)
        if (!kindFits || title.isEmpty() || !draft.optionsFit()) {
            return RepositoryResult.Content(NewCalendarItemOutcome.BreaksRules)
        }
        val trimmed = draft.copy(
            title = title,
            place = draft.place?.trim()?.ifEmpty { null },
            notes = draft.notes?.trim()?.ifEmpty { null },
            url = draft.url?.trim()?.ifEmpty { null },
        )
        return when (val created = repository.create(trimmed)) {
            is RepositoryResult.Failure -> created
            is RepositoryResult.Content -> {
                if (trimmed.kind != CalendarEntryKind.TASK || !isForOthersOnly(trimmed.assignees, me())) {
                    changes?.created(trimmed.asEntry(created.value, repository.firstOccurrenceOf(trimmed)))
                }
                RepositoryResult.Content(NewCalendarItemOutcome.Created(created.value))
            }
        }
    }
}

/**
 * The entry the new item [id] made of this draft is, as the timeline shows it: a repeating event by its first
 * occurrence, which its tenant counts by the day [firstOccurrence], a task open. An event without a calendar is on the
 * default one, which the draft does not name.
 */
internal fun NewCalendarItem.asEntry(id: String, firstOccurrence: CalendarDay = schedule.date): CalendarEntry {
    val repeats = kind == CalendarEntryKind.EVENT && repeat != CalendarRepeat.NEVER
    return CalendarEntry(
        id = id,
        kind = kind,
        title = title,
        calendarId = calendarId,
        date = schedule.date,
        endDate = schedule.endDate,
        timeFrom = schedule.timeFrom,
        timeTo = schedule.timeTo,
        effectiveTo = schedule.timeTo ?: schedule.timeFrom,
        allDay = schedule.allDay,
        status = CalendarEntry.STATUS_OPEN.takeIf { kind == CalendarEntryKind.TASK },
        place = place,
        readOnly = false,
        version = null,
        tenant = tenant,
        seriesId = id.takeIf { repeats },
        occurrenceDate = firstOccurrence.takeIf { repeats },
        alertMinutes = alertMinutes,
        travelMinutes = travelMinutes,
        projectColor = projectColor,
    )
}

/** An entry created without a calendar named is on the one the server puts it on: the default, or that of tasks. */
fun CalendarEntry.onCalendarOf(calendars: List<CalendarInfo>): CalendarEntry {
    if (calendarId != null) return this
    val calendar = when (kind) {
        CalendarEntryKind.TASK -> calendars.firstOrNull { it.systemKey == SYSTEM_TASKS }
        CalendarEntryKind.EVENT,
        CalendarEntryKind.BIRTHDAY,
        CalendarEntryKind.HOLIDAY,
        CalendarEntryKind.SLEEP,
        CalendarEntryKind.TRACE,
        -> calendars.firstOrNull { it.isDefault }
    }
    return copy(calendarId = calendar?.id)
}

/**
 * An alert and a travel time are an event's, within the server's ranges, and a task has neither; the repeat is one the
 * kind can have.
 */
private fun NewCalendarItem.optionsFit(): Boolean {
    val alertFits = alertMinutes == null || alertMinutes in 0..NewCalendarItem.MAX_ALERT_MINUTES
    val travelFits = travelMinutes == null || travelMinutes in NewCalendarItem.TRAVEL_MINUTES
    val optionsFit = if (kind == CalendarEntryKind.EVENT) {
        alertFits && travelFits
    } else {
        alertMinutes == null && travelMinutes == null
    }
    return optionsFit && repeat.fits(kind)
}

/**
 * The calendars and the rules for changing them: a name is never empty, only an own calendar or one of an internet
 * account is renamed (the account's only here, not at the provider), and only an account calendar goes back to the
 * provider's colour. A calendar of a space is only shown, hidden and muted, each for the member alone: it is neither
 * renamed, recoloured nor deleted, and none is added to a space.
 */
class EditCalendars(private val repository: CalendarCatalogRepository) {
    suspend fun edit(calendar: CalendarInfo, change: CalendarEdit): RepositoryResult<Unit> {
        val name = change.name?.trim()
        val renamable = calendar.kind == CalendarKind.OWN || calendar.kind == CalendarKind.ACCOUNT
        val renamesWrongly = name != null && (name.isEmpty() || !renamable)
        val resetsWrongly = change.useRemoteColor && calendar.kind != CalendarKind.ACCOUNT
        val sharedWrongly = calendar.tenant != Tenant.Personal &&
            (change.name != null || change.color != null || change.useRemoteColor)
        return if (renamesWrongly || resetsWrongly || sharedWrongly) {
            RepositoryResult.Failure(FailureKind.REJECTED)
        } else {
            repository.edit(calendar, change.copy(name = name))
        }
    }

    suspend fun create(name: String, color: String): RepositoryResult<String> =
        if (name.isBlank()) RepositoryResult.Failure(FailureKind.REJECTED) else repository.create(name.trim(), color)

    /** Only an own calendar that is not the default one can be deleted; an account calendar goes with its account. */
    suspend fun delete(calendar: CalendarInfo): RepositoryResult<Unit> =
        if (calendar.kind == CalendarKind.OWN && !calendar.isDefault && calendar.tenant == Tenant.Personal) {
            repository.delete(calendar.id)
        } else {
            RepositoryResult.Failure(FailureKind.REJECTED)
        }
}

/** Answers an invitation with the answers that fit it. */
class AnswerInvitation(private val repository: InvitationRepository) {
    suspend operator fun invoke(
        invitation: CalendarInvitation,
        answer: InvitationAnswer,
    ): RepositoryResult<Unit> =
        if (invitation.needsAnswer && answer.fits(invitation.kind)) {
            repository.respond(invitation.id, answer)
        } else {
            RepositoryResult.Failure(FailureKind.REJECTED)
        }
}
