package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.domain.ChangeKind
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.minutes

/**
 * A person's own changes of an item of a space in a row, with another member writing in between: an own change is no
 * conflict with the next one, and no own change carries the next one over what the other member wrote.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SpaceOwnChangesTest : SpaceConflictFixture() {
    @Test fun `of two changes made one after the other none replaces a title written before both were sent`() =
        runTest {
            val device = Device(this)
            val item = device.read()
            device.disconnect()
            val shown = device.change(item, ItemChange.Title("Mine"))
            device.change(shown, ItemChange.Title("Mine too"))
            server.edit("name" to "Eva's")
            device.reconnect()

            assertEquals("Eva's", server.text("name"))
            assertEquals(listed + listed, device.refused())
        }

    @Test fun `a value read while an own change of it waits stays when both own changes are sent`() = runTest {
        val device = Device(this)
        val item = device.read()
        server.failing = { "First" in it }
        device.change(item, ItemChange.Title("First"))
        runCurrent()
        server.edit("name" to "Eva's")
        val shown = device.readAgain()
        assertEquals("First" to "2", shown.title to shown.version)
        device.change(shown, ItemChange.Title("Second"))
        device.reconnect()

        assertEquals("Eva's", server.text("name"))
        assertEquals(2, device.refused().size)
    }

    @Test fun `an own change of another property does not carry the next one over a text written before both`() =
        runTest {
            val device = Device(this)
            val item = device.read()
            device.disconnect()
            val shown = device.change(item, ItemChange.Title("Mine"))
            device.change(shown, ItemChange.Description("My text"))
            server.edit("description" to "Eva's")
            device.reconnect()

            assertEquals("Mine" to "Eva's", server.text("name") to server.text("description"))
            assertEquals(listed, device.refused())
        }

    @Test fun `a repetition whose answer was lost is sent twice and is no conflict with itself`() = runTest {
        val device = Device(this)
        val item = device.read()
        server.loseNextAnswer = true
        device.answerTo(item, ItemChange.Repeat(TaskRepeat.DAILY))
        device.reconnect()

        assertTrue(server.writes.size > 1, "${server.writes}")
        assertEquals("daily", server.preset())
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `the person's own projects one after the other are all written`() = runTest {
        val device = Device(this)
        val item = device.read()
        device.disconnect()
        val shown = device.change(item, ItemChange.Project("p2"))
        device.change(shown, ItemChange.Project("p4"))
        device.reconnect()

        assertEquals("p4", server.project)
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `an empty description filled after another own change is no conflict`() = runTest {
        server.values.remove("description")
        val device = Device(this)
        val item = device.read()
        device.disconnect()
        val renamed = device.change(item, ItemChange.Title("First"))
        val filled = device.change(renamed, ItemChange.Description("Text"))
        val flagged = device.change(filled, ItemChange.Flagged(true))
        device.change(flagged, ItemChange.Description("Text 2"))
        server.edit("timeFrom" to "15:00")
        device.reconnect()

        assertEquals("First" to "Text 2", server.text("name") to server.text("description"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `an own time the server filled in is no conflict with the next own change of it`() = runTest {
        server.fillsEnd = true
        val device = Device(this)
        val item = device.read()
        device.disconnect()
        val moved = device.change(item, ItemChange.Reschedule(Schedule("2026-11-24", "10:00", null)))
        device.change(moved, ItemChange.Reschedule(Schedule("2026-11-25", "10:00", null)))
        server.edit("description" to "Eva's")
        device.reconnect()

        assertEquals("2026-11-25" to "Eva's", server.text("date") to server.text("description"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a refused change that is sent again does not replace a third value written since`() = runTest {
        val device = offlineChange(ItemChange.Title("Mine")) { edit("name" to "Eva's") }
        server.edit("name" to "Eva's second")

        device.sendRefusedAgain()

        assertEquals("Eva's second", server.text("name"))
        assertEquals(listed, device.refused())
    }

    @Test fun `the person's second change is written after the server failed to take the first`() = runTest {
        val device = Device(this)
        val item = device.read()
        device.disconnect()
        val shown = device.change(item, ItemChange.Title("First"))
        device.change(shown, ItemChange.Title("Second"))
        server.failing = { "First" in it }
        device.reconnect()

        assertEquals("Second", server.text("name"))
        assertEquals(listOf(ChangeKind.CHANGED to FailureKind.UNAVAILABLE), device.refused())
    }

    @Test fun `a change of another property is sent again and both stay`() = runTest {
        val device = offlineChange(ItemChange.Title("Mine")) { edit("description" to "Eva's") }

        assertEquals("Mine" to "Eva's", server.text("name") to server.text("description"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `the person's own changes one after the other are all written`() = runTest {
        val device = Device(this)
        val item = device.read()
        device.disconnect()
        val shown = device.change(item, ItemChange.Title("First"))
        val then = device.change(shown, ItemChange.Description("New"))
        device.change(then, ItemChange.Title("Second"))
        device.reconnect()

        assertEquals("Second" to "New", server.text("name") to server.text("description"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a change whose answer was lost is sent twice and is no conflict with itself`() = runTest {
        val device = Device(this)
        val item = device.read()
        server.loseNextAnswer = true
        device.change(item, ItemChange.Title("Mine"))
        device.reconnect()

        assertTrue(server.writes.size > 1, "${server.writes}")
        assertEquals("Mine", server.text("name"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a title that another member set back to an own earlier one stays`() = runTest {
        val device = Device(this)
        device.change(device.read(), ItemChange.Title("Mine"))
        runCurrent()
        server.edit("name" to "Eva's")
        val shown = device.readAgain()
        assertEquals("Eva's", shown.title)
        device.disconnect()
        device.change(shown, ItemChange.Title("Second"))
        server.edit("name" to "Mine")
        device.reconnect()

        assertEquals("Mine", server.text("name"))
        assertEquals(listed, device.refused())
    }

    @Test fun `an old title another member put back stays while the second of two own changes waits`() = runTest {
        val device = Device(this)
        server.failing = { "Second" in it }
        val shown = device.change(device.read(), ItemChange.Title("First"))
        device.change(shown, ItemChange.Title("Second"))
        runCurrent()
        assertEquals("First", server.text("name"))
        server.edit("name" to "Plan")
        server.failing = { false }
        device.reconnect()

        assertEquals("Plan", server.text("name"))
        assertEquals(listed, device.refused())
    }

    @Test fun `an old title another member put back stays when the device has not read since its own change`() =
        runTest {
            val device = Device(this)
            val shown = device.change(device.read(), ItemChange.Title("First"))
            runCurrent()
            assertEquals("First", server.text("name"))
            assertEquals("First" to "1", shown.title to shown.version)
            device.disconnect()
            device.change(shown, ItemChange.Title("Second"))
            server.edit("name" to "Plan")
            device.reconnect()

            assertEquals("Plan", server.text("name"))
            assertEquals(listed, device.refused())
        }

    @Test fun `two edits of one row of a table are both written`() = runTest {
        val device = Device(this)
        val item = device.read()
        device.disconnect()
        val edited = device.editRow(item.version, "name", "Mine")
        device.editRow(edited, "description", "My text")
        server.edit("timeFrom" to "15:00")
        device.reconnect()

        assertEquals("Mine" to "My text", server.text("name") to server.text("description"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a project the device read behind an open sheet stays when the sheet still shows the old one`() =
        runTest {
            val device = Device(this)
            val sheet = device.read()
            server.pickProject("p3")
            assertEquals("p3", device.readAgain().project?.id)
            device.change(sheet, ItemChange.Project("p2"))
            device.reconnect()

            assertEquals("p3", server.project)
            assertEquals(1, device.refused().size)
        }

    @Test fun `a repetition the device read behind an open sheet stays when the sheet still shows none`() = runTest {
        val device = Device(this)
        val sheet = device.read()
        server.repeat("weekly")
        assertEquals(TaskRepeat.WEEKLY, device.readAgain().repeat)
        val answer = async { device.answerTo(sheet, ItemChange.Repeat(TaskRepeat.DAILY)) }
        advanceTimeBy(1.minutes)

        assertEquals("weekly", server.preset())
        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(answer.await()).kind)
    }

    @Test fun `a row made just now is edited before the device reads it`() = runTest {
        val device = Device(this)
        val made = device.createRow()
        runCurrent()
        assertEquals(1, server.writes.size)
        val renamed = device.editRow(made.version, "name", "Mine", made.id)
        val described = device.editRow(renamed, "description", "My text", made.id)
        runCurrent()
        server.edit("timeFrom" to "15:00")
        device.editRow(described, "date", "2026-11-25", made.id)
        device.reconnect()

        val written = Triple(server.text("name"), server.text("description"), server.text("date"))
        assertEquals(Triple("Mine", "My text", "2026-11-25"), written)
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a title another member gave a new row whose answer was lost stays`() = runTest {
        val device = Device(this)
        server.loseNextAnswer = true
        val made = device.createRow()
        runCurrent()
        server.edit("name" to "Eva's")
        device.editRow(made.version, "name", "Mine", made.id)
        device.reconnect()

        assertEquals("Eva's", server.text("name"))
        assertEquals(listed, device.refused())
    }

    @Test fun `a title written while a read was under way stays when the read hid it behind an own change`() =
        runTest {
            val device = Device(this)
            val item = device.read()
            val held = CompletableDeferred<Unit>()
            server.readHeld = held
            val late = async { device.readAgain() }
            runCurrent()
            val first = async { device.change(item, ItemChange.Title("First")) }
            runCurrent()
            assertEquals("First", server.text("name"))
            server.edit("name" to "Eva's")
            held.complete(Unit)
            late.await()
            val shown = first.await()
            assertEquals("First" to "3", shown.title to shown.version)
            device.change(shown, ItemChange.Title("Second"))
            device.reconnect()

            assertEquals("Eva's", server.text("name"))
            assertEquals(listed, device.refused())
        }

    @Test fun `an own change of another property goes on from an answer that a newer one replaced`() = runTest {
        val device = Device(this)
        val sheet = device.change(device.read(), ItemChange.Title("Mine"))
        runCurrent()
        assertEquals("Mine" to "1", server.text("name") to sheet.version)
        device.readAgain()
        val described = device.change(sheet, ItemChange.Description("My text"))
        device.change(described, ItemChange.Title("Mine too"))
        device.reconnect()

        assertEquals("Mine too" to "My text", server.text("name") to server.text("description"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a refused change sent again leaves a later own one that waits what its person saw`() = runTest {
        val device = offlineChange(ItemChange.Title("Mine")) { edit("name" to "Eva's") }
        server.edit("name" to "Eva's second")
        val shown = device.readAgain()
        device.disconnect()
        device.change(shown, ItemChange.Title("Later"))
        device.layer.retry(device.layer.queued().failures.single().id)
        val seen = listOf("Eva's second", "Eva's").map { mapOf<String, JsonElement>("name" to JsonPrimitive(it)) }
        assertEquals(seen, device.layer.queued().writes.map { it.before })
        server.edit("name" to "Eva's third")
        device.reconnect()

        assertEquals("Eva's third", server.text("name"))
        assertEquals(listed + listed, device.refused())
    }

    @Test fun `a change refused for another reason is sent again with what its person saw`() = runTest {
        val device = Device(this)
        val item = device.read()
        server.failing = { "Mine" in it }
        device.change(item, ItemChange.Title("Mine"))
        device.reconnect()
        assertEquals(listOf(ChangeKind.CHANGED to FailureKind.UNAVAILABLE), device.refused())
        server.failing = { false }
        server.edit("name" to "Eva's")
        device.sendRefusedAgain()

        assertEquals("Eva's", server.text("name"))
        assertEquals(listed, device.refused())
    }

    @Test fun `what the person saw survives a restart also where there was nothing`() = runTest {
        server.values.remove("description")
        val device = Device(this)
        val item = device.read()
        device.disconnect()
        device.change(item, ItemChange.Description("Text"))

        val restarted = layer().queued().writes
        assertEquals(device.layer.queued().writes, restarted)
        assertEquals(mapOf<String, JsonElement>("description" to JsonNull), restarted.single().before)
    }

    @Test fun `own changes of an item the device keeps no answer of are written one after the other`() = runTest {
        for (theirs in listOf(null, "Eva's")) {
            val own = SpaceOwnChangesTest()
            with(own) {
                val device = Device(this@runTest)
                device.disconnect()
                for ((key, value) in listOf("name" to "Mine", "description" to "Mine too", "timeFrom" to "10:00")) {
                    device.editRow("1", key, value)
                }
                theirs?.let { server.edit("description" to it) }
                device.reconnect()

                val held = listOf("name", "description", "timeFrom").map(server::text)
                assertEquals(theirs?.let { listOf("Plan", it, "09:00") } ?: listOf("Mine", "Mine too", "10:00"), held)
                assertEquals(if (theirs == null) 0 else 3, device.refused().size)
            }
        }
    }

    @Test fun `a change queued by an earlier version of the app is written as that version would`() = runTest {
        val body = """{\"properties\":{\"name\":\"Mine\"},\"ifVersion\":\"1\"}"""
        val written = """{"version":$OFFLINE_FILE_VERSION,"account":"$account",""" +
            """"writes":[{"id":"w1","method":"PATCH","path":"$CONFLICT_PATH","body":"$body",""" +
            """"queuedAt":"$QUEUED_AT","space":"$SPACE_A"}],"acknowledged":3,""" +
            """"settled":[{"write":{"id":"w0","method":"PATCH","path":"$CONFLICT_PATH","body":"$body",""" +
            """"queuedAt":"$QUEUED_AT","space":"$SPACE_A"},"seq":3}]}"""
        assertTrue(writeCacheFile("${layer().store.root}/$account/queue.json", written))
        server.edit("name" to "Eva's")
        val device = Device(this)
        assertNull(device.layer.queued().writes.single().before)
        device.read()
        device.reconnect()

        assertEquals("Mine", server.text("name"))
        assertTrue(device.refused().isEmpty())
    }

    @Test fun `a lost space leaves no value of its items in the queue`() = runTest {
        val device = offlineChange(ItemChange.Title("Mine")) { edit("name" to "Eva's") }
        val shown = device.readAgain()
        device.change(shown, ItemChange.Description("My text"))
        runCurrent()
        device.disconnect()
        device.change(shown, ItemChange.Reschedule(Schedule("2026-11-25", "09:00", null)))
        fun file() = readCacheFile("${device.layer.store.root}/$account/queue.json").orEmpty()
        assertTrue("Eva's" in file() && "2026-11-23" in file())
        device.layer.forgetSpaces(account, setOf(SPACE_A))

        val queued = device.layer.queued()
        assertTrue(queued.writes.isEmpty() && queued.settled.isEmpty(), "$queued")
        assertEquals(2, queued.failures.size)
        assertFalse("Eva's" in file(), file())
        assertFalse("\"date\":\"2026-11-23\"" in file(), file())
    }
}
