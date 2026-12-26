package cz.alldots.app.data

import cz.alldots.app.domain.MovedItem
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.websocket.DefaultWebSocketServerSession
import io.ktor.websocket.Frame
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

private const val PROJECT_ID = "20000000-0000-4000-8000-000000000001"
private const val TASK_ID = "20000000-0000-4000-8000-000000000002"
private const val SPACES_FRAME = """{"type":"spaces"}"""

/** Two devices of one person, and what a `spaces` or a `doc:moved` frame does on the one that did not move anything. */
internal class SyncSocketMovedTest : SyncSocketHarness() {
    private val raisedIn = listOf(SPACE_A).associateWith { space ->
        Channel<SyncTopic>(Channel.UNLIMITED).also { channel ->
            SyncTopic.entries.forEach { topic ->
                scope.launch { changes.changes(topic, Tenant.Space(space)).collect { channel.send(topic) } }
            }
        }
    }

    private suspend fun raisedInSpace(topic: SyncTopic) = withTimeout(WAIT_MILLIS) {
        while (raisedIn.getValue(SPACE_A).receive() != topic) Unit
    }

    private suspend fun eventually(holds: suspend () -> Boolean) =
        withTimeout(WAIT_MILLIS) { while (!holds()) delay(20) }

    /** A device with what it is told of moves and losses. */
    private inner class Device(val window: OfflineWindow, val session: DefaultWebSocketServerSession) {
        val moved = Channel<MovedItem>(Channel.UNLIMITED)
        val gone = Channel<String>(Channel.UNLIMITED)

        init {
            scope.launch { window.socket.movedItems.collect { moved.send(it) } }
            scope.launch { window.socket.goneSpaces.collect { gone.send(it) } }
        }

        suspend fun frame(text: String) = session.send(Frame.Text(text))

        val account get() = accountKey(checkNotNull(storage.load()))
    }

    private suspend fun device(warmUp: Boolean = false): Device {
        val window = offlineWindow()
        if (warmUp) window.layer.warmUpWith(OfflineWarmup(window.api) { "2026-11-23" })
        window.socket.start()
        val session = connection()
        everyTopicRaised()
        return Device(window, session)
    }

    private fun startServer(vararg spaces: String) {
        server.spaces = spaces.toList()
        spaces.forEach { server.spaceProjects[it] = PROJECT_ID }
        server.start()
        signIn()
    }

    private fun shared() {
        server.spaces = listOf(SPACE_A)
        server.spaceProjects[SPACE_A] = PROJECT_ID
    }

    private fun requested(request: String) = server.requests.any { it == request }

    @Test fun `a project shared on the other device is listed and read after one frame`() = runBlocking<Unit> {
        startServer()
        val second = device(warmUp = true)

        shared()
        second.frame(SPACES_FRAME)

        raisedInSpace(SyncTopic.ITEMS)
        eventually {
            requested("GET /api/spaces/$SPACE_A/api/schema") &&
                requested("GET /api/spaces/$SPACE_A/api/calendar/timeline")
        }
        assertEquals(listOf(SPACE_A), second.window.api.spaces.active?.toList())
        assertNull(withTimeoutOrNull(QUIET_MILLIS) { server.connections.receive() })
        second.window.socket.stop()
    }

    @Test fun `a sharing that ended on the other device moves what waits and keeps it shown`() = runBlocking<Unit> {
        startServer(SPACE_A)
        val second = device()
        val layer = second.window.layer
        val space = second.window.api.inSpace(SPACE_A)
        server.writesDown = true
        scope.launch { space.send(HttpMethod.Patch, "/api/items/$TASK_ID", body = """{"properties":{"name":"x"}}""") }
        eventually { second.window.store.queue.state(second.account)?.writes?.size == 1 }
        val page = (layer.pages.read(PAGE_ITEM, SPACE_A) as RepositoryResult.Content).value
        layer.pages.write(PAGE_ITEM, "Mine", page.etag, page.markdown, SPACE_A)

        server.returned.add(SPACE_A)
        server.spaces = emptyList()
        // The item of the page moves with the project, as the server's own `doc:moved` says.
        second.frame("""{"spaceId":"$SPACE_A","type":"doc:moved","docId":"d","itemId":"$PAGE_ITEM","movedTo":null}""")
        second.frame(SPACES_FRAME)

        val expected = MovedItem(PROJECT_ID, Tenant.Space(SPACE_A), Tenant.Personal, everything = true)
        withTimeout(WAIT_MILLIS) { while (second.moved.receive() != expected) Unit }
        eventually { second.window.store.queue.state(second.account)?.writes?.singleOrNull()?.shownIn == null }
        assertEquals("Mine", layer.pages.localText(PAGE_ITEM, null))
        assertNull(withTimeoutOrNull(QUIET_MILLIS) { second.gone.receive() })

        server.writesDown = false
        second.frame(SPACES_FRAME)
        eventually {
            server.written.any { it.startsWith("PATCH /api/spaces/$SPACE_A/api/items/$TASK_ID") } &&
                server.written.any { it.contains("page.md Mine") }
        }
        second.window.socket.stop()
    }

    @Test fun `a removed member is told the project is gone and of no move`() = runBlocking<Unit> {
        startServer(SPACE_A)
        val second = device()

        server.spaces = emptyList()
        second.frame(SPACES_FRAME)

        assertEquals(SPACE_A, withTimeout(WAIT_MILLIS) { second.gone.receive() })
        assertEquals("S", second.window.socket.goneProjectName(SPACE_A))
        assertNull(withTimeoutOrNull(QUIET_MILLIS) { second.moved.receive() })
        second.window.socket.stop()
    }

    @Test fun `a loss found after a restart still names the project, and none for a space made by hand`() =
        runBlocking<Unit> {
            startServer(SPACE_A, SPACE_B)
            server.spaceProjects.remove(SPACE_B)
            val directory = newTestDirectory()
            val before = offlineWindow(directory = directory)
            before.api.spaces.refresh()
            // Something kept of each space, by which a later start still knows of it.
            listOf(SPACE_A, SPACE_B).forEach { before.layer.pages.read(PAGE_ITEM, it) }

            server.spaces = emptyList()
            val restarted = offlineWindow(directory = directory)
            val gone = Channel<Pair<String, String?>>(Channel.UNLIMITED)
            scope.launch(Dispatchers.Unconfined, CoroutineStart.UNDISPATCHED) {
                restarted.socket.goneSpaces.collect { gone.send(it to restarted.socket.goneProjectName(it)) }
            }
            restarted.api.spaces.refresh()

            val told = List(2) { withTimeout(WAIT_MILLIS) { gone.receive() } }.toMap()
            assertEquals(mapOf(SPACE_A to "S", SPACE_B to null), told)
        }

    @Test fun `a second window still names a project the first one already forgot`() = runBlocking<Unit> {
        startServer(SPACE_A)
        val first = offlineWindow()
        val second = AuthenticatedApi(ApiClient(), storage, offline = first.layer) {}
        first.api.spaces.refresh()
        second.spaces.refresh()

        server.spaces = emptyList()
        first.api.spaces.refresh()
        second.spaces.refresh()

        assertEquals("S", second.goneProjectName(SPACE_A))
    }

    @Test fun `a list that fails after the frame is read again until it succeeds`() = runBlocking<Unit> {
        startServer()
        val second = device()

        server.spacesStatus = HttpStatusCode.InternalServerError
        shared()
        second.frame(SPACES_FRAME)
        assertNull(withTimeoutOrNull(QUIET_MILLIS) { raisedInSpace(SyncTopic.ITEMS) })
        server.spacesStatus = HttpStatusCode.OK

        raisedInSpace(SyncTopic.ITEMS)
        assertEquals(listOf(SPACE_A), second.window.api.spaces.active?.toList())
        second.window.socket.stop()
    }

    @Test fun `a role the owner changed is known after the frame`() = runBlocking<Unit> {
        startServer(SPACE_A)
        val second = device()
        val access = second.window.api.spaceAccess(SPACE_A)
        access.refresh()
        assertEquals(false, access.owner.value)

        delay(QUIET_MILLIS)
        while (raisedIn.getValue(SPACE_A).tryReceive().isSuccess) Unit

        server.spaceRoles[SPACE_A] = "owner"
        second.frame(SPACES_FRAME)
        raisedInSpace(SyncTopic.ITEMS)
        access.refresh()

        assertEquals(true, access.owner.value)
        second.window.socket.stop()
    }

    @Test fun `a moved page takes its text along, is read again once and raises items in both tenants`() =
        runBlocking<Unit> {
            startServer(SPACE_A)
            val second = device()
            val layer = second.window.layer
            val reread = Channel<String>(Channel.UNLIMITED)
            scope.launch { second.window.pages.events.collect { reread.send(it) } }
            server.writesDown = true
            val page = (layer.pages.read(PAGE_ITEM, null) as RepositoryResult.Content).value
            layer.pages.write(PAGE_ITEM, "Mine", page.etag, page.markdown, null)

            listOf(null to SPACE_A, SPACE_A to null).forEach { (from, to) ->
                SyncTopic.entries.forEach { pendingRaises(it) }
                while (raisedIn.getValue(SPACE_A).tryReceive().isSuccess) Unit
                val space = from?.let { """"spaceId":"$it",""" }.orEmpty()
                val target = to?.let { "\"$it\"" } ?: "null"
                second.frame("""{$space"type":"doc:moved","docId":"d","itemId":"$PAGE_ITEM","movedTo":$target}""")

                assertEquals(PAGE_ITEM, withTimeout(WAIT_MILLIS) { reread.receive() })
                raised(SyncTopic.ITEMS)
                raisedInSpace(SyncTopic.ITEMS)
                assertNotNull(second.window.store.pages.page(second.account, PAGE_ITEM, to)?.local)
                assertNull(second.window.store.pages.page(second.account, PAGE_ITEM, from))
                assertNull(withTimeoutOrNull(QUIET_MILLIS) { reread.receive() })
            }
            second.window.socket.stop()
        }
}
