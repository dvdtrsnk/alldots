package cz.alldots.app.data

import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private const val TYPED = "Base\nMine\n"

@OptIn(ExperimentalCoroutinesApi::class)
class MovedPagesTest : MovedItemsFixture() {
    /** When the project moves, seen from the person typing. */
    private enum class Typed { BEFORE, DURING, AFTER }

    private suspend fun TestScope.moveWhileTyping(typed: Typed, ending: Boolean): MovedDevice {
        val device = MovedDevice(this)
        if (ending) server.share()
        val space = FIRST_SPACE.takeIf { ending }
        val opened = device.open(MOVED_NOTE, space)
        fun move() = if (ending) server.end() else server.share()
        when (typed) {
            Typed.BEFORE -> {
                device.disconnect()
                device.type(MOVED_NOTE, TYPED, opened, space)
                move()
                device.reconnect()
                device.layer.pages.writeWaiting()
            }
            Typed.DURING -> {
                val held = CompletableDeferred<Unit>()
                server.held = held
                val write = async { device.type(MOVED_NOTE, TYPED, opened, space) }
                runCurrent()
                move()
                held.complete(Unit)
                assertIs<PageWrite.Saved>(assertIs<RepositoryResult.Content<PageWrite>>(write.await()).value)
            }
            Typed.AFTER -> {
                move()
                device.type(MOVED_NOTE, TYPED, opened, space)
            }
        }
        runCurrent()
        return device
    }

    @Test fun `a text typed before during or after a move is one page and sent once`() = runTest {
        for (typed in Typed.entries) {
            for (ending in listOf(false, true)) {
                val test = MovedPagesTest()
                with(test) {
                    val device = moveWhileTyping(typed, ending)
                    val there = FIRST_SPACE.takeUnless { ending }

                    assertEquals(TYPED, server.row(MOVED_NOTE).page, "$typed $ending")
                    assertEquals(2, server.row(MOVED_NOTE).pageVersion, "$typed $ending")
                    assertTrue(device.waitingPages().isEmpty(), "$typed $ending")
                    assertEquals(TYPED, device.open(MOVED_NOTE, there).markdown, "$typed $ending")
                }
            }
        }
    }

    @Test fun `texts of one page typed in both tenants are merged into the page of the project`() = runTest {
        val device = MovedDevice(this)
        val old = device.open(MOVED_NOTE)
        device.disconnect()
        device.type(MOVED_NOTE, "Base\nFirst\n", old)
        server.share()
        server.row(MOVED_NOTE).page = "Theirs\nBase\n"
        server.row(MOVED_NOTE).pageVersion = 2
        device.layer.store.pages.keep(account, KeptPage(MOVED_NOTE, "Base\n", "\"1\"", "Base\nSecond\n", FIRST_SPACE))

        device.reconnect()
        device.layer.pages.writeWaiting()
        runCurrent()

        val page = server.row(MOVED_NOTE).page.orEmpty()
        for (line in listOf("Theirs", "First", "Second")) {
            assertEquals(1, page.lines().count { it == line }, "$line in $page")
        }
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `a process that ends while two texts are merged still holds each line once`() = runTest {
        var step = 1
        var ended = true
        while (ended) {
            val test = MovedPagesTest()
            ended = with(test) { crashWhileMerging(step) }
            step += 1
        }
        assertTrue(step > 2, "the merge changes several files: $step")
    }

    /** As [crashAfter], with a page that holds a text of its own where the moved one goes. */
    private suspend fun TestScope.crashWhileMerging(step: Int): Boolean {
        val device = MovedDevice(this)
        val old = device.open(MOVED_NOTE)
        device.disconnect()
        device.type(MOVED_NOTE, "Base\nFirst\n", old)
        device.layer.store.pages.keep(account, KeptPage(MOVED_NOTE, "Base\n", "\"1\"", "Base\nSecond\n", FIRST_SPACE))
        var changes = 0
        device.layer.store.beforeFileChange = { if (++changes >= step) error("the process ends") }

        val moved = runCatching { device.layer.itemMoved(account, MOVED_NOTE, null, FIRST_SPACE) }

        val reopened = MovedDevice(this)
        server.share()
        reopened.reconnect()
        reopened.layer.pages.writeWaiting()
        runCurrent()
        val page = server.row(MOVED_NOTE).page.orEmpty()
        for (line in listOf("First", "Second")) {
            assertEquals(1, page.lines().count { it == line }, "step $step: $line in $page")
        }
        assertTrue(reopened.waitingPages().isEmpty(), "step $step")
        return moved.isFailure
    }

    @Test fun `a process that ends after any file change still holds the text once`() = runTest {
        var step = 1
        var ended = true
        while (ended) {
            val test = MovedPagesTest()
            ended = with(test) { crashAfter(step) }
            step += 1
        }
        assertTrue(step > 3, "the move changes several files: $step")
    }

    /** Moves a page with a waiting text and ends the process at the [step]-th file change; whether it got that far. */
    private suspend fun TestScope.crashAfter(step: Int): Boolean {
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE)
        device.disconnect()
        device.type(MOVED_NOTE, TYPED, opened)
        var changes = 0
        device.layer.store.beforeFileChange = { if (++changes >= step) error("the process ends") }

        val moved = runCatching { device.layer.itemMoved(account, MOVED_NOTE, null, FIRST_SPACE) }

        val reopened = MovedDevice(this)
        val held = reopened.waitingPages().filter { it.second == TYPED }
        assertTrue(held.isNotEmpty(), "lost at step $step")
        server.share()
        reopened.reconnect()
        reopened.layer.pages.writeWaiting()
        runCurrent()
        val written = server.row(MOVED_NOTE).page?.lines()?.filter { it.isNotBlank() }
        assertEquals(listOf("Base", "Mine"), written, "step $step")
        assertTrue(reopened.waitingPages().isEmpty(), "step $step")
        return moved.isFailure
    }

    @Test fun `a text a move brings into a page while it is saved stays and is sent`() = runTest {
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE)
        device.disconnect()
        device.type(MOVED_NOTE, "Base\nOld\n", opened)
        server.reachable = true
        server.share()
        device.layer.observed(success())
        val shared = device.open(MOVED_NOTE, FIRST_SPACE)
        val held = CompletableDeferred<Unit>()
        server.held = held
        val write = async { device.type(MOVED_NOTE, "Base\nNew\n", shared, FIRST_SPACE) }
        runCurrent()

        device.layer.itemMoved(account, MOVED_NOTE, null, FIRST_SPACE)
        held.complete(Unit)
        write.await()
        device.layer.pages.writeWaiting()
        runCurrent()

        assertEquals(setOf("Base", "Old", "New"), server.lines(MOVED_NOTE))
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `a text a move brings into a page while it is read stays`() = runTest {
        server.share()
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE, FIRST_SPACE)
        device.disconnect()
        device.type(MOVED_NOTE, TYPED, opened, FIRST_SPACE)
        server.reachable = true
        server.end()
        device.layer.observed(success())
        val held = CompletableDeferred<Unit>()
        server.heldRead = held
        val read = async { device.read(MOVED_NOTE) }
        runCurrent()

        device.layer.itemMoved(account, MOVED_NOTE, FIRST_SPACE, null)
        held.complete(Unit)

        assertEquals(TYPED, assertIs<RepositoryResult.Content<PageDocument>>(read.await()).value.markdown)
        assertEquals(listOf(TYPED), device.waitingPages().map { it.second })
    }

    @Test fun `a page that moves while a stale save is merged keeps the lines of both`() = runTest {
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE)
        server.row(MOVED_NOTE).page = "Base\nTheirs\n"
        server.row(MOVED_NOTE).pageVersion = 2
        val held = CompletableDeferred<Unit>()
        server.heldRead = held
        val write = async { device.type(MOVED_NOTE, TYPED, opened) }
        runCurrent()

        server.share()
        device.layer.itemMoved(account, MOVED_NOTE, null, FIRST_SPACE)
        held.complete(Unit)
        write.await()
        device.layer.pages.writeWaiting()
        runCurrent()

        assertEquals(setOf("Base", "Theirs", "Mine"), server.lines(MOVED_NOTE))
        assertTrue(device.waitingPages().isEmpty())
    }

    private fun MovedServer.lines(itemId: String) =
        row(itemId).page.orEmpty().lines().filter { it.isNotBlank() }.toSet()

    @Test fun `a viewer's refusal of a followed text lists it`() = runTest {
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE)
        server.share()
        server.role = "viewer"

        device.type(MOVED_NOTE, TYPED, opened)
        runCurrent()

        val refused = device.status().refused.single()
        assertEquals("Mine", refused.text)
        assertTrue(refused.canRetry)
        assertEquals("Base\n", server.row(MOVED_NOTE).page)
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `a refresh that finds the space returned while a page is sent ends and so does the send`() = runTest {
        server.share()
        val device = MovedDevice(this)
        device.connect()
        val opened = device.open(MOVED_NOTE, FIRST_SPACE)
        val held = CompletableDeferred<Unit>()
        server.held = held
        val write = async { device.type(MOVED_NOTE, TYPED, opened, FIRST_SPACE) }
        runCurrent()
        server.end()

        val refresh = async { device.connect() }
        runCurrent()
        assertTrue(refresh.isCompleted, "the refresh waits for the page")
        held.complete(Unit)

        assertIs<RepositoryResult.Content<PageWrite>>(write.await())
        assertEquals(TYPED, server.row(MOVED_NOTE).page)
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `a page whose item is gone lists only the lines the person wrote`() = runTest {
        for (shared in listOf(true, false)) {
            val test = MovedPagesTest()
            with(test) {
                if (shared) server.share()
                val space = FIRST_SPACE.takeIf { shared }
                val device = MovedDevice(this@runTest)
                val opened = device.open(MOVED_NOTE, space)
                device.disconnect()
                device.type(MOVED_NOTE, TYPED, opened, space)
                server.rows.remove(MOVED_NOTE)

                device.reconnect()
                device.layer.pages.writeWaiting()
                runCurrent()

                val refused = device.status().refused.single()
                assertEquals("Mine", refused.text, "$shared")
                assertEquals(false, refused.canRetry)
                assertTrue(device.waitingPages().isEmpty())
            }
        }
    }

    @Test fun `a page whose item the person deleted here is not listed`() = runTest {
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE)
        device.disconnect()
        device.type(MOVED_NOTE, TYPED, opened)
        device.at(null).send(io.ktor.http.HttpMethod.Delete, "/api/items/$MOVED_NOTE")

        device.reconnect()
        device.layer.pages.writeWaiting()
        runCurrent()

        assertTrue(device.status().refused.isEmpty())
        assertTrue(device.waitingPages().isEmpty())
    }

    @Test fun `a page of which only a relation was removed here lists its text when the item is gone`() = runTest {
        val device = MovedDevice(this)
        val opened = device.open(MOVED_NOTE)
        device.disconnect()
        device.type(MOVED_NOTE, TYPED, opened)
        device.at(null).send(io.ktor.http.HttpMethod.Delete, "/api/items/$MOVED_NOTE/relations/project")
        server.rows.remove(MOVED_NOTE)

        device.reconnect()
        device.layer.pages.writeWaiting()
        runCurrent()

        assertEquals(1, device.status().refused.count { it.text != null })
    }

    @Test fun `a waiting text of an item moved out of a kept project is listed with its new lines`() = runTest {
        server.share()
        val device = MovedDevice(this)
        device.connect()
        val opened = device.open(MOVED_NOTE, FIRST_SPACE)
        device.disconnect()
        device.type(MOVED_NOTE, TYPED, opened, FIRST_SPACE)
        server.movedOut += MOVED_NOTE

        device.reconnect()
        device.layer.pages.writeWaiting()
        runCurrent()

        assertEquals(listOf("Mine"), device.status().refused.mapNotNull { it.text?.trim() })
    }
}
