package cz.alldots.app.data

import cz.alldots.app.core.StoredSession
import io.ktor.http.HttpMethod
import io.ktor.server.websocket.DefaultWebSocketServerSession
import io.ktor.websocket.Frame
import io.ktor.websocket.close
import io.ktor.websocket.send
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private fun changesSince(cursor: String, reset: Boolean, vararg changes: String) =
    """{"cursor":"$cursor","reset":$reset,"changes":[${changes.joinToString(",")}]}"""

private const val OTHER_ITEM = """{"scope":"item","databaseId":"db-notes","itemId":"n1"}"""
private const val BOOK_ITEM = """{"scope":"item","databaseId":"db-books","itemId":"b1"}"""

internal open class SyncSocketCatchUpTest : SyncSocketHarness() {
    private suspend fun asked() = withTimeout(WAIT_MILLIS) { server.changesAsked.receive() }

    /** Waits for the server to answer the Books query until it was asked [count] times in all. */
    private suspend fun booksReadsReach(count: Int) {
        withTimeout(WAIT_MILLIS) { while (server.booksReads.get() < count) server.booksRead.receive() }
        assertEquals(count, server.booksReads.get())
    }

    /** A window connected once, with the Books page kept fresh after that connect. */
    private suspend fun connectedWithBooksKept(): OfflineWindow {
        server.syncChanges = { changesSince("100", reset = true) }
        server.start()
        signIn()
        val window = offlineWindow()
        window.socket.start()
        connection()
        assertEquals("", asked())
        everyTopicRaised()
        window.readBooks()
        window.readBooks()
        assertEquals(1, server.booksReads.get())
        return window
    }

    @Test fun `a reconnect whose catch-up names other items leaves the kept answers fresh`() = runBlocking<Unit> {
        val window = connectedWithBooksKept()
        whileTheSocketIsDown { server.syncChanges = { changesSince("200", reset = false, OTHER_ITEM) } }
        assertEquals("100", asked())
        window.readBooks()
        assertEquals(1, server.booksReads.get())
        window.socket.stop()
    }

    @Test fun `a reconnect whose catch-up names a kept item makes its answer stale`() = runBlocking<Unit> {
        val window = connectedWithBooksKept()
        whileTheSocketIsDown { server.syncChanges = { changesSince("200", reset = false, BOOK_ITEM) } }
        assertEquals("100", asked())
        window.readBooks()
        booksReadsReach(2)
        window.socket.stop()
    }

    @Test fun `a reconnect whose catch-up answers reset or fails makes every kept answer stale`() = runBlocking<Unit> {
        val window = connectedWithBooksKept()
        whileTheSocketIsDown { server.syncChanges = { changesSince("200", reset = true) } }
        assertEquals("100", asked())
        window.readBooks()
        booksReadsReach(2)

        whileTheSocketIsDown { server.syncChanges = null }
        assertEquals("200", asked())
        window.readBooks()
        booksReadsReach(3)

        // A failed catch-up keeps the cursor it had.
        whileTheSocketIsDown { server.syncChanges = { changesSince("300", reset = false) } }
        assertEquals("200", asked())
        window.socket.stop()
    }
}

/** [SyncSocketCatchUpTest] against a connect route that fails: every case holds as without the route. */
internal class SyncSocketCatchUpFailingConnectTest : SyncSocketCatchUpTest() {
    override fun breakConnect(server: FakeSyncServer) = server.failConnect()
}

internal class SyncSocketCatchUpUnreadableConnectTest : SyncSocketCatchUpTest() {
    override fun breakConnect(server: FakeSyncServer) = server.garbleConnect()
}

internal class SyncSocketCatchUpUnansweredConnectTest : SyncSocketCatchUpTest() {
    override val connectTimeoutMillis = 500L

    override fun breakConnect(server: FakeSyncServer) = server.stallConnect()
}

/** A connect answered by the one connect route. */
internal class SyncSocketConnectTest : SyncSocketHarness() {
    override val connectTimeoutMillis = 2_000L

    private fun tenant(id: String, cursor: String, reset: Boolean = false, version: String = "v1"): String {
        val space = if (id == "personal") "null" else server.spaceJson(id)
        return """{"tenant":"$id","space":$space,"cursor":"$cursor","reset":$reset,"changes":[],""" +
            """"schema":{"version":"$version","databases":[{"id":"db-books","key":"books","properties":[]}]},""" +
            """"error":null}"""
    }

    private fun failed(id: String) = """{"tenant":"$id","space":${server.spaceJson(id)},"cursor":null,""" +
        """"reset":false,"changes":null,"schema":null,"error":{"code":"internal"}}"""

    private fun reply(vararg tenants: String) = """{"tenants":[${tenants.joinToString(",")}]}"""

    private suspend fun asked() = withTimeout(WAIT_MILLIS) { server.connectsAsked.receive() }

    private fun requested(request: String) = server.requests.count { it == request }

    private suspend fun requestedAtLeast(request: String, count: Int) =
        withTimeout(WAIT_MILLIS) { while (requested(request) < count) delay(20) }

    private var session: DefaultWebSocketServerSession? = null

    private suspend fun connected(): OfflineWindow {
        server.start()
        signIn()
        val window = offlineWindow()
        window.socket.start()
        session = connection()
        everyTopicRaised()
        return window
    }

    /** The server closes the socket, [change] happens before the window connects again. */
    private suspend fun reconnect(change: () -> Unit = {}) {
        change()
        checkNotNull(session).close()
        session = connection()
        everyTopicRaised()
    }

    private suspend fun OfflineWindow.readBooksIn(space: String?) =
        (space?.let(api::inSpace) ?: api).send(HttpMethod.Post, BOOKS_QUERY, body = "{}")

    private fun booksReads(space: String) = server.spaceBooksReads[space]?.get() ?: 0

    @Test fun `a connect of twelve projects sends the app modules and one more request before the raise`() =
        runBlocking<Unit> {
            val spaces = (10..21).map { "cccccccc-0000-4000-8000-0000000000$it" }
            server.spaces = spaces
            server.connectReply = { reply(tenant("personal", "1"), *spaces.map { tenant(it, "2") }.toTypedArray()) }

            val window = connected()

            assertEquals(
                listOf("GET /api/app-modules", "GET /api/sync/connect"),
                server.requests.filterNot { it.endsWith("/api/schema") },
            )
            requestedAtLeast("GET /api/spaces/${spaces.last()}/api/schema", 1)
            window.socket.stop()
        }

    @Test fun `the cursors of an answer go out with the next connect and none of another account`() =
        runBlocking<Unit> {
            server.spaces = listOf(SPACE_A)
            server.connectReply = { reply(tenant("personal", "100"), tenant(SPACE_A, "200")) }
            val window = connected()
            assertEquals("", asked())

            reconnect()
            assertEquals("personal:100,$SPACE_A:200", asked())

            reconnect { storage.save(StoredSession("http://127.0.0.1:${server.port}", "other")) }
            assertEquals("", asked())
            window.socket.stop()
        }

    @Test fun `an answer that arrives after another account signed in leaves no cursor behind`() =
        runBlocking<Unit> {
            server.spaces = listOf(SPACE_A)
            server.connectReply = {
                storage.save(StoredSession("http://127.0.0.1:${server.port}", "other"))
                reply(tenant("personal", "100"), tenant(SPACE_A, "200"))
            }
            val window = connected()
            assertEquals("", asked())

            reconnect()

            assertEquals("", asked())
            window.socket.stop()
        }

    @Test fun `a reset, a failed and a new tenant are each told as they are`() = runBlocking<Unit> {
        server.spaces = listOf(SPACE_A, SPACE_B)
        server.connectReply = { reply(tenant("personal", "1"), tenant(SPACE_A, "2"), tenant(SPACE_B, "3")) }
        server.spaceChanges[SPACE_B] = { """{"cursor":"31","reset":false,"changes":[]}""" }
        val window = connected()
        val lost = mutableListOf<String>()
        scope.launch { window.api.lostSpaces.collect { lost += it } }
        listOf(null, SPACE_A, SPACE_B).forEach { window.readBooksIn(it) }
        val third = "dddddddd-0000-4000-8000-000000000001"
        server.requests.clear()

        reconnect {
            server.spaces = listOf(SPACE_A, SPACE_B, third)
            server.connectReply = {
                val first = tenant(SPACE_A, "12", reset = true)
                reply(tenant("personal", "11"), first, failed(SPACE_B), tenant(third, "14"))
            }
        }
        listOf(null, SPACE_A, SPACE_B).forEach { window.readBooksIn(it) }

        // A stale answer is shown at once and read again behind it.
        withTimeout(WAIT_MILLIS) { while (booksReads(SPACE_A) < 2) delay(20) }
        delay(QUIET_MILLIS)
        assertEquals(1, server.booksReads.get())
        assertEquals(2, booksReads(SPACE_A))
        assertEquals(1, booksReads(SPACE_B))
        assertEquals(1, requested("GET /api/spaces/$SPACE_B/api/sync/changes"))
        assertEquals(1, requested("GET /api/spaces/$SPACE_B/api/schema"))
        assertEquals(0, requested("GET /api/spaces/$SPACE_A/api/sync/changes"))
        assertEquals(emptyList(), lost)

        reconnect()
        assertEquals("", asked())
        asked()
        assertEquals("personal:11,$SPACE_A:12,$SPACE_B:31,$third:14", asked())
        window.socket.stop()
    }

    @Test fun `a gone space that is not answered about holds a connect only for its time limit`() =
        runBlocking<Unit> {
            server.spaces = listOf(SPACE_A)
            server.spaceProjects[SPACE_A] = "10000000-0000-4000-8000-000000000001"
            server.connectReply = { reply(tenant("personal", "1"), tenant(SPACE_A, "2")) }
            val window = connected()
            server.itemStallMillis = 2 * WAIT_MILLIS

            // Twice the limit of a connect's read, and well under the limit of a request without one.
            withTimeout(3 * connectTimeoutMillis) {
                reconnect { server.connectReply = { reply(tenant("personal", "3")) } }
            }

            assertTrue(server.requests.any { it.startsWith("GET /api/spaces/$SPACE_A/api/items/") })
            window.socket.stop()
        }

    @Test fun `an answer that is not of the tenants it names is read tenant by tenant`() = runBlocking<Unit> {
        server.spaces = listOf(SPACE_A)
        val personal = tenant("personal", "1")
        val space = tenant(SPACE_A, "2")
        server.connectReply = { reply(personal, space) }
        server.spaceChanges[SPACE_A] = { """{"cursor":"3","reset":false,"changes":[]}""" }
        val window = connected()
        val unreadable = listOf(
            reply(space),
            reply(personal, space, space),
            reply(personal, space.replace(server.spaceJson(SPACE_A), server.spaceJson(SPACE_B))),
            reply(personal, tenant(SPACE_A, "not-a-cursor")),
        )

        unreadable.forEach { answer ->
            server.requests.clear()
            reconnect { server.connectReply = { answer } }

            assertEquals(1, requested("GET /api/spaces"), answer)
            assertEquals(1, requested("GET /api/sync/changes"), answer)
        }
        window.socket.stop()
    }

    @Test fun `a connect stopped before its changes are applied sends its old cursors again`() =
        runBlocking<Unit> {
            server.spaces = listOf(SPACE_A)
            server.connectReply = { reply(tenant("personal", "100"), tenant(SPACE_A, "200")) }
            val window = connected()
            assertEquals("", asked())
            server.connectReply = { reply(tenant("personal", "101"), failed(SPACE_A)) }
            val socketStopped = CompletableDeferred<Unit>()
            server.spaceChanges[SPACE_A] = {
                socketStopped.await()
                """{"cursor":"201","reset":false,"changes":[]}"""
            }

            checkNotNull(session).close()
            connection()
            assertEquals("personal:100,$SPACE_A:200", asked())
            withTimeout(WAIT_MILLIS) { server.spaceChangesAsked.receive() }
            window.socket.stop()
            socketStopped.complete(Unit)
            window.socket.start()
            connection()

            assertEquals("personal:100,$SPACE_A:200", asked())
            window.socket.stop()
        }

    @Test fun `a space lost and joined again has its schema read again`() = runBlocking<Unit> {
        server.spaces = listOf(SPACE_A)
        server.connectReply = { reply(tenant("personal", "1"), tenant(SPACE_A, "2")) }
        val window = connected()
        requestedAtLeast("GET /api/spaces/$SPACE_A/api/schema", 1)
        listOf(emptyList(), listOf(SPACE_A)).forEach { listed ->
            server.spaces = listed
            checkNotNull(session).send(Frame.Text("""{"type":"spaces"}"""))
            everyTopicRaised()
        }
        server.requests.clear()

        reconnect()

        requestedAtLeast("GET /api/spaces/$SPACE_A/api/schema", 1)
        window.socket.stop()
    }

    @Test fun `a schema version new to the socket reads that tenants full schema once`() = runBlocking<Unit> {
        server.spaces = listOf(SPACE_A)
        server.connectReply = { reply(tenant("personal", "1"), tenant(SPACE_A, "2")) }
        val window = connected()
        requestedAtLeast("GET /api/spaces/$SPACE_A/api/schema", 1)
        assertEquals(1, requested("GET /api/schema"))

        server.requests.clear()
        reconnect {
            server.connectReply = { reply(tenant("personal", "3"), tenant(SPACE_A, "4", version = "v2")) }
        }
        requestedAtLeast("GET /api/spaces/$SPACE_A/api/schema", 1)
        delay(QUIET_MILLIS)

        assertEquals(1, requested("GET /api/spaces/$SPACE_A/api/schema"))
        assertEquals(0, requested("GET /api/schema"))
        window.socket.stop()
    }
}
