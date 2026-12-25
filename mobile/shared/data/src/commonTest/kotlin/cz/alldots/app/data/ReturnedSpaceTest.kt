package cz.alldots.app.data

import cz.alldots.app.domain.MovedItem
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpMethod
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
                device.layer.store.spaces.project(account, FIRST_SPACE)
                val answers: suspend () -> Unit = {
                    device.connect()
                }
                probeAnswers(undecided) { answers() }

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
}
