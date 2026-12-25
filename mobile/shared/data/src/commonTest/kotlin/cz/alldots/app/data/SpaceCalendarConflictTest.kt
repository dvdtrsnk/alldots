package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.ChangeKind
import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SeriesPlace
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

/**
 * What becomes of a drag in the calendar and of a change of a repeating event when another member changed the event since
 * its person saw it.
 */
class SpaceCalendarConflictTest : SpaceConflictFixture() {
    @Test fun `a time another member gave stays when an older drag in the calendar is sent`() = runTest {
        val device = offlineDrag(entry(CalendarEntryKind.TASK, ClockTime(9 * 60))) { edit("timeFrom" to "15:00") }

        assertEquals("2026-11-23" to "15:00", server.text("date") to server.text("timeFrom"))
        assertEquals(listed, device.refused())
    }

    @Test fun `a time another member gave stays when the device never read what it drags`() = runTest {
        val entry = entry(CalendarEntryKind.TASK, ClockTime(9 * 60))
        val device = offlineDrag(entry, before = {}) { edit("timeFrom" to "15:00") }

        assertEquals("2026-11-23" to "15:00", server.text("date") to server.text("timeFrom"))
        assertEquals(listed, device.refused())
    }

    @Test fun `a drag of a task only the timeline holds is sent when another property was changed`() = runTest {
        val entry = entry(CalendarEntryKind.TASK, ClockTime(9 * 60))
        val device = offlineDrag(entry, before = { timeline() }) { edit("description" to "Eva's") }

        assertEquals("2026-11-24" to "Eva's", server.text("date") to server.text("description"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a drag is sent when another member changed another property`() = runTest {
        val device = offlineDrag(entry(CalendarEntryKind.TASK, ClockTime(9 * 60))) { edit("description" to "Eva's") }

        assertEquals("2026-11-24" to "Eva's", server.text("date") to server.text("description"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a drag of an event that stores its times in a zone of its own is no conflict`() = runTest {
        server.values["timeZone"] = JsonPrimitive("America/New_York")
        val device = offlineDrag(entry(CalendarEntryKind.EVENT, ClockTime(14 * 60))) { edit("description" to "Eva's") }

        assertEquals("2026-11-24" to "Eva's", server.text("date") to server.text("description"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a drag of an event with a zone of its own is no conflict with itself after a lost answer`() =
        runTest {
            server.values["timeZone"] = JsonPrimitive("America/New_York")
            val device = Device(this)
            device.schema()
            device.read()
            server.loseNextAnswer = true
            val entry = entry(CalendarEntryKind.EVENT, ClockTime(14 * 60))
            val moved = CalendarSchedule(CalendarDay(2026, 11, 24), null, ClockTime(14 * 60), null)
            assertIs<RepositoryResult.Content<Unit>>(device.calendar.reschedule(entry, moved))
            device.reconnect()

            assertEquals("2026-11-24" to "09:00", server.text("date") to server.text("timeFrom"))
            assertTrue(device.refused().isEmpty())
        }

    @Test fun `an occurrence another member stored and changed stays when an older drag of it is sent`() = runTest {
        val device = offlineDrag(occurrence()) {
            occurrenceStored = true
            edit("timeFrom" to "15:00")
        }

        assertEquals("2026-11-23" to "15:00", server.text("date") to server.text("timeFrom"))
        assertEquals(listed, device.refused())
    }

    @Test fun `an occurrence nobody stored is stored and moved`() = runTest {
        val device = offlineDrag(occurrence()) { }

        assertEquals("2026-11-24", server.text("date"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a title another member gave a series stays when the later occurrences get an older one`() = runTest {
        val device = followingTitle {
            editSeries("name" to "Eva's")
        }

        assertEquals("Eva's" to "Mine", server.seriesText("name") to server.text("name"))
        assertEquals(listed, device.refused())
    }

    @Test fun `a refused title of the later occurrences that is sent again is written to the series`() = runTest {
        val device = followingTitle {
            editSeries("name" to "Eva's")
        }
        assertEquals(listed, device.refused())

        device.sendRefusedAgain()

        assertEquals("Mine", server.seriesText("name"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `the later occurrences get a title chosen on one that had its own`() = runTest {
        server.values["name"] = JsonPrimitive("Own title")
        val device = followingTitle { }

        assertEquals("Mine" to "Mine", server.seriesText("name") to server.text("name"))
        assertTrue(device.refused().isEmpty())
    }

    /** Changes the series from its first occurrence on, which is not stored, after [meanwhile] happened. */
    private suspend fun TestScope.followingUnstored(meanwhile: SpaceItemServer.() -> Unit): Device =
        Device(this).also { device ->
            val sheet = device.series().copy(
                id = "series-1@2026-11-23",
                series = SeriesPlace("series-1", "2026-11-23"),
            )
            server.meanwhile()
            device.changeFollowing(sheet, ItemChange.Title("Mine"))
            device.reconnect()
        }

    @Test fun `a title another member gave a series stays when it is changed from its first occurrence on`() = runTest {
        val device = followingUnstored { editSeries("name" to "Eva's") }

        assertEquals("Eva's", server.seriesText("name"))
        assertEquals(listed, device.refused())
    }

    @Test fun `a series nobody changed gets the title from its first occurrence on`() = runTest {
        val device = followingUnstored { }

        assertEquals("Mine", server.seriesText("name"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a title another member gave the stored occurrence stays and the later ones get theirs`() = runTest {
        val device = followingTitle(before = { series() }) { edit("name" to "Eva's") }

        assertEquals("Mine" to "Eva's", server.seriesText("name") to server.text("name"))
        assertEquals(listed, device.refused())
    }

    @Test fun `the undo of a title of the later occurrences keeps one another member gave since`() = runTest {
        val device = followingTitle { }
        server.editSeries("name" to "Eva's")
        device.changeFollowing(device.occurrence(), ItemChange.Title("Plan"), over = ItemChange.Title("Mine"))
        device.reconnect()

        assertEquals("Eva's" to "Plan", server.seriesText("name") to server.text("name"))
        assertEquals(listed, device.refused())
    }

    /** Drags [entry] with the later occurrences to the next day at ten o'clock, after [meanwhile] happened. */
    private suspend fun Device.dragFollowing(entry: CalendarEntry, meanwhile: SpaceItemServer.() -> Unit) {
        server.meanwhile()
        val moved = CalendarSchedule(CalendarDay(2026, 11, 24), null, ClockTime(10 * 60), null)
        assertIs<RepositoryResult.Content<String>>(calendar.rescheduleFollowing(entry, moved))
        reconnect()
    }

    @Test fun `a time another member gave a series stays when its later occurrences are dragged`() = runTest {
        val device = Device(this)
        device.dragFollowing(occurrence()) { editSeries("timeFrom" to "15:00") }

        assertEquals("2026-11-24" to "15:00", server.seriesText("date") to server.seriesText("timeFrom"))
        assertEquals(listed, device.refused())
    }

    @Test fun `the later occurrences of a series nobody changed are dragged`() = runTest {
        val device = Device(this)
        device.dragFollowing(occurrence()) { }

        assertEquals("2026-11-24" to "10:00", server.seriesText("date") to server.seriesText("timeFrom"))
        assertTrue(device.refused().isEmpty())
    }

    /** The stored occurrence of the series, which has a time of its own. */
    private fun storedOccurrence() = entry(CalendarEntryKind.EVENT, ClockTime(14 * 60)).copy(
        seriesId = "series-1",
        occurrenceDate = CalendarDay(2026, 11, 23),
    )

    @Test fun `the later occurrences of a series that ends on its own day are dragged`() = runTest {
        server.series["endDate"] = JsonPrimitive("2026-11-23")
        val device = Device(this)
        device.series()
        device.dragFollowing(storedOccurrence()) { }

        assertEquals("10:00", server.seriesText("timeFrom"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `an occurrence with a time of its own is dragged with the later ones of a series the device kept`() =
        runTest {
            val device = Device(this)
            device.series()
            device.dragFollowing(storedOccurrence()) { }

            assertEquals("10:00", server.seriesText("timeFrom"))
            assertTrue(device.refused().isEmpty())
        }

    @Test fun `a time given to a series stays when an occurrence with its own time is dragged with the later ones`() =
        runTest {
            val device = Device(this)
            device.series()
            device.dragFollowing(storedOccurrence()) { editSeries("timeFrom" to "15:00") }

            assertEquals("15:00", server.seriesText("timeFrom"))
            assertEquals(listed, device.refused())
        }

    @Test fun `a stored occurrence moved and made longer with the later ones is written`() = runTest {
        server.becomeOccurrence()
        server.edit("endDate" to "2026-11-24")
        val device = Device(this)
        device.series()
        val moved = Schedule("2026-11-25", "10:00", null, endDate = "2026-11-28")
        device.changeFollowing(device.occurrence(), ItemChange.Reschedule(moved))
        device.reconnect()

        val held = listOf("date", "endDate", "timeFrom")
        assertEquals(listOf("2026-11-25", "2026-11-28", "10:00"), held.map(server::text))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `an end another member gave a series stays when an older one is sent`() = runTest {
        server.becomeOccurrence()
        server.repeatSeries()
        val device = Device(this)
        val sheet = device.occurrence()
        server.editSeries("recurrenceEnd" to "2026-12-31")
        device.answerTo(sheet, ItemChange.SeriesEnd("2026-12-01"))
        device.reconnect()

        assertEquals("2026-12-31", server.seriesText("recurrenceEnd"))
        assertEquals(listed, device.refused())
    }

    @Test fun `a series ends on the chosen day when another member changed something else`() = runTest {
        server.becomeOccurrence()
        server.repeatSeries()
        val device = Device(this)
        val sheet = device.occurrence()
        server.editSeries("name" to "Eva's")
        // The sheet shows the new end already and says which one it replaces.
        val end = ItemChange.SeriesEnd("2026-12-01")
        device.answerTo(sheet.copy(seriesEnd = end.date), end, over = ItemChange.SeriesEnd(null))
        device.reconnect()

        assertEquals("2026-12-01" to "Eva's", server.seriesText("recurrenceEnd") to server.seriesText("name"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `an occurrence stored just now is dragged again before the timeline is read`() = runTest {
        val device = offlineDrag(occurrence()) { }
        val shown = occurrence().copy(id = CONFLICT_ITEM, readOnly = false, version = QUEUED_AT)
        val next = CalendarSchedule(CalendarDay(2026, 11, 25), null, ClockTime(9 * 60), null)
        assertIs<RepositoryResult.Content<Unit>>(
            device.calendar.reschedule(shown.copy(date = CalendarDay(2026, 11, 24)), next),
        )
        device.reconnect()

        assertEquals("2026-11-25", server.text("date"))
        assertTrue(device.refused().isEmpty())
    }

    /** Chooses another project for an occurrence of a series of [kind] that is not stored yet. */
    private suspend fun TestScope.storedByItsProject(kind: ItemKind) {
        val device = Device(this)
        val sheet = device.read().copy(id = "series-1@2026-11-23", kind = kind)
        device.answerTo(sheet, ItemChange.Project("p2"))
        device.reconnect()

        assertEquals("p2", server.project)
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a task occurrence stored by the choice of its project takes it over that of its series`() = runTest {
        storedByItsProject(ItemKind.TASK)
    }

    @Test fun `an event occurrence stored by the choice of its project takes it over that of its series`() = runTest {
        storedByItsProject(ItemKind.EVENT)
    }

    private fun task() = entry(CalendarEntryKind.TASK, ClockTime(9 * 60)).copy(status = "notDone")

    private fun event() = entry(CalendarEntryKind.EVENT, ClockTime(9 * 60)).copy(id = CONFLICT_EVENT)

    private suspend fun Device.tickInEvent() {
        assertIs<RepositoryResult.Content<Unit>>(calendar.completeTaskInEvent(task(), event(), over = "notDone"))
    }

    private suspend fun Device.skipInEvent(over: String = "notDone") {
        assertIs<RepositoryResult.Content<Unit>>(calendar.skipTaskInEvent(task(), event(), over))
    }

    private suspend fun Device.tickThenSkip() {
        assertIs<RepositoryResult.Content<Unit>>(calendar.setTaskDone(task(), done = true))
        assertIs<RepositoryResult.Content<Unit>>(calendar.skipTask(task()))
    }

    /** Makes [writes] without a connection, lets [meanwhile] happen, and reconnects. */
    private suspend fun TestScope.offlineTicks(
        meanwhile: SpaceItemServer.() -> Unit,
        inSpace: Boolean = true,
        writes: suspend Device.() -> Unit,
    ): Device = Device(this, inSpace).also { device ->
        device.schema()
        device.read()
        device.disconnect()
        device.writes()
        server.meanwhile()
        device.reconnect()
    }

    private fun theirs(mine: String, theirs: String) = listOf(Triple("Status", mine as String?, theirs as String?))

    /** Makes [writes] while another member [set] the status, which stays and is listed beside [mine]. */
    private suspend fun TestScope.refusedTick(
        set: String,
        mine: String,
        theirs: String,
        kind: ChangeKind = ChangeKind.OTHER,
        writes: suspend Device.() -> Unit,
    ) {
        val device = offlineTicks({ edit("status" to set) }, writes = writes)

        assertEquals(set, server.text("status"))
        // A command is listed as another change, as a relation is.
        assertEquals(listOf(kind to FailureKind.REJECTED), device.refused())
        assertEquals(theirs(mine, theirs), device.refusedValues())
    }

    @Test fun `a tick in an event leaves the wont do another member set`() = runTest {
        refusedTick("wontDo", "Done", "Won't do") { tickInEvent() }
    }

    @Test fun `a skip in an event leaves the done another member set`() = runTest {
        refusedTick("done", "Won't do", "Done") { skipInEvent() }
    }

    @Test fun `a tick then a skip in an event leave the done another member set`() = runTest {
        refusedTick("done", "Won't do", "Done") {
            tickInEvent()
            skipInEvent()
        }
    }

    @Test fun `a tick then a skip on the own row leave the done another member set`() = runTest {
        refusedTick("done", "Won't do", "Done", ChangeKind.CHANGED) { tickThenSkip() }
    }

    @Test fun `a tick then a skip of a day nobody stored leave the done of the one who stored it`() = runTest {
        val device = Device(this)
        device.schema()
        device.disconnect()
        val day = task().copy(
            id = "series-1@2026-11-23",
            readOnly = true,
            version = null,
            seriesId = "series-1",
            occurrenceDate = CalendarDay(2026, 11, 23),
        )
        assertIs<RepositoryResult.Content<Unit>>(device.calendar.setTaskDone(day, done = true))
        val made = device.layer.queued().writes.first().newId.orEmpty()
        val shown = day.copy(id = made, readOnly = false, version = QUEUED_AT)
        assertIs<RepositoryResult.Content<Unit>>(device.calendar.skipTask(shown))
        server.occurrenceStored = true
        server.edit("status" to "done")
        device.reconnect()

        assertEquals("done", server.text("status"))
        assertEquals(listed, device.refused())
        assertEquals(theirs("Won't do", "Done"), device.refusedValues())
    }

    @Test fun `a tick in an event is written over a done another property or the nightly run`() = runTest {
        listOf("status" to "done", "description" to "Eva's", "status" to "missed").forEach { change ->
            val space = SpaceCalendarConflictTest()
            space.runWritten(this, change, "done") { it.tickInEvent() }
        }
    }

    @Test fun `a tick then a skip are written when nobody else set the status`() = runTest {
        listOf("name" to "Plan", "description" to "Eva's").forEach { change ->
            val inEvent = SpaceCalendarConflictTest()
            inEvent.runWritten(this, change, "wontDo") {
                it.tickInEvent()
                it.skipInEvent()
            }
            val own = SpaceCalendarConflictTest()
            own.runWritten(this, change, "wontDo") { it.tickThenSkip() }
        }
    }

    private suspend fun runWritten(
        scope: TestScope,
        change: Pair<String, String>,
        status: String,
        writes: suspend SpaceCalendarConflictTest.(Device) -> Unit,
    ) {
        val device = scope.offlineTicks({ edit(change) }) { writes(this@SpaceCalendarConflictTest, this) }

        assertEquals(status, server.text("status"), "$change")
        assertTrue(device.refused().isEmpty(), "$change")
    }

    @Test fun `a refused tick in an event that is sent again is written`() = runTest {
        val device = offlineTicks({ edit("status" to "wontDo") }) { tickInEvent() }

        device.sendRefusedAgain()

        assertEquals("done", server.text("status"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a status changed in the sheet behind an own command is written`() = runTest {
        val device = Device(this)
        device.schema()
        val sheet = device.read()
        device.tickInEvent()
        device.change(sheet, ItemChange.WontDo)
        device.reconnect()

        assertEquals("wontDo", server.text("status"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a tick or a skip over a status the server no longer holds is refused`() = runTest {
        data class Case(val over: String, val set: String, val refused: Boolean, val skip: Boolean)
        listOf(
            Case("notDone", "notDone", refused = false, skip = false),
            Case("notDone", "wontDo", refused = true, skip = false),
            Case("notDone", "done", refused = true, skip = true),
            Case("done", "done", refused = false, skip = true),
        ).forEach { case ->
            val space = SpaceCalendarConflictTest()
            space.runOver(this, case.over, case.set, case.refused, case.skip)
        }
    }

    private suspend fun runOver(scope: TestScope, over: String, set: String, refused: Boolean, skip: Boolean) {
        val device = scope.offlineTicks({ edit("status" to set) }) {
            val sent = if (skip) calendar.skipTask(task(), over) else calendar.setTaskDone(task(), true, over)
            assertIs<RepositoryResult.Content<Unit>>(sent)
        }
        val written = if (skip) "wontDo" else "done"

        assertEquals(if (refused) set else written, server.text("status"), "$over $set")
        assertEquals(if (refused) listed else emptyList(), device.refused(), "$over $set")
    }

    @Test fun `the command of the personal tenant is sent and kept as it was`() = runTest {
        val device = offlineTicks({ }, inSpace = false) {
            assertIs<RepositoryResult.Content<Unit>>(calendar.completeTaskInEvent(task(), event()))
            val kept = layer.queued().writes.single()
            assertEquals(listOf(null, null, emptyMap<String, Any>()), listOf(kept.body, kept.before, kept.over))
        }

        assertEquals("", server.bodies.single())
        assertEquals("done", server.text("status"))
        assertTrue(device.refused().isEmpty())
    }
}
