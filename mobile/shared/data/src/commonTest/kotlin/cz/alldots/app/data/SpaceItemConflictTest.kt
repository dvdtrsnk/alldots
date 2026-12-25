package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.domain.ChangeKind
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.minutes

/**
 * What becomes of a change of an item when another member changed the item since its person saw it: of the same property
 * their value stays and the change is listed as refused, of another one both are written.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SpaceItemConflictTest : SpaceConflictFixture() {
    @Test fun `a title another member wrote stays and the older change of it is listed as refused`() = runTest {
        val device = offlineChange(ItemChange.Title("Mine")) { edit("name" to "Eva's") }

        assertEquals("Eva's", server.text("name"))
        assertEquals(listed, device.refused())
    }

    @Test fun `a title another member wrote stays also when the person was online all the time`() = runTest {
        val device = Device(this)
        val item = device.read()
        server.edit("name" to "Eva's")
        device.change(item, ItemChange.Title("Mine"))
        device.reconnect()

        assertEquals("Eva's", server.text("name"))
        assertEquals(listed, device.refused())
    }

    @Test fun `a time another member gave stays when the older move is sent`() = runTest {
        val moved = ItemChange.Reschedule(Schedule("2026-11-24", "09:00", null))
        val device = offlineChange(moved) { edit("timeFrom" to "15:00") }

        assertEquals("2026-11-23" to "15:00", server.text("date") to server.text("timeFrom"))
        assertEquals(listed, device.refused())
    }

    @Test fun `a refused change that the person sends again is written`() = runTest {
        val device = offlineChange(ItemChange.Title("Mine")) { edit("name" to "Eva's") }
        assertEquals(listed, device.refused())

        device.sendRefusedAgain()

        assertEquals("Mine", server.text("name"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a project another member picked stays and the older choice is listed as refused`() = runTest {
        val device = offlineChange(ItemChange.Project("p2")) { pickProject("p3") }

        assertEquals("p3", server.project)
        assertEquals(1, device.refused().size)
    }

    @Test fun `a repetition another member set stays and the older one is listed as refused`() = runTest {
        val device = offlineChange(ItemChange.Repeat(TaskRepeat.DAILY)) {
            repeat("weekly")
        }

        assertEquals("weekly", server.preset())
        assertEquals(1, device.refused().size)
    }

    @Test fun `a page title another member wrote stays and the older one is listed as refused`() = runTest {
        val device = Device(this)
        device.read()
        device.disconnect()
        assertIs<RepositoryResult.Content<Unit>>(device.pages.rename(CONFLICT_ITEM, "Mine"))
        server.edit("title" to "Eva's")
        device.reconnect()

        assertEquals("Eva's", server.text("title"))
        assertEquals(1, device.refused().size)
    }

    @Test fun `a repetition another member set stays also when the person is online`() = runTest {
        val device = Device(this)
        val item = device.read()
        server.repeat("weekly")
        val answer = async { device.answerTo(item, ItemChange.Repeat(TaskRepeat.DAILY)) }
        advanceTimeBy(1.minutes)

        assertEquals("weekly", server.preset())
        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(answer.await()).kind)
    }

    @Test fun `a page title another member wrote stays also when the person is online`() = runTest {
        val device = Device(this)
        device.read()
        server.edit("title" to "Eva's")
        val answer = async { device.pages.rename(CONFLICT_ITEM, "Mine") }
        advanceTimeBy(1.minutes)

        assertEquals("Eva's", server.text("title"))
        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(answer.await()).kind)
    }

    @Test fun `a repetition is written when another member changed another property`() = runTest {
        val device = Device(this)
        val item = device.read()
        server.edit("description" to "Eva's")
        val answer = async { device.answerTo(item, ItemChange.Repeat(TaskRepeat.DAILY)) }
        advanceTimeBy(1.minutes)

        assertIs<RepositoryResult.Content<WorkItem>>(answer.await())
        assertEquals("daily", server.preset())
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a day the server moved an overdue task to in the night is no other member's`() = runTest {
        server.values["date"] = JsonPrimitive("2026-11-22")
        val moved = ItemChange.Reschedule(Schedule("2026-11-25", "09:00", null))
        val device = offlineChange(moved) { edit("date" to "2026-11-23") }

        assertEquals("2026-11-25", server.text("date"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `an occurrence the server marked as missed in the night is still ticked`() = runTest {
        val device = offlineChange(ItemChange.Done(true)) { edit("status" to "missed") }

        assertEquals("done", server.text("status"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `the same value written by both is no conflict`() = runTest {
        val device = offlineChange(ItemChange.Title("Same")) { edit("name" to "Same") }

        assertEquals("Same", server.text("name"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `in the personal tenant the last writer wins as today`() = runTest {
        val device = offlineChange(ItemChange.Title("Mine"), inSpace = false) { edit("name" to "On the web") }

        assertEquals("Mine", server.text("name"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a change of an item that is gone is listed as refused`() = runTest {
        val device = offlineChange(ItemChange.Title("Mine")) { gone = true }

        assertEquals(listOf(ChangeKind.CHANGED to FailureKind.NOT_FOUND), device.refused())
    }

    @Test fun `a change of a person who can only read by now is listed as refused`() = runTest {
        val device = offlineChange(ItemChange.Title("Mine")) { role = "viewer" }

        assertEquals("Plan", server.text("name"))
        assertEquals(listed, device.refused())
    }

    @Test fun `an event another member moved from yesterday to today stays there`() = runTest {
        server.database = "db-event"
        server.values["date"] = JsonPrimitive("2026-11-22")
        val moved = ItemChange.Reschedule(Schedule("2026-11-25", "09:00", null))
        val device = offlineChange(moved) { edit("date" to "2026-11-23") }

        assertEquals("2026-11-23", server.text("date"))
        assertEquals(listed, device.refused())
    }

    @Test fun `of two members who each add an assignee the later one is listed as refused`() = runTest {
        server.assign("u1")
        val device = offlineChange(ItemChange.Assignees(listOf("u1", "u2"))) { assign("u1", "u3") }

        assertEquals(JsonArray(listOf(JsonPrimitive("u1"), JsonPrimitive("u3"))), server.values["assignees"])
        assertEquals(listed, device.refused())
    }

    @Test fun `the undo of a change that was itself refused does not replace the value that stayed`() = runTest {
        val device = offlineChange(ItemChange.Title("Mine")) { edit("name" to "Eva's") }

        device.answerTo(device.readAgain(), ItemChange.Title("Plan"), over = ItemChange.Title("Mine"))
        device.reconnect()

        assertEquals("Eva's", server.text("name"))
        assertEquals(listed + listed, device.refused())
    }

    @Test fun `the undo of a move is written although the server filled its end in`() = runTest {
        server.fillsEnd = true
        val device = Device(this)
        val move = ItemChange.Reschedule(Schedule("2026-11-24", "10:00", null))
        device.change(device.read(), move)
        runCurrent()
        assertEquals("23:00", server.text("timeTo"))

        device.change(device.readAgain(), ItemChange.Reschedule(Schedule("2026-11-23", "09:00", null)), over = move)
        device.reconnect()

        assertEquals("2026-11-23", server.text("date"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `the undo of a move whose end the server filled in stays off a time another member gave`() = runTest {
        server.fillsEnd = true
        val device = Device(this)
        val move = ItemChange.Reschedule(Schedule("2026-11-24", "10:00", null))
        device.change(device.read(), move)
        runCurrent()
        server.edit("timeFrom" to "15:00")

        device.change(device.readAgain(), ItemChange.Reschedule(Schedule("2026-11-23", "09:00", null)), over = move)
        device.reconnect()

        assertEquals("2026-11-24" to "15:00", server.text("date") to server.text("timeFrom"))
        assertEquals(listed, device.refused())
    }

    @Test fun `a project is written to a task without one that the device never read`() = runTest {
        server.project = null
        val device = Device(this)
        val item = Device(this).read()
        device.change(item, ItemChange.Project("p2"))
        device.reconnect()

        assertEquals("p2", server.project)
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a project made without a connection and picked is replaced by the next own choice`() = runTest {
        val device = Device(this)
        val item = device.read()
        device.disconnect()
        val made = device.createProject("New")
        val shown = device.change(item, ItemChange.Project(made))
        server.failing = { "p2" in it }
        device.change(shown, ItemChange.Project("p2"))
        server.reachable = true
        device.layer.observed(success())
        device.layer.writes.replaySoon()
        runCurrent()
        assertEquals("p-server", server.project)
        assertEquals(
            mapOf<String, JsonElement>("project" to JsonPrimitive("p-server")),
            device.layer.queued().writes.single().before,
        )
        server.failing = { false }
        device.reconnect()

        assertEquals("p2", server.project)
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `in the personal tenant no request and no queued change carries what the person saw`() = runTest {
        val device = Device(this, inSpace = false)
        val item = device.read()
        device.disconnect()
        val shown = device.change(item, ItemChange.Title("Mine"), over = ItemChange.Title("Plan"))
        device.change(shown, ItemChange.Project("p2"))
        val waiting = device.layer.queued().writes
        assertEquals(2, waiting.size)
        assertTrue(waiting.all { it.before == null && it.over.isEmpty() }, "$waiting")
        server.pickProject("p3")
        device.reconnect()

        assertEquals("Mine" to "p2", server.text("name") to server.project)
        assertTrue(server.bodies.none { "expectedTargetItemId" in it }, "${server.bodies}")
        val settled = device.layer.queued().settled
        assertTrue(settled.all { it.stored.isEmpty() && it.against == null && it.version == null })
        assertTrue(device.refused().isEmpty())
    }
}
