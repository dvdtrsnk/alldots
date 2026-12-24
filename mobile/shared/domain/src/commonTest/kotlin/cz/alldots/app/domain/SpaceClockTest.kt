package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import kotlinx.coroutines.test.runTest
import kotlinx.datetime.Instant
import kotlinx.datetime.TimeZone
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertSame

private const val LONDON = "Europe/London"
private const val PRAGUE = "Europe/Prague"

private fun day(text: String): CalendarDay = checkNotNull(CalendarDay.parse(text))

/** Reads `date from[-to[ (last day)]]`, such as `2026-12-21 23:30-00:30 (2026-12-22)`. */
private fun scheduleOf(text: String): CalendarSchedule {
    val parts = text.split(' ')
    val times = parts.getOrNull(1)?.split('-').orEmpty()
    return CalendarSchedule(
        date = day(parts[0]),
        endDate = parts.getOrNull(2)?.let { day(it.trim('(', ')')) },
        timeFrom = times.getOrNull(0)?.let(ClockTime::parse),
        timeTo = times.getOrNull(1)?.let(ClockTime::parse),
    )
}

private fun clock(space: String = LONDON, person: String = PRAGUE): SpaceClock =
    assertIs<RepositoryResult.Content<SpaceClock>>(SpaceClock.of(space, person)).value

private fun draft(schedule: String, repeat: CalendarRepeat, repeatEnd: String? = null) = NewCalendarItem(
    CalendarEntryKind.EVENT,
    "Dinner",
    scheduleOf(schedule),
    null,
    null,
    repeat = repeat,
    submissionKey = "k",
    repeatEnd = repeatEnd?.let(::day),
)

class SpaceClockTest {
    @Test fun `an event's times keep their instants and an end at midnight closes the day before it`() {
        listOf(
            // Winter and summer: both zones shift on the same night.
            "2026-12-21 15:00-16:00" to "2026-12-21 16:00-17:00",
            "2026-07-21 15:00-16:00" to "2026-07-21 16:00-17:00",
            // Over midnight here only, there only, and in both.
            "2026-12-21 22:30-23:30" to "2026-12-21 23:30-00:30 (2026-12-22)",
            "2026-12-21 23:30-00:30 (2026-12-22)" to "2026-12-22 00:30-01:30",
            "2026-12-21 22:30-00:30 (2026-12-22)" to "2026-12-21 23:30-01:30 (2026-12-22)",
            "2026-12-21 23:30-23:45" to "2026-12-22 00:30-00:45",
            // An end at midnight, here and there.
            "2026-12-21 22:00-23:00" to "2026-12-21 23:00-24:00",
            "2026-12-21 22:00-24:00" to "2026-12-21 23:00-01:00 (2026-12-22)",
            "2026-12-21 22:00-23:00 (2026-12-23)" to "2026-12-21 23:00-24:00 (2026-12-23)",
            // Without an end time the last day moves with the start.
            "2026-12-21 15:00" to "2026-12-21 16:00",
            "2026-12-21 23:30" to "2026-12-22 00:30",
        ).forEach { (stored, shown) ->
            assertEquals(
                scheduleOf(shown),
                scheduleOf(stored).inZone(CalendarEntryKind.EVENT, TimeZone.of(LONDON), TimeZone.of(PRAGUE)),
                stored,
            )
            assertEquals(scheduleOf(stored), clock().stored(scheduleOf(shown), CalendarEntryKind.EVENT), shown)
        }
        val open = CalendarSchedule(day("2026-12-21"), day("2026-12-22"), ClockTime(1410), null)
        assertEquals(
            CalendarSchedule(day("2026-12-22"), day("2026-12-23"), ClockTime(30), null),
            open.inZone(CalendarEntryKind.EVENT, TimeZone.of(LONDON), TimeZone.of(PRAGUE)),
        )
    }

    @Test fun `the hours between two zones are those of the day`() {
        listOf(
            // New York changes to summer time three weeks before Prague.
            "2026-03-02 15:00-19:00" to "2026-03-02 21:00-01:00 (2026-03-03)",
            "2026-03-16 15:00-19:00" to "2026-03-16 20:00-24:00",
            "2026-04-06 15:00-19:00" to "2026-04-06 21:00-01:00 (2026-04-07)",
            // Prague skips the hour from 02:00 while the event runs.
            "2026-03-28 20:30-21:30" to "2026-03-29 01:30-03:30",
        ).forEach { (stored, shown) ->
            assertEquals(
                scheduleOf(shown),
                scheduleOf(stored).inZone(
                    CalendarEntryKind.EVENT, TimeZone.of("America/New_York"), TimeZone.of(PRAGUE),
                ),
                stored,
            )
        }
    }

    @Test fun `a task and a trace are cut at the end of the day they start on`() {
        listOf(CalendarEntryKind.TASK, CalendarEntryKind.TRACE).forEach { kind ->
            listOf(
                "2026-12-21 22:30-23:30" to "2026-12-21 23:30-24:00",
                "2026-12-21 22:00-23:00" to "2026-12-21 23:00-24:00",
                "2026-12-21 23:30-23:45" to "2026-12-22 00:30-00:45",
                "2026-12-21 23:30" to "2026-12-22 00:30",
            ).forEach { (stored, shown) ->
                assertEquals(
                    scheduleOf(shown),
                    scheduleOf(stored).inZone(kind, TimeZone.of(LONDON), TimeZone.of(PRAGUE)),
                    "$kind $stored",
                )
            }
        }
    }

    @Test fun `a schedule of the space is shown on the person's clock as an entry with it is`() {
        val stored = scheduleOf("2026-12-21 22:30-23:30")
        assertEquals(
            scheduleOf("2026-12-21 23:30-00:30 (2026-12-22)"),
            clock().shown(stored, CalendarEntryKind.EVENT),
        )
        assertEquals(scheduleOf("2026-12-21 23:30-24:00"), clock().shown(stored, CalendarEntryKind.TASK))
        assertEquals(stored, SpaceClock.Same.shown(stored, CalendarEntryKind.TASK))
    }

    @Test fun `an all-day schedule and a schedule between equal zones are unchanged`() {
        val allDay = CalendarSchedule(day("2026-12-21"), day("2026-12-23"), null, null)
        val timed = scheduleOf("2026-12-21 23:30-00:30 (2026-12-22)")
        val prague = TimeZone.of(PRAGUE)
        assertEquals(allDay, allDay.inZone(CalendarEntryKind.EVENT, TimeZone.of(LONDON), prague))
        assertEquals(timed, timed.inZone(CalendarEntryKind.EVENT, prague, prague))
    }

    @Test fun `an entry keeps its identities and the end it is drawn to follows its converted times`() {
        val stored = entry(
            schedule = scheduleOf("2026-12-21 23:30-23:45"),
            seriesId = "s",
            occurrenceDate = day("2026-12-21"),
        )
        val shown = clock().shown(stored)
        assertEquals(scheduleOf("2026-12-22 00:30-00:45"), shown.schedule)
        assertEquals(ClockTime(45), shown.effectiveTo)
        assertEquals(listOf("e1", "s", day("2026-12-21")), listOf(shown.id, shown.seriesId, shown.occurrenceDate))
        assertEquals(stored, clock().stored(shown))

        val openEnd = scheduleOf("2026-12-21 15:00")
        listOf(
            CalendarEntryKind.EVENT to ClockTime(23 * 60 + 59),
            CalendarEntryKind.TASK to ClockTime(15 * 60),
            CalendarEntryKind.TRACE to null,
        ).zip(listOf(ClockTime(23 * 60 + 59), ClockTime(16 * 60), null)).forEach { (server, expected) ->
            val (kind, effectiveTo) = server
            val converted = clock().shown(entry(kind = kind, schedule = openEnd).copy(effectiveTo = effectiveTo))
            assertEquals(ClockTime(16 * 60), converted.timeFrom, "$kind")
            assertEquals(expected, converted.effectiveTo, "$kind")
        }
    }

    @Test fun `the same clock leaves an entry as it is and an unknown zone has none`() {
        val same = clock(space = PRAGUE)
        val own = entry(schedule = scheduleOf("2026-12-21 15:00")).copy(effectiveTo = ClockTime(1439))
        assertEquals(false, same.differs)
        assertSame(own, same.shown(own))
        assertSame(own, same.stored(own))
        assertEquals(true, clock().differs)

        val unknown = RepositoryResult.Failure(FailureKind.INVALID_DATA)
        assertEquals(unknown, SpaceClock.of("Mars/Olympus", PRAGUE))
        assertEquals(unknown, SpaceClock.of(LONDON, "Mars/Olympus"))
    }

    @Test fun `a new item is stored on the space's clock and its last repetition moves with its start`() {
        val weekly = clock().stored(draft("2026-12-22 00:30-01:30", CalendarRepeat.WEEKLY, "2027-02-02"))
        assertEquals(scheduleOf("2026-12-21 23:30-00:30 (2026-12-22)"), weekly?.schedule)
        assertEquals(day("2027-02-01"), weekly?.repeatEnd)

        val afternoon = clock().stored(draft("2026-12-22 15:00-16:00", CalendarRepeat.WEEKLY, "2027-02-02"))
        assertEquals(scheduleOf("2026-12-22 14:00-15:00"), afternoon?.schedule)
        assertEquals(day("2027-02-02"), afternoon?.repeatEnd)
    }

    @Test fun `a repetition whose days the space's rule cannot name is refused only when the day moves`() {
        listOf(
            Triple("2026-12-22", CalendarRepeat.WEEKDAYS, false),
            Triple("2026-12-01", CalendarRepeat.MONTHLY, false),
            Triple("2026-12-30", CalendarRepeat.MONTHLY, false),
            Triple("2026-12-29", CalendarRepeat.MONTHLY, false),
            Triple("2027-03-01", CalendarRepeat.MONTHLY, false),
            Triple("2026-12-28", CalendarRepeat.MONTHLY, true),
            Triple("2027-03-01", CalendarRepeat.YEARLY, false),
            Triple("2028-03-01", CalendarRepeat.YEARLY, false),
            Triple("2028-02-29", CalendarRepeat.YEARLY, false),
            Triple("2027-02-28", CalendarRepeat.YEARLY, true),
            Triple("2027-02-01", CalendarRepeat.YEARLY, true),
            Triple("2026-12-22", CalendarRepeat.DAILY, true),
            Triple("2026-12-22", CalendarRepeat.NEVER, true),
        ).forEach { (chosen, repeat, atNight) ->
            val night = clock().stored(draft("$chosen 00:30-01:00", repeat))
            if (atNight) {
                assertEquals(day(chosen).plusDays(-1), night?.schedule?.date, "$repeat $chosen")
            } else {
                assertNull(night, "$repeat $chosen")
            }
            assertEquals(day(chosen), clock().stored(draft("$chosen 15:00-16:00", repeat))?.schedule?.date)
        }
    }

    @Test fun `the reminder of a space's event is at the instant its converted start names here`() {
        val space = Tenant.Space("s1")
        val stored = entry(schedule = scheduleOf("2026-12-21 15:00-16:00")).copy(tenant = space, alertMinutes = 0)
        val planned = PlanDeviceReminders(
            ReminderSources(
                zone = TimeZone.of(PRAGUE),
                entries = listOf(stored),
                mutedCalendars = emptySet(),
                eventsAndTasks = true,
                sleep = null,
                spaceZones = mapOf("s1" to TimeZone.of(LONDON)),
            ),
            Instant.parse("2026-12-21T00:00:00Z"),
        ).single()

        val personal = PlanDeviceReminders(
            ReminderSources(TimeZone.of(PRAGUE), listOf(clock().shown(stored)), emptySet(), true, null),
            Instant.parse("2026-12-21T00:00:00Z"),
        ).single()

        assertEquals(Instant.parse("2026-12-21T15:00:00Z"), planned.fireAt)
        assertEquals(planned.fireAt, personal.fireAt)
        assertEquals(planned.startsAt, personal.startsAt)
    }
}

/** The zones a calendar is asked by before it answered: the spaces list and the personal schema. */
class SpaceZonesTest {
    private val london = space("l", LONDON)
    private val prague = space("p", PRAGUE)
    private var listed: RepositoryResult<List<Space>> = RepositoryResult.Content(listOf(london, prague))
    private var schema: RepositoryResult<CollectionSchema> =
        RepositoryResult.Content(CollectionSchema("2026-12-21", emptyList(), PRAGUE))
    private var schemaReads = 0
    private val zones = SpaceZones({ listed }) {
        schemaReads += 1
        schema
    }

    private fun space(id: String, zone: String) = Space(id, SpaceRole.EDITOR, zone, id, "en")

    @Test fun `each space has the clock of its zone and the personal zone is read once and only for a space`() =
        runTest {
            assertEquals(emptyMap(), zones.clocksOf(emptyList()))
            assertEquals(0, schemaReads)

            val unknown = space("m", "Mars/Olympus")
            val clocks = zones.clocksOf(listOf(london, prague, unknown))
            assertEquals(
                listOf(true, false, null),
                listOf("l", "p", "m").map { (clocks[it] as? RepositoryResult.Content)?.value?.differs },
            )
            assertEquals(1, schemaReads)
        }

    @Test fun `without a personal zone no space has a clock`() = runTest {
        schema = RepositoryResult.Content(CollectionSchema("2026-12-21", emptyList()))
        assertEquals(
            mapOf<String, RepositoryResult<SpaceClock>>("p" to RepositoryResult.Failure(FailureKind.INVALID_DATA)),
            zones.clocksOf(listOf(prague)),
        )
        schema = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), zones.clockOf("p"))
    }

    @Test fun `a space is found by its id and one the person is not in has no clock`() = runTest {
        assertEquals(true, (zones.clockOf("l") as? RepositoryResult.Content)?.value?.differs)
        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), zones.clockOf("gone"))
        listed = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), zones.clockOf("l"))
    }

    @Test fun `a space's zone is foreign unless the personal one is known to be the same`() = runTest {
        assertEquals(RepositoryResult.Content(LONDON), zones.foreignZoneOf("l"))
        assertEquals(RepositoryResult.Content(null), zones.foreignZoneOf("p"))
        schema = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        assertEquals(RepositoryResult.Content(PRAGUE), zones.foreignZoneOf("p"))
        listed = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), zones.foreignZoneOf("l"))
    }
}
