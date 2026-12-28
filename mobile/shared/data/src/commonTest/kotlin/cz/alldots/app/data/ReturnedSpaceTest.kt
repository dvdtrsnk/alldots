package cz.alldots.app.data

import cz.alldots.app.domain.MovedItem
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class ReturnedSpaceTest : MovedItemsFixture() {
    private val gone = mutableListOf<String>()
    private val lost = mutableListOf<String>()

    /** A device in the shared project with a rename and a page text that wait. */
    private suspend fun TestScope.waiting(): MovedDevice {
        server.share()
        server.row(MOVED_NOTE).page = "Theirs\n"
        val device = MovedDevice(this)
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler), CoroutineStart.UNDISPATCHED) {
            device.own.goneSpaces.collect { gone += it }
        }
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler), CoroutineStart.UNDISPATCHED) {
            device.own.lostSpaces.collect { lost += it }
        }
        device.connect()
        val opened = device.open(MOVED_NOTE, FIRST_SPACE)
        device.item(MOVED_TASK, FIRST_SPACE)
        device.disconnect()
        device.layer.observed(UNANSWERED)
        device.rename(MOVED_TASK, "Mine", version = "1", space = FIRST_SPACE)
        device.type(MOVED_NOTE, "Theirs\nMine\n", opened, FIRST_SPACE)
        server.reachable = true
        return device
    }

    @Test fun `a returned space moves its writes and texts and tells every screen`() = runTest {
        val device = waiting()
        server.writesDown = true
        server.end()

        device.connect()

        assertEquals(listOf(null), device.queued().writes.map { it.shownIn })
        assertEquals(listOf(FIRST_SPACE), device.queued().writes.map { it.space })
        assertEquals(listOf<String?>(null), device.waitingPages().map { it.first.space })
        val everything = MovedItem(ROOT_PROJECT, Tenant.Space(FIRST_SPACE), Tenant.Personal, everything = true)
        assertEquals(listOf(everything), device.moves.toList())
        assertEquals(listOf(FIRST_SPACE), lost)
        assertTrue(gone.isEmpty())
        assertTrue(device.status().refused.isEmpty())

        device.reconnect()
        device.layer.pages.writeWaiting()
        runCurrent()
        assertEquals("Mine", server.row(MOVED_TASK).name)
        assertEquals("Theirs\nMine\n", server.row(MOVED_NOTE).page)
    }

    @Test fun `a lost space lists each text with only the person's lines and keeps nothing of the others`() = runTest {
        val device = waiting()
        server.remove()

        device.connect()

        val refused = device.status().refused
        assertEquals(listOf(null, null), refused.map { it.title })
        assertEquals(listOf("Mine"), refused.mapNotNull { it.text })
        assertTrue(refused.all { it.values.isEmpty() })
        assertTrue(device.waitingPages().isEmpty())
        assertEquals(setOf(FIRST_SPACE), gone.toSet())
        assertTrue(device.moves.isEmpty())
    }

    @Test fun `an answer that decides nothing keeps everything and the next read decides`() = runTest {
        for (undecided in listOf(0, 500, 429)) {
            val test = ReturnedSpaceTest()
            with(test) {
                val device = waiting()
                server.writesDown = true
                server.end()
                probeAnswers(undecided) { device.connect() }

                assertEquals(listOf(FIRST_SPACE), device.queued().writes.map { it.shownIn }, "$undecided")
                assertEquals(listOf<String?>(FIRST_SPACE), device.waitingPages().map { it.first.space })
                assertTrue(lost.isEmpty() && gone.isEmpty() && device.moves.isEmpty(), "$undecided")

                device.connect()
                assertEquals(listOf(null), device.queued().writes.map { it.shownIn }, "$undecided")
            }
        }
    }

    private suspend fun probeAnswers(status: Int, block: suspend () -> Unit) {
        server.probeAnswer = status
        block()
        server.probeAnswer = null
    }

    @Test fun `two windows return the space once and a later read of it brings nothing back`() = runTest {
        val device = waiting()
        server.writesDown = true
        server.end()

        listOf(async { device.connect() }, async { device.connect() }).awaitAll()
        device.own.inSpace(FIRST_SPACE).send(HttpMethod.Get, "/api/items/unknown")
        runCurrent()

        assertEquals(1, device.moves.count { it.everything })
        assertEquals(listOf(null), device.queued().writes.map { it.shownIn })
        assertTrue(device.status().refused.isEmpty())
        assertTrue(gone.isEmpty())
    }

    @Test fun `a read of the list that goes away during the question leaves the space for the next one`() = runTest {
        val device = waiting()
        server.writesDown = true
        server.end()
        server.heldProbe = CompletableDeferred()

        val first = launch { device.connect() }
        runCurrent()
        first.cancel()
        runCurrent()

        assertTrue(first.isCompleted)
        assertTrue(lost.isEmpty())
        device.connect()
        assertEquals(listOf(null), device.queued().writes.map { it.shownIn })
    }

    @Test fun `a lost space lists each waiting create with its subtask`() = runTest {
        server.share()
        val device = MovedDevice(this)
        device.connect()
        device.disconnect()
        device.layer.observed(UNANSWERED)
        val made = device.create("Parent", space = FIRST_SPACE)
        device.create("Child", parent = made, space = FIRST_SPACE)
        server.reachable = true
        server.remove()

        device.connect()

        assertEquals(2, device.status().refused.size)
        assertTrue(device.queued().writes.isEmpty())
    }

    @Test fun `a space of which only reads are kept is asked about until it is decided`() = runTest {
        server.share()
        val device = MovedDevice(this)
        device.connect()
        device.item(MOVED_TASK, FIRST_SPACE)
        server.end()

        probeAnswers(500) { device.connect() }
        assertTrue(device.moves.none { it.everything })
        device.connect()

        assertEquals(1, device.moves.count { it.everything })
    }

    @Test fun `a space without a named project is asked about an item the server knows`() = runTest {
        server.share()
        server.projectsNamed = false
        val device = MovedDevice(this)
        device.connect()
        device.disconnect()
        device.layer.observed(UNANSWERED)
        device.create("New", space = FIRST_SPACE)
        server.writesDown = true
        server.end()
        server.reachable = true

        device.connect()

        assertEquals(listOf(null), device.queued().writes.map { it.shownIn })
        assertTrue(device.status().refused.isEmpty())
    }

    @Test fun `a change of the values of a member is sent after the sharing ended without being compared`() = runTest {
        server.share()
        server.row(MOVED_TASK).values["response"] = "accepted"
        val device = MovedDevice(this)
        device.connect()
        device.item(MOVED_TASK, FIRST_SPACE)
        device.disconnect()
        device.layer.observed(UNANSWERED)
        val body = """{"properties":{"response":"declined"},"ifVersion":"1"}"""
        device.at(FIRST_SPACE).send(HttpMethod.Patch, "/api/items/$MOVED_TASK", body = body)
        server.row(MOVED_TASK).values.remove("response")
        server.row(MOVED_TASK).version = 2
        server.end()

        device.reconnect()

        assertEquals("declined", server.row(MOVED_TASK).values["response"])
        assertTrue(device.status().refused.isEmpty())
        assertTrue(device.queued().writes.isEmpty())
    }

    @Test fun `a page that could not move when its space came back moves at the next read of the list`() = runTest {
        val device = waiting()
        server.writesDown = true
        server.end()
        // A directory in the place of the file makes its write fail.
        val path = "${device.layer.store.root}/$account/pages/${keptFileName(null, MOVED_NOTE)}"
        writeCacheFile("$path/in-the-way", "")

        device.connect()
        assertEquals(listOf<String?>(FIRST_SPACE), device.waitingPages().map { it.first.space })
        deleteCachePath(path)
        device.connect()

        assertEquals(listOf<String?>(null), device.waitingPages().map { it.first.space })
        assertEquals(1, device.moves.count { it.everything })
    }
}
