package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val DAY = CalendarDay(2026, 10, 16)

internal fun entry(
    id: String = "e1",
    kind: CalendarEntryKind = CalendarEntryKind.EVENT,
    calendarId: String? = "work",
    schedule: CalendarSchedule = CalendarSchedule(DAY, null, ClockTime(600), ClockTime(660)),
    readOnly: Boolean = false,
    seriesId: String? = null,
    status: String? = null,
    occurrenceDate: CalendarDay? = null,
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
    version = "4",
    seriesId = seriesId,
    occurrenceDate = occurrenceDate,
)

internal fun calendar(
    id: String,
    hidden: Boolean = false,
    kind: CalendarKind = CalendarKind.OWN,
    isDefault: Boolean = false,
) =
    CalendarInfo(id, "Calendar $id", "#007AFF", true, hidden, isDefault, kind, null, "2026-10-16T08:00:00.000Z")

/** Records the writes it is asked for and answers a scripted window. */
internal class RecordingCalendarRepository(
    private val window: CalendarWindow? = null,
    private val createAnswer: RepositoryResult<String> = RepositoryResult.Content("new"),
) : CalendarRepository {
    val calls = mutableListOf<String>()

    /** Where each move was said to be made from, `null` for where its entry is. */
    val movedOver = mutableListOf<CalendarSchedule?>()
    var lastRange: Pair<CalendarDay, CalendarDay>? = null

    /** The event a task cannot be put into, as the server would refuse it. */
    var refusedHost: String? = null

    /** Whether pulling a task out of its events fails, as when the server is unreachable. */
    var pullFails = false

    val ranges = mutableListOf<Pair<CalendarDay, CalendarDay>>()

    override suspend fun window(from: CalendarDay, to: CalendarDay): RepositoryResult<CalendarWindow> {
        lastRange = from to to
        ranges += from to to
        calls += "window"
        return window?.let { RepositoryResult.Content(it) } ?: RepositoryResult.Failure(FailureKind.UNAVAILABLE)
    }

    override suspend fun reschedule(
        entry: CalendarEntry,
        schedule: CalendarSchedule,
        over: CalendarSchedule?,
    ): RepositoryResult<Unit> {
        calls += "reschedule ${entry.id}"
        movedOver += over
        return RepositoryResult.Content(Unit)
    }

    override suspend fun setTaskDone(entry: CalendarEntry, done: Boolean, over: String?): RepositoryResult<Unit> {
        calls += "done ${entry.id} $done"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun skipTask(entry: CalendarEntry, over: String?): RepositoryResult<Unit> {
        calls += "skip ${entry.id}"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun skipTaskInEvent(
        task: CalendarEntry,
        event: CalendarEntry,
        over: String?,
    ): RepositoryResult<Unit> {
        calls += "skip ${task.id} in ${event.id}"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun pullTaskOutOfEvents(task: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> {
        calls += "pull ${task.id} to ${schedule.date}"
        return if (pullFails) RepositoryResult.Failure(FailureKind.UNAVAILABLE) else RepositoryResult.Content(Unit)
    }

    override suspend fun setTraceDayTime(trace: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<Unit> {
        calls += "trace ${trace.id} ${schedule.timeFrom}"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun putTaskInEvent(task: CalendarEntry, event: CalendarEntry): RepositoryResult<Unit> {
        calls += "host ${task.id} ${event.id}"
        val refused = event.id == refusedHost
        return if (refused) RepositoryResult.Failure(FailureKind.REJECTED) else RepositoryResult.Content(Unit)
    }

    override suspend fun completeTaskInEvent(
        task: CalendarEntry,
        event: CalendarEntry,
        over: String?,
    ): RepositoryResult<Unit> {
        calls += "complete ${task.id} in ${event.id}"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun duplicate(entry: CalendarEntry, schedule: CalendarSchedule): RepositoryResult<String> {
        calls += "duplicate ${entry.id}"
        return RepositoryResult.Content("copy")
    }

    override suspend fun delete(entry: CalendarEntry): RepositoryResult<Unit> {
        calls += "delete ${entry.id}"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun deleteFollowing(entry: CalendarEntry): RepositoryResult<Unit> {
        calls += "delete following ${entry.id}"
        return RepositoryResult.Content(Unit)
    }

    override suspend fun rescheduleFollowing(
        entry: CalendarEntry,
        schedule: CalendarSchedule,
        over: CalendarSchedule?,
    ): RepositoryResult<String> {
        calls += "reschedule following ${entry.id} ${schedule.date} ${schedule.timeFrom}"
        movedOver += over
        return RepositoryResult.Content("split")
    }

    override suspend fun create(draft: NewCalendarItem): RepositoryResult<String> {
        calls += "create ${draft.title}|${draft.place}|${draft.submissionKey}"
        return createAnswer
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class CalendarUseCasesTest {
    private fun timeline(vararg entries: CalendarEntry) =
        CalendarTimeline("Europe/Prague", DAY, 800, DAY, DAY, entries.toList())

    @Test fun `the window leaves out the entries of hidden calendars`() = runTest {
        val window = CalendarWindow(
            timeline(entry("a", calendarId = "work"), entry("b", calendarId = "family"), entry("c", calendarId = null)),
            listOf(calendar("work", hidden = true), calendar("family")),
            2,
        )
        val result = LoadCalendarWindow(RecordingCalendarRepository(window))(DAY, DAY)
        assertIs<RepositoryResult.Content<CalendarWindow>>(result)
        assertEquals(listOf("b", "c"), result.value.timeline.entries.map { it.id })
        assertEquals(2, result.value.pendingInvitations)
    }

    @Test fun `a calendar hidden in one tenant hides the entries of that tenant's calendar only`() = runTest {
        val family = Tenant.Space("family")
        val team = Tenant.Space("team")
        val window = CalendarWindow(
            timeline(
                entry("own", calendarId = "shared"),
                entry("family", calendarId = "shared").copy(tenant = family),
                entry("team", calendarId = "shared").copy(tenant = team),
            ),
            listOf(
                calendar("shared"),
                calendar("shared", hidden = true).copy(tenant = family),
                calendar("shared").copy(tenant = team),
            ),
            0,
        )

        val result = LoadCalendarWindow(RecordingCalendarRepository(window))(DAY, DAY)

        assertIs<RepositoryResult.Content<CalendarWindow>>(result)
        assertEquals(listOf("own", "team"), result.value.timeline.entries.map { it.id })
    }

    @Test fun `a hidden system calendar of a space does not hide the personal sleep and traces`() = runTest {
        val sleepNight = entry("s", kind = CalendarEntryKind.SLEEP, calendarId = null)
        val window = CalendarWindow(
            timeline(sleepNight),
            listOf(
                calendar("c-sleep", hidden = true, kind = CalendarKind.SYSTEM)
                    .copy(systemKey = "sleep", tenant = Tenant.Space("x")),
            ),
            0,
        )

        val result = LoadCalendarWindow(RecordingCalendarRepository(window))(DAY, DAY)

        assertIs<RepositoryResult.Content<CalendarWindow>>(result)
        assertEquals(listOf("s"), result.value.timeline.entries.map { it.id })
    }

    @Test fun `the birthdays of every tenant follow the personal birthdays calendar alone`() = runTest {
        val family = Tenant.Space("family")
        fun birthdays(id: String, tenant: Tenant, hidden: Boolean) =
            calendar(id, hidden, CalendarKind.SYSTEM).copy(systemKey = "birthdays", tenant = tenant)
        listOf(
            Triple(true, false, listOf("dinner")),
            Triple(false, true, listOf("own", "theirs", "dinner")),
        ).forEach { (ownHidden, spaceHidden, shown) ->
            val window = CalendarWindow(
                timeline(
                    entry("own", kind = CalendarEntryKind.BIRTHDAY, calendarId = "b"),
                    entry("theirs", kind = CalendarEntryKind.BIRTHDAY, calendarId = null).copy(tenant = family),
                    entry("dinner", calendarId = null).copy(tenant = family),
                ),
                listOf(
                    birthdays("b", Tenant.Personal, ownHidden),
                    birthdays("fb", family, spaceHidden),
                ),
                0,
            )

            val result = LoadCalendarWindow(RecordingCalendarRepository(window))(DAY, DAY)

            assertIs<RepositoryResult.Content<CalendarWindow>>(result)
            assertEquals(shown, result.value.timeline.entries.map { it.id })
        }
    }

    @Test fun `an entry of a space the member can only read is not editable`() {
        val reading = entry("a").copy(tenant = Tenant.Space("x"), memberReadOnly = true)

        assertEquals(false, reading.isEditable)
        assertEquals(true, reading.copy(memberReadOnly = false).isEditable)
    }

    @Test fun `the agenda lists the days of pages that arrive out of order by date`() {
        val later = entry("later", schedule = CalendarSchedule(DAY.plusDays(2), null, null, null))
        val sooner = entry("sooner", schedule = CalendarSchedule(DAY, null, ClockTime(600), null))

        assertEquals(listOf(DAY, DAY.plusDays(2)), listOf(later, sooner).agendaDays().map { it.first })
    }

    @Test fun `hiding the sleep and tasks calendars hides the entries that follow them`() = runTest {
        val sleepNight = entry("s", kind = CalendarEntryKind.SLEEP, calendarId = null)
        val trace = entry("tr", kind = CalendarEntryKind.TRACE, calendarId = null)
        val kept = entry("k", calendarId = null)
        val calendars = listOf(
            calendar("c-sleep", hidden = true, kind = CalendarKind.SYSTEM).copy(systemKey = "sleep"),
            calendar("c-tasks", hidden = false, kind = CalendarKind.SYSTEM).copy(systemKey = "tasks"),
        )
        val window = CalendarWindow(timeline(sleepNight, trace, kept), calendars, 0)
        val result = LoadCalendarWindow(RecordingCalendarRepository(window))(DAY, DAY)
        assertEquals(
            listOf("tr", "k"),
            assertIs<RepositoryResult.Content<CalendarWindow>>(result).value.timeline.entries.map {
                it.id
            }
        )
        val tasksHidden = window.copy(calendars = listOf(calendars[1].copy(hidden = true)))
        val second = LoadCalendarWindow(RecordingCalendarRepository(tasksHidden))(DAY, DAY)
        assertEquals(
            listOf("s", "k"),
            assertIs<RepositoryResult.Content<CalendarWindow>>(second).value.timeline.entries.map {
                it.id
            }
        )
    }

    @Test fun `the hidden tasks calendar hides the tasks of spaces too`() = runTest {
        val family = Tenant.Space("s1")
        val calendars = listOf(
            calendar("c-tasks", hidden = true, kind = CalendarKind.SYSTEM).copy(systemKey = "tasks"),
        )
        val window = CalendarWindow(
            timeline(
                entry("shared-task", kind = CalendarEntryKind.TASK, calendarId = null).copy(tenant = family),
                entry("shared-event", calendarId = null).copy(tenant = family),
            ),
            calendars,
            0,
        )

        val shown = LoadCalendarWindow(RecordingCalendarRepository(window))(DAY, DAY)

        assertEquals(
            listOf("shared-event"),
            assertIs<RepositoryResult.Content<CalendarWindow>>(shown).value.timeline.entries.map { it.id },
        )
    }

    @Test fun `an entry created without a calendar is put on the default one or on that of tasks`() {
        val tasks = calendar("t").copy(systemKey = "tasks")
        val default = calendar("d", isDefault = true)
        val calendars = listOf(tasks, default)
        val cases = listOf(
            Triple(entry(kind = CalendarEntryKind.EVENT, calendarId = null), calendars, "d"),
            Triple(entry(kind = CalendarEntryKind.TASK, calendarId = null), calendars, "t"),
            Triple(entry(kind = CalendarEntryKind.EVENT, calendarId = "work"), calendars, "work"),
        )
        for ((created, known, expected) in cases) {
            assertEquals(expected, created.onCalendarOf(known).calendarId, created.kind.name)
        }
        assertEquals(null, entry(calendarId = null).onCalendarOf(emptyList()).calendarId)
    }

    @Test fun `a range longer than the server serves is refused without a request`() = runTest {
        val repository = RecordingCalendarRepository()
        val result = LoadCalendarWindow(repository)(DAY, DAY.plusDays(CALENDAR_MAX_WINDOW_DAYS))
        assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), result)
        val backwards = LoadCalendarWindow(repository)(DAY, DAY.plusDays(-1))
        assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), backwards)
        assertTrue(repository.calls.isEmpty())
    }

    @Test fun `a window of the longest allowed range is requested`() = runTest {
        val repository = RecordingCalendarRepository(CalendarWindow(timeline(), emptyList(), 0))
        LoadCalendarWindow(repository)(DAY, DAY.plusDays(CALENDAR_MAX_WINDOW_DAYS - 1))
        assertEquals(DAY to DAY.plusDays(CALENDAR_MAX_WINDOW_DAYS - 1), repository.lastRange)
    }

    @Test fun `a failing window passes its failure on`() = runTest {
        val result = LoadCalendarWindow(RecordingCalendarRepository())(DAY, DAY)
        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), result)
    }

    @Test fun `only stored events and tasks and series occurrences can be edited`() {
        assertTrue(entry().isEditable)
        assertTrue(entry(kind = CalendarEntryKind.TASK).isEditable)
        assertTrue(entry(readOnly = true, seriesId = "s").isEditable)
        assertEquals(false, entry(readOnly = true).isEditable)
        assertEquals(false, entry(kind = CalendarEntryKind.HOLIDAY).isEditable)
        assertEquals(false, entry(kind = CalendarEntryKind.SLEEP).isEditable)
    }

    @Test fun `a move is written and an unchanged schedule is not`() = runTest {
        val repository = RecordingCalendarRepository()
        val edit = EditCalendarEntry(repository)
        val moved = entry().schedule.copy(timeFrom = ClockTime(700), timeTo = ClockTime(760))
        assertEquals(RepositoryResult.Content(Unit), edit.reschedule(entry(), moved))
        assertEquals(RepositoryResult.Content(Unit), edit.reschedule(entry(), entry().schedule))
        assertEquals(listOf("reschedule e1"), repository.calls)
    }

    @Test fun `a read only entry is refused every write`() = runTest {
        val repository = RecordingCalendarRepository()
        val edit = EditCalendarEntry(repository)
        val fixed = entry(readOnly = true)
        val refused = RepositoryResult.Failure(FailureKind.REJECTED)
        assertEquals(refused, edit.reschedule(fixed, fixed.schedule.copy(timeFrom = ClockTime(1))))
        assertEquals(refused, edit.delete(fixed))
        assertEquals(refused, edit.duplicate(fixed, fixed.schedule))
        assertTrue(repository.calls.isEmpty())
    }

    @Test fun `only a task can be done and it flips`() = runTest {
        val repository = RecordingCalendarRepository()
        val edit = EditCalendarEntry(repository)
        edit.toggleDone(entry(id = "t", kind = CalendarEntryKind.TASK))
        edit.toggleDone(entry(id = "u", kind = CalendarEntryKind.TASK, status = "done"))
        assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), edit.toggleDone(entry()))
        assertEquals(listOf("done t true", "done u false"), repository.calls)
    }

    @Test fun `only a task can be skipped and a skipped task opens again`() = runTest {
        val repository = RecordingCalendarRepository()
        val edit = EditCalendarEntry(repository)
        edit.skip(entry(id = "t", kind = CalendarEntryKind.TASK))
        assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), edit.skip(entry()))
        assertEquals(
            RepositoryResult.Failure(FailureKind.REJECTED),
            edit.skip(entry(id = "r", kind = CalendarEntryKind.TASK, readOnly = true)),
        )
        edit.toggleDone(entry(id = "w", kind = CalendarEntryKind.TASK, status = "wontDo"))
        assertEquals(listOf("skip t", "done w false"), repository.calls)
    }

    @Test fun `a trace changes only the time of its own day and is neither deleted nor copied`() = runTest {
        val repository = RecordingCalendarRepository()
        val edit = EditCalendarEntry(repository)
        val trace = entry(id = "trace:t:2026-10-16", kind = CalendarEntryKind.TRACE)
        val later = trace.schedule.copy(timeFrom = ClockTime(9 * 60))
        edit.reschedule(trace, later)
        // Another day is no change of a trace: the day is the chain's, not the trace's.
        edit.reschedule(trace, later.copy(date = CalendarDay(2026, 10, 17)))
        edit.delete(trace)
        edit.duplicate(trace, later)
        assertEquals(listOf("trace trace:t:2026-10-16 09:00"), repository.calls)
    }

    @Test fun `a task is skipped in an event and pulled out of its events and only a task is`() = runTest {
        val repository = RecordingCalendarRepository()
        val edit = EditCalendarEntry(repository)
        val task = entry(id = "t", kind = CalendarEntryKind.TASK)
        val schedule = task.schedule
        edit.skipInEvent(task, entry(id = "ev"))
        edit.pullOutOfEvents(task, schedule)
        assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), edit.skipInEvent(entry(), entry(id = "ev")))
        assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), edit.pullOutOfEvents(entry(), schedule))
        assertEquals(listOf("skip t in ev", "pull t to ${schedule.date}"), repository.calls)
    }

    @Test fun `a task moved to another event leaves its events and goes back to them when the move is refused`() =
        runTest {
            val repository = RecordingCalendarRepository()
            val edit = EditCalendarEntry(repository)
            val task = entry(id = "t", kind = CalendarEntryKind.TASK)
            val former = listOf(entry(id = "e1"), entry(id = "e2"))

            assertEquals(RepositoryResult.Content(Unit), edit.moveToEvent(task, entry(id = "target"), former))
            assertEquals(listOf("pull t to ${task.schedule.date}", "host t target"), repository.calls)

            repository.calls.clear()
            repository.refusedHost = "target"
            assertEquals(
                RepositoryResult.Failure(FailureKind.REJECTED),
                edit.moveToEvent(task, entry(id = "target"), former),
            )
            assertEquals(
                listOf("pull t to ${task.schedule.date}", "host t target", "host t e1", "host t e2"),
                repository.calls,
            )
        }

    @Test fun `the status a tap wants follows the one the person saw`() {
        val cases = listOf(
            Triple("notDone", false, "done"),
            Triple("missed", false, "done"),
            Triple(null, false, "done"),
            Triple("done", false, "notDone"),
            Triple("wontDo", false, "notDone"),
            Triple("notDone", true, "wontDo"),
            Triple("done", true, "wontDo"),
        )
        cases.forEach { (seen, skip, wanted) -> assertEquals(wanted, wantedTaskStatus(seen, skip), "$seen $skip") }
    }

    @Test fun `a status is written only where the task holds another and names what was seen`() {
        val task = entry(id = "t", kind = CalendarEntryKind.TASK).copy(status = "notDone")
        fun listing(state: EventTaskState) =
            entry(id = "ev").copy(tasks = listOf(EventTaskEntry("t", "t", state, null)))
        fun written(
            event: CalendarEntry?,
            wanted: String,
            saw: String,
            own: String? = null,
            status: String = "notDone"
        ) =
            taskStatusWrite(task.copy(status = status), event, wanted, saw, own)
                ?.let { Triple(it.status, it.over, it.byCommand) }

        assertNull(written(null, "done", "notDone", status = "done"))
        assertNull(written(listing(EventTaskState.DONE_ELSEWHERE), "notDone", "done"))
        assertNull(written(listing(EventTaskState.DONE_ELSEWHERE), "done", "notDone"))
        assertEquals(Triple("done", null, false), written(null, "done", "notDone", status = "missed"))
        assertEquals(Triple("done", "notDone", false), written(null, "done", "notDone", status = "wontDo"))
        assertEquals(Triple("done", "notDone", true), written(listing(EventTaskState.OPEN), "done", "notDone"))
        assertEquals(Triple("notDone", "done", false), written(listing(EventTaskState.OPEN), "notDone", "done", "done"))
    }

    @Test fun `a status goes by the command of the event only when the write says so`() = runTest {
        val repository = RecordingCalendarRepository()
        val edit = EditCalendarEntry(repository)
        val task = entry(id = "t", kind = CalendarEntryKind.TASK)
        val event = entry(id = "ev")
        val locked = event.copy(readOnly = true)
        val inSpace = event.copy(tenant = Tenant.Space("s1"))
        val done = RepositoryResult.Content(Unit)
        val refused = RepositoryResult.Failure(FailureKind.REJECTED)
        fun command(status: String) = TaskStatusWrite(status, "notDone", byCommand = true)

        assertEquals(done, edit.setStatus(task, locked, command("done")))
        assertEquals(refused, edit.setStatus(task, locked, command("wontDo")))
        assertEquals(refused, edit.setStatus(task, inSpace, command("done")))
        assertEquals(done, edit.setStatus(task, event, TaskStatusWrite("notDone", "done", byCommand = false)))
        assertEquals(listOf("complete t in ev", "done t false"), repository.calls)
    }

    @Test fun `a task that cannot leave its events is not put into another`() = runTest {
        val repository = RecordingCalendarRepository().apply { pullFails = true }
        val edit = EditCalendarEntry(repository)
        val task = entry(id = "t", kind = CalendarEntryKind.TASK)

        assertEquals(
            RepositoryResult.Failure(FailureKind.UNAVAILABLE),
            edit.moveToEvent(task, entry(id = "target"), listOf(entry(id = "e1"))),
        )
        assertEquals(listOf("pull t to ${task.schedule.date}"), repository.calls)
    }

    @Test fun `a task goes into an event and nothing else does`() = runTest {
        val repository = RecordingCalendarRepository()
        val edit = EditCalendarEntry(repository)
        val task = entry(id = "t", kind = CalendarEntryKind.TASK)
        assertEquals(RepositoryResult.Content(Unit), edit.putTaskInEvent(task, entry(id = "ev")))
        assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), edit.putTaskInEvent(entry(), entry(id = "ev")))
        assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), edit.putTaskInEvent(task, task))
        assertEquals(listOf("host t ev"), repository.calls)
    }

    @Test fun `a task and an event of different tenants are not put together`() = runTest {
        val repository = RecordingCalendarRepository()
        val edit = EditCalendarEntry(repository)
        val inSpace = entry(id = "ev").copy(tenant = Tenant.Space("s1"))
        val task = entry(id = "t", kind = CalendarEntryKind.TASK)
        val refused = RepositoryResult.Failure(FailureKind.REJECTED)

        assertEquals(refused, edit.putTaskInEvent(task, inSpace))
        assertEquals(refused, edit.skipInEvent(task, inSpace))
        assertEquals(refused, edit.moveToEvent(task, inSpace, listOf(entry(id = "e1"))))
        val listing = inSpace.copy(tasks = listOf(EventTaskEntry("t", "t", EventTaskState.OPEN, null)))
        assertEquals(refused, edit.toggleDoneInEvent(task, listing))
        assertTrue(repository.calls.isEmpty(), "${repository.calls}")

        val sameSpace = task.copy(tenant = Tenant.Space("s1"))
        assertEquals(RepositoryResult.Content(Unit), edit.putTaskInEvent(sameSpace, inSpace))
        assertEquals(listOf("host t ev"), repository.calls)
    }

    @Test fun `an event's task checkbox completes reopens done locks done elsewhere toggles one not listed`() =
        runTest {
            val repository = RecordingCalendarRepository()
            val edit = EditCalendarEntry(repository)
            val states = listOf(
                "open" to EventTaskState.OPEN,
                "missed" to EventTaskState.MISSED,
                "elsewhere" to EventTaskState.DONE_ELSEWHERE,
                "moved" to EventTaskState.MOVED,
                "done" to EventTaskState.DONE,
            )
            val listed = states.map { (id, state) -> EventTaskEntry(id, id, state, null) }
            val event = entry(id = "ev").copy(tasks = listed)
            for ((id, _) in states + ("other" to null)) {
                edit.toggleDoneInEvent(entry(id = id, kind = CalendarEntryKind.TASK), event)
            }
            assertEquals(
                RepositoryResult.Failure(FailureKind.REJECTED),
                edit.toggleDoneInEvent(entry(id = "open", kind = CalendarEntryKind.TASK, readOnly = true), event),
            )
            assertEquals(
                RepositoryResult.Failure(FailureKind.REJECTED),
                edit.toggleDoneInEvent(entry(id = "done", kind = CalendarEntryKind.TASK, readOnly = true), event),
            )
            assertEquals(
                listOf(
                    "complete open in ev",
                    "complete missed in ev",
                    "complete moved in ev",
                    "done done false",
                    "done other true",
                ),
                repository.calls,
            )
        }

    @Test fun `the agenda lists each day's entries without a time first and the rest by their start`() {
        val next = CalendarDay(2026, 10, 17)
        val late = entry(id = "late", schedule = CalendarSchedule(DAY, null, ClockTime(900), ClockTime(960)))
        val early = entry(id = "early", schedule = CalendarSchedule(DAY, null, ClockTime(480), ClockTime(540)))
        val allDay = entry(id = "allDay", schedule = CalendarSchedule(DAY, null, null, null))
        val tomorrow = entry(id = "tomorrow", schedule = CalendarSchedule(next, null, ClockTime(600), null))
        val days = listOf(late, tomorrow, early, allDay).agendaDays()
        assertEquals(listOf(DAY, next), days.map { it.first })
        assertEquals(listOf("allDay", "early", "late"), days.first().second.map { it.id })
    }

    @Test fun `a copy and a delete reach the repository for an editable entry`() = runTest {
        val repository = RecordingCalendarRepository()
        val edit = EditCalendarEntry(repository)
        assertEquals(RepositoryResult.Content("copy"), edit.duplicate(entry(), entry().schedule))
        assertEquals(RepositoryResult.Content(Unit), edit.delete(entry()))
        assertEquals(listOf("duplicate e1", "delete e1"), repository.calls)
    }

    @Test fun `the later occurrences are removed or moved only for an occurrence of a repeating event`() = runTest {
        data class Case(val name: String, val entry: CalendarEntry, val reaches: Boolean)
        val cases = listOf(
            Case("stored occurrence", entry(id = "s@d", seriesId = "s", occurrenceDate = DAY), reaches = true),
            Case(
                "occurrence not stored yet",
                entry(id = "s@d", seriesId = "s", occurrenceDate = DAY, readOnly = true),
                reaches = true,
            ),
            Case("event without a series", entry(id = "single"), reaches = false),
            Case("series without its rule day", entry(id = "s@d", seriesId = "s"), reaches = false),
            Case(
                "occurrence of a repeating task",
                entry(id = "t@d", kind = CalendarEntryKind.TASK, seriesId = "t", occurrenceDate = DAY),
                reaches = false,
            ),
            Case("read only event", entry(id = "feed", readOnly = true), reaches = false),
        )
        val moved = CalendarSchedule(DAY.plusDays(1), null, ClockTime(700), ClockTime(760))
        for (case in cases) {
            val repository = RecordingCalendarRepository()
            val edit = EditCalendarEntry(repository)
            val expected: RepositoryResult<Unit> =
                if (case.reaches) RepositoryResult.Content(Unit) else RepositoryResult.Failure(FailureKind.REJECTED)
            assertEquals(expected, edit.delete(case.entry, following = true), case.name)
            assertEquals(expected, edit.rescheduleFollowing(case.entry, moved).map { }, case.name)
            val written = listOf(
                "delete following ${case.entry.id}",
                "reschedule following ${case.entry.id} ${moved.date} ${moved.timeFrom}",
            )
            assertEquals(if (case.reaches) written else emptyList(), repository.calls, case.name)
        }
    }

    @Test fun `a move of one entry or of the later ones too names where the person moved it from`() = runTest {
        val repository = RecordingCalendarRepository()
        val edit = EditCalendarEntry(repository)
        val occurrence = entry(id = "s@d", seriesId = "s", occurrenceDate = DAY)
        val moved = CalendarSchedule(DAY.plusDays(1), null, ClockTime(700), ClockTime(760))
        for (from in listOf(null, CalendarSchedule(DAY.plusDays(2), null, ClockTime(600), null))) {
            repository.movedOver.clear()
            edit.reschedule(occurrence, moved, from)
            edit.rescheduleFollowing(occurrence, moved, from)
            assertEquals(listOf(from, from), repository.movedOver)
        }
    }

    @Test fun `moving the later occurrences to where they already are writes nothing and is no error`() = runTest {
        val repository = RecordingCalendarRepository()
        val occurrence = entry(id = "s@d", seriesId = "s", occurrenceDate = DAY)
        val result = EditCalendarEntry(repository).rescheduleFollowing(occurrence, occurrence.schedule)
        assertEquals(RepositoryResult.Content("s"), result)
        assertTrue(repository.calls.isEmpty())
    }

    @Test fun `a new item needs a title and an event or a task`() = runTest {
        val repository = RecordingCalendarRepository()
        val create = CreateCalendarItem(repository)
        val schedule = CalendarSchedule(DAY, null, null, null)
        val breaks = RepositoryResult.Content(NewCalendarItemOutcome.BreaksRules)
        assertEquals(breaks, create(NewCalendarItem(EVENT, "  ", schedule, null, null, submissionKey = "k1")))
        assertEquals(breaks, create(NewCalendarItem(HOLIDAY, "Day", schedule, null, null, submissionKey = "k2")))
        val task = NewCalendarItem(CalendarEntryKind.TASK, " Pay ", schedule, " ", null, submissionKey = "k3")
        assertEquals(RepositoryResult.Content(NewCalendarItemOutcome.Created("new")), create(task))
        assertEquals(listOf("create Pay|null|k3"), repository.calls)
    }

    @Test fun `a new item is shown in its project's colour before the next read`() = runTest {
        val changes = CalendarChanges()
        val shown = async(UnconfinedTestDispatcher(testScheduler)) { changes.created.first() }
        val draft = NewCalendarItem(
            EVENT, "Lunch", CalendarSchedule(DAY, null, null, null), null, null, submissionKey = "k",
            projectId = "house", projectColor = "#FF3B30",
        )

        CreateCalendarItem(RecordingCalendarRepository(), changes)(draft)

        assertEquals("#FF3B30", shown.await().projectColor)
    }

    @Test fun `a new item's title is created on one line`() = runTest {
        val repository = RecordingCalendarRepository()
        val schedule = CalendarSchedule(DAY, null, null, null)
        val draft = NewCalendarItem(EVENT, "Lunch\nwith Eva\n", schedule, null, null, submissionKey = "k")
        CreateCalendarItem(repository)(draft)
        assertEquals(listOf("create Lunch with Eva|null|k"), repository.calls)
    }

    @Test fun `a refusal by the server stays a failure and is not a form that breaks the rules`() = runTest {
        val repository = RecordingCalendarRepository(createAnswer = RepositoryResult.Failure(FailureKind.REJECTED))
        val schedule = CalendarSchedule(DAY, null, null, null)
        val draft = NewCalendarItem(EVENT, "Lunch", schedule, null, "cal-w", submissionKey = "k")
        assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), CreateCalendarItem(repository)(draft))
    }
}

private val EVENT = CalendarEntryKind.EVENT
private val HOLIDAY = CalendarEntryKind.HOLIDAY
