package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CalendarCancellationImpact
import cz.alldots.app.domain.CalendarCatalogRepository
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEdit
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarInfo
import cz.alldots.app.domain.CalendarInvitation
import cz.alldots.app.domain.CalendarKind
import cz.alldots.app.domain.CalendarRepository
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.CalendarTimeline
import cz.alldots.app.domain.CalendarWindow
import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.InvitationAnswer
import cz.alldots.app.domain.InvitationKind
import cz.alldots.app.domain.InvitationRepository
import cz.alldots.app.domain.InvitationStatus
import cz.alldots.app.domain.NewCalendarItem
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SleepNightEntry
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent

val DAY_ZERO = CalendarDay(2026, 10, 16)

fun schedule(from: String?, to: String?, day: CalendarDay = DAY_ZERO, endDay: CalendarDay? = null) =
    CalendarSchedule(day, endDay, from?.let { ClockTime.parse(it) }, to?.let { ClockTime.parse(it) })

fun entry(
    id: String,
    kind: CalendarEntryKind = CalendarEntryKind.EVENT,
    schedule: CalendarSchedule = schedule("10:00", "11:00"),
    calendarId: String? = "work",
    readOnly: Boolean = false,
    status: String? = null,
    seriesId: String? = null,
    projectColor: String? = null,
    tenant: Tenant = Tenant.Personal,
    memberReadOnly: Boolean = false,
) = CalendarEntry(
    id = id,
    kind = kind,
    title = "Title $id",
    calendarId = calendarId,
    date = schedule.date,
    endDate = schedule.endDate,
    timeFrom = schedule.timeFrom,
    timeTo = schedule.timeTo,
    effectiveTo = schedule.timeTo,
    allDay = schedule.timeFrom == null,
    status = status,
    place = null,
    readOnly = readOnly,
    version = "v-$id",
    seriesId = seriesId,
    occurrenceDate = schedule.date.takeIf { seriesId != null },
    projectColor = projectColor,
    tenant = tenant,
    memberReadOnly = memberReadOnly,
)

fun sleepEntry(
    night: CalendarDay,
    bed: String = "23:00",
    wake: String = "06:45",
    prep: String? = "${night}T22:30:00+02:00",
) = CalendarEntry(
    id = "sleep:$night",
    kind = CalendarEntryKind.SLEEP,
    title = "",
    calendarId = null,
    date = night,
    endDate = null,
    timeFrom = null,
    timeTo = null,
    effectiveTo = null,
    allDay = false,
    status = null,
    place = null,
    readOnly = false,
    version = null,
    sleep = SleepNightEntry(
        night,
        ClockTime.parse(bed)!!,
        ClockTime.parse(wake)!!,
        alarm = true,
        changed = false,
        prepReminderAt = prep,
    ),
)

fun calendarInfo(
    id: String,
    color: String = "#007AFF",
    hidden: Boolean = false,
    kind: CalendarKind = CalendarKind.OWN,
    systemKey: String? = null,
    isDefault: Boolean = false,
    tenant: Tenant = Tenant.Personal,
    spaceName: String? = null,
) = CalendarInfo(
    id, "Calendar $id", color, true, hidden, isDefault, kind, systemKey, "v-$id",
    tenant = tenant, spaceName = spaceName,
)

/** A calendar of the internet account [accountId] with the provider's name and colour, unless [color] was set here. */
fun accountCalendar(
    id: String,
    accountId: String?,
    readOnly: Boolean = false,
    color: String? = null,
) = calendarInfo(id, color ?: "#0B8043", kind = CalendarKind.ACCOUNT).copy(
    name = "Remote $id",
    accountId = accountId,
    readOnly = readOnly,
    remoteName = "Remote $id",
    remoteColor = "#0B8043",
    usesRemoteColor = color == null,
)

fun window(
    entries: List<CalendarEntry>,
    calendars: List<CalendarInfo> = listOf(calendarInfo("work")),
    pending: Int = 0,
    unavailableSpaces: List<String> = emptyList(),
): CalendarWindow {
    val timeline = CalendarTimeline("Europe/Prague", DAY_ZERO, 13 * 60 + 24, DAY_ZERO, DAY_ZERO, entries)
    return CalendarWindow(timeline, calendars, pending, unavailableSpaces)
}

/** A scripted calendar repository: every call is recorded and answers what the test set. */
class FakeCalendarRepository(val changes: CalendarChanges = CalendarChanges()) : CalendarRepository {
    val calls = mutableListOf<String>()
    var ranges = mutableListOf<Pair<CalendarDay, CalendarDay>>()
    var onWindow: suspend (CalendarDay, CalendarDay) -> RepositoryResult<CalendarWindow> =
        { _, _ -> RepositoryResult.Content(window(emptyList())) }
    var writeResult: RepositoryResult<Unit> = RepositoryResult.Content(Unit)
    /** Answers taken one by one before [writeResult]. */
    val writeResults = ArrayDeque<RepositoryResult<Unit>>()
    var lastSchedule: CalendarSchedule? = null
    var lastRescheduled: CalendarEntry? = null
    var lastDraft: NewCalendarItem? = null
    /** The name of each write of a task and the entry it was given. */
    val taskWrites = mutableListOf<Pair<String, CalendarEntry>>()
    /** Each write of a task's status, as [calls] names it, with what it was said to be made over. */
    val statusWrites = mutableListOf<Pair<String, String?>>()
    /** The series a move of the later occurrences answers; `null` answers the moved entry's own series. */
    var splitSeriesId: String? = null

    /** When set, every write waits for it before it answers. */
    var writeGate: CompletableDeferred<Unit>? = null

    override suspend fun window(from: CalendarDay, to: CalendarDay): RepositoryResult<CalendarWindow> {
        heldBack()?.let { return it }
        calls += "window"
        ranges += from to to
        return onWindow(from, to)
    }

    /** What the last move was said to be made over, `null` for where the entry was read. */
    var lastOver: CalendarSchedule? = null

    override suspend fun reschedule(
        entry: CalendarEntry,
        schedule: CalendarSchedule,
        over: CalendarSchedule?,
    ): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "reschedule ${entry.id}"
        lastSchedule = schedule
        lastRescheduled = entry
        lastOver = over
        return write()
    }

    override suspend fun setTaskDone(entry: CalendarEntry, done: Boolean, over: String?): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "done ${entry.id} $done"
        taskWrites += "done $done" to entry
        statusWrites += "done ${entry.id} $done" to over
        return write()
    }

    override suspend fun skipTask(entry: CalendarEntry, over: String?): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "skip ${entry.id}"
        taskWrites += "skip" to entry
        statusWrites += "skip ${entry.id}" to over
        return write()
    }

    override suspend fun skipTaskInEvent(
        task: CalendarEntry,
        event: CalendarEntry,
        over: String?,
    ): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "skip ${task.id} in ${event.id}"
        taskWrites += "skip" to task
        statusWrites += "skip ${task.id} in ${event.id}" to over
        return write()
    }

    override suspend fun pullTaskOutOfEvents(task: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "pull ${task.id} to ${schedule.date}"
        taskWrites += "pull" to task
        return write()
    }

    override suspend fun putTaskInEvent(task: CalendarEntry, event: CalendarEntry): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "host ${task.id} ${event.id}"
        taskWrites += "host" to task
        return write()
    }

    override suspend fun completeTaskInEvent(
        task: CalendarEntry,
        event: CalendarEntry,
        over: String?,
    ): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "complete ${task.id} in ${event.id}"
        taskWrites += "complete" to task
        statusWrites += "complete ${task.id} in ${event.id}" to over
        return write()
    }

    override suspend fun duplicate(entry: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<String> {
        heldBack()?.let { return it }
        calls += "duplicate ${entry.id}"
        lastSchedule = schedule
        return when (val result = write()) {
            is RepositoryResult.Content -> RepositoryResult.Content("copy")
            is RepositoryResult.Failure -> result
        }
    }

    override suspend fun delete(entry: CalendarEntry): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "delete ${entry.id}"
        return write()
    }

    override suspend fun deleteFollowing(entry: CalendarEntry): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "delete following ${entry.id}"
        return write()
    }

    override suspend fun rescheduleFollowing(
        entry: CalendarEntry,
        schedule: CalendarSchedule,
        over: CalendarSchedule?,
    ): RepositoryResult<String> {
        heldBack()?.let { return it }
        calls += "reschedule following ${entry.id}"
        lastSchedule = schedule
        lastRescheduled = entry
        lastOver = over
        return when (val written = write()) {
            is RepositoryResult.Content -> RepositoryResult.Content(splitSeriesId ?: entry.seriesId.orEmpty())
            is RepositoryResult.Failure -> written
        }
    }

    override suspend fun create(draft: NewCalendarItem): RepositoryResult<String> {
        heldBack()?.let { return it }
        lastDraft = draft
        calls += "create ${draft.kind} ${draft.title} ${draft.schedule.date} ${draft.schedule.timeFrom} " +
            "${draft.schedule.timeTo} ${draft.place} ${draft.calendarId}"
        return when (val result = write()) {
            is RepositoryResult.Content -> RepositoryResult.Content("new1")
            is RepositoryResult.Failure -> result
        }
    }

    private suspend fun write(): RepositoryResult<Unit> {
        writeGate?.await()
        val answer = writeResults.removeFirstOrNull() ?: writeResult
        if (answer is RepositoryResult.Content) changes.changed()
        return answer
    }
}

class FakeCatalogRepository(val changes: CalendarChanges = CalendarChanges()) : CalendarCatalogRepository {
    val calls = mutableListOf<String>()
    var calendars = listOf(
        calendarInfo("personal", isDefault = true),
        calendarInfo("work"),
        calendarInfo("tasks", kind = CalendarKind.SYSTEM, systemKey = "tasks"),
        calendarInfo("feed", kind = CalendarKind.SUBSCRIPTION),
    )
    var listResult: RepositoryResult<List<CalendarInfo>>? = null
    var writeResult: RepositoryResult<Unit> = RepositoryResult.Content(Unit)
    var impact: RepositoryResult<CalendarCancellationImpact> =
        RepositoryResult.Content(CalendarCancellationImpact(3, 2, 1))
    /** The lasting ids of calendars added without a connection. */
    val lasting = mutableMapOf<String, String>()
    /** When set, the answer of what a deletion cancels waits for it. */
    var impactGate: CompletableDeferred<Unit>? = null
    /** When set, every write waits for it before it answers. */
    var writeGate: CompletableDeferred<Unit>? = null
    /** When set, a list read takes its answer at once and returns it only after the gate opens. */
    var readGate: CompletableDeferred<Unit>? = null
    /** When set, runs after a write announced its change and before it answers, as a real repository may suspend. */
    var afterChange: (suspend () -> Unit)? = null

    override suspend fun calendars(): RepositoryResult<List<CalendarInfo>> {
        heldBack()?.let { return it }
        calls += "list"
        val answer = listResult ?: RepositoryResult.Content(calendars)
        readGate?.await()
        return answer
    }

    override suspend fun edit(calendar: CalendarInfo, change: CalendarEdit): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "edit ${calendar.id} ${change.name} ${change.color} ${change.notify} ${change.hidden}" +
            if (change.useRemoteColor) " remoteColor" else ""
        return write()
    }

    override suspend fun create(name: String, color: String): RepositoryResult<String> {
        heldBack()?.let { return it }
        calls += "create $name $color"
        return when (val result = write()) {
            is RepositoryResult.Content -> {
                calendars = calendars + calendarInfo("new-cal", color)
                RepositoryResult.Content("new-cal")
            }
            is RepositoryResult.Failure -> result
        }
    }

    override suspend fun cancellationImpact(calendarId: String): RepositoryResult<CalendarCancellationImpact> {
        heldBack()?.let { return it }
        calls += "impact $calendarId"
        impactGate?.await()
        return impact
    }

    override suspend fun lastingId(id: String): String = lasting[id] ?: id

    override suspend fun delete(calendarId: String): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "delete $calendarId"
        return write()
    }

    private suspend fun write(): RepositoryResult<Unit> {
        writeGate?.await()
        if (writeResult is RepositoryResult.Content) changes.changed()
        afterChange?.invoke()
        return writeResult
    }
}

class FakeInvitationRepository(val changes: CalendarChanges = CalendarChanges()) : InvitationRepository {
    val calls = mutableListOf<String>()
    var items = listOf(
        invitation("i1"),
        invitation("i2", kind = InvitationKind.SHARED_CALENDAR_NOTICE),
        invitation("i3", status = InvitationStatus.ACCEPTED),
    )
    var listResult: RepositoryResult<List<CalendarInvitation>>? = null
    var respondResult: RepositoryResult<Unit> = RepositoryResult.Content(Unit)
    /** When set, an answer waits for it before it answers. */
    var respondGate: CompletableDeferred<Unit>? = null

    override suspend fun invitations(): RepositoryResult<List<CalendarInvitation>> {
        heldBack()?.let { return it }
        calls += "list"
        return listResult ?: RepositoryResult.Content(items)
    }

    override suspend fun respond(invitationId: String, answer: InvitationAnswer): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "respond $invitationId $answer"
        respondGate?.await()
        val answered = respondResult
        if (answered is RepositoryResult.Content) {
            items = items.map { if (it.id == invitationId) it.copy(status = answer.status()) else it }
            changes.changed()
        }
        return answered
    }
}

private fun InvitationAnswer.status(): InvitationStatus = when (this) {
    InvitationAnswer.ACCEPT -> InvitationStatus.ACCEPTED
    InvitationAnswer.TENTATIVE -> InvitationStatus.TENTATIVE
    InvitationAnswer.DECLINE -> InvitationStatus.DECLINED
    InvitationAnswer.ACKNOWLEDGE -> InvitationStatus.ACKNOWLEDGED
}

fun invitation(
    id: String,
    kind: InvitationKind = InvitationKind.INVITE,
    status: InvitationStatus = InvitationStatus.PENDING,
) = CalendarInvitation(
    id, kind, status, "Title $id", "2026-10-22T11:00:00.000Z", "2026-10-22T12:00:00.000Z", "Europe/Prague", false,
    "Office", "Petr", "petr@example.com",
)

val unavailable = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

fun CalendarViewModel.item(id: String): CalendarItem = state.value.days.flatMap { it.items }.first { it.id == id }

fun CalendarViewModel.day(date: String): CalendarDayState = state.value.days.first { it.date == date }

fun TestScope.effectsOf(vm: CalendarViewModel): List<CalendarEffect> {
    val received = mutableListOf<CalendarEffect>()
    backgroundScope.launch { vm.effects.collect { received += it } }
    return received
}

@OptIn(ExperimentalCoroutinesApi::class)
fun TestScope.act(vm: CalendarViewModel, action: CalendarAction) {
    vm.onAction(action)
    runCurrent()
}
