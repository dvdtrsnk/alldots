package cz.alldots.app.data

import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpMethod
import io.ktor.server.websocket.DefaultWebSocketServerSession
import io.ktor.websocket.Frame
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

private fun changesOf(cursor: String, vararg changes: String) =
    """{"cursor":"$cursor","reset":false,"changes":[${changes.joinToString(",")}]}"""

private const val NOTE_ITEM = """{"scope":"item","databaseId":"db-notes","itemId":"n1"}"""
private const val BOOK_CHANGE = """{"scope":"item","databaseId":"db-books","itemId":"b1"}"""

// In the space the database that is a notes database of the personal tenant is an events one.
private const val SPACE_SCHEMA = """{"databases":[{"databaseId":"db-notes","key":"events"}]}"""

private const val NOTIFIED_FRAME =
    """{"type":"notification","notification":{"id":"x1","userId":"u1","kind":"calendar_invitation"}}"""

private fun noteFrame(spaceId: String?): String {
    val space = spaceId?.let { """"spaceId":"$it",""" }.orEmpty()
    return """{$space"type":"invalidate","scope":"item","databaseId":"db-notes","itemId":"b1","op":"update",""" +
        """"updatedAt":"2026-11-20T10:00:00.000Z"}"""
}

internal open class SyncSocketSpacesTest : SyncSocketHarness() {
    private val spaceRaises = listOf(SPACE_A, SPACE_B).associateWith { space ->
        SyncTopic.entries.associateWith { Channel<Unit>(Channel.UNLIMITED) }.also { channels ->
            channels.forEach { (topic, channel) ->
                scope.launch { changes.changes(topic, Tenant.Space(space)).collect { channel.send(Unit) } }
            }
        }
    }

    private fun spaceRaised(space: String, topic: SyncTopic) = spaceRaises.getValue(space).getValue(topic)

    private fun pendingSpaceRaises(space: String, topic: SyncTopic): Int {
        var count = 0
        while (spaceRaised(space, topic).tryReceive().isSuccess) count += 1
        return count
    }

    private suspend fun everyTopicRaisedIn(space: String) =
        SyncTopic.entries.forEach { withTimeout(WAIT_MILLIS) { spaceRaised(space, it).receive() } }

    private suspend fun spacesAsked(count: Int) = withTimeout(WAIT_MILLIS) {
        List(count) { server.spaceChangesAsked.receive() }.toSet()
    }

    private suspend fun personalAsked() = withTimeout(WAIT_MILLIS) { server.changesAsked.receive() }

    private fun listSpaces(vararg spaces: String) {
        server.spaces = spaces.toList()
    }

    private suspend fun OfflineWindow.readBooksIn(space: String?) =
        (space?.let(api::inSpace) ?: api).send(HttpMethod.Post, BOOKS_QUERY, body = "{}")

    private fun spaceBooksReads(space: String) = server.spaceBooksReads[space]?.get() ?: 0

    private suspend fun OfflineWindow.keptBooks(space: String?) = store.answers.answer(
        accountKey(checkNotNull(storage.load())),
        ApiRequest(HttpMethod.Post, BOOKS_QUERY, body = "{}", space = space).key(),
    )

    private suspend fun waitFor(reads: () -> Int, count: Int) {
        withTimeout(WAIT_MILLIS) { while (reads() < count) delay(20) }
        assertEquals(count, reads())
    }

    /** A window connected to a server that lists both spaces, with a Books page kept in each tenant. */
    private suspend fun connectedWithBooksKept(): Pair<OfflineWindow, DefaultWebSocketServerSession> {
        listSpaces(SPACE_A, SPACE_B)
        server.syncChanges = { changesOf("100") }
        server.spaceChanges[SPACE_A] = { changesOf("11") }
        server.spaceChanges[SPACE_B] = { changesOf("21") }
        server.spaceSchemas[SPACE_A] = SPACE_SCHEMA
        server.start()
        signIn()
        val window = offlineWindow()
        window.socket.start()
        val session = connection()
        everyTopicRaised()
        everyTopicRaisedIn(SPACE_A)
        everyTopicRaisedIn(SPACE_B)
        listOf(null, SPACE_A, SPACE_B).forEach { space ->
            window.readBooksIn(space)
            window.readBooksIn(space)
        }
        assertEquals(1, server.booksReads.get())
        assertEquals(1, spaceBooksReads(SPACE_A))
        assertEquals(1, spaceBooksReads(SPACE_B))
        return window to session
    }

    @Test fun `a connect catches up the personal tenant and each space with a cursor of its own`() = runBlocking<Unit> {
        val (window, _) = connectedWithBooksKept()
        assertEquals("", personalAsked())
        assertEquals(setOf(SPACE_A to "", SPACE_B to ""), spacesAsked(2))

        whileTheSocketIsDown { }
        everyTopicRaisedIn(SPACE_A)
        everyTopicRaisedIn(SPACE_B)

        assertEquals("100", personalAsked())
        assertEquals(setOf(SPACE_A to "11", SPACE_B to "21"), spacesAsked(2))
        window.socket.stop()
    }

    @Test fun `a catch-up that names a kept item of a space makes the answers of that space stale only`() =
        runBlocking<Unit> {
            val (window, _) = connectedWithBooksKept()
            whileTheSocketIsDown {
                server.syncChanges = { changesOf("200", NOTE_ITEM) }
                server.spaceChanges[SPACE_A] = { changesOf("12", BOOK_CHANGE) }
                server.spaceChanges[SPACE_B] = { changesOf("22", NOTE_ITEM) }
            }

            window.readBooksIn(null)
            window.readBooksIn(SPACE_B)
            assertEquals(1, server.booksReads.get())
            assertEquals(1, spaceBooksReads(SPACE_B))
            window.readBooksIn(SPACE_A)
            waitFor({ spaceBooksReads(SPACE_A) }, 2)
            window.socket.stop()
        }

    @Test fun `a frame of a space makes stale and raises in that space only and a frame without one is as before`() =
        runBlocking<Unit> {
            val (window, session) = connectedWithBooksKept()
            SyncTopic.entries.forEach { topic ->
                pendingRaises(topic)
                listOf(SPACE_A, SPACE_B).forEach { pendingSpaceRaises(it, topic) }
            }

            session.send(Frame.Text(noteFrame(SPACE_A)))
            withTimeout(WAIT_MILLIS) { spaceRaised(SPACE_A, SyncTopic.CALENDAR).receive() }
            withTimeout(WAIT_MILLIS) { spaceRaised(SPACE_A, SyncTopic.ITEMS).receive() }
            assertEquals(0, pendingRaises(SyncTopic.ITEMS))
            assertEquals(0, pendingRaises(SyncTopic.CALENDAR))
            assertEquals(0, pendingSpaceRaises(SPACE_B, SyncTopic.ITEMS))
            window.readBooksIn(null)
            window.readBooksIn(SPACE_B)
            assertEquals(1, server.booksReads.get())
            assertEquals(1, spaceBooksReads(SPACE_B))
            window.readBooksIn(SPACE_A)
            waitFor({ spaceBooksReads(SPACE_A) }, 2)

            session.send(Frame.Text(noteFrame(null)))
            raised(SyncTopic.ITEMS)
            assertEquals(0, pendingRaises(SyncTopic.CALENDAR))
            assertEquals(0, pendingSpaceRaises(SPACE_A, SyncTopic.ITEMS))
            assertEquals(0, pendingSpaceRaises(SPACE_B, SyncTopic.ITEMS))
            window.readBooksIn(SPACE_A)
            window.readBooksIn(SPACE_B)
            assertEquals(2, spaceBooksReads(SPACE_A))
            assertEquals(1, spaceBooksReads(SPACE_B))
            window.readBooksIn(null)
            waitFor({ server.booksReads.get() }, 2)
            window.socket.stop()
        }

    private fun pageReads() =
        listOf(null, SPACE_A, SPACE_B).map { space -> server.pageReads[space.orEmpty()]?.get() ?: 0 }

    @Test fun `with note pages kept fresh the changes of the personal tenant are told over the same connection`() =
        runBlocking<Unit> {
            val (window, session) = connectedWithBooksKept()
            suspend fun readPages() = listOf(null, SPACE_A, SPACE_B).forEach { window.layer.pages.read(PAGE_ITEM, it) }
            readPages()
            readPages()
            assertEquals(listOf(1, 1, 1), pageReads())
            SyncTopic.entries.forEach { pendingRaises(it) }

            session.send(Frame.Text(noteFrame(null)))
            raised(SyncTopic.ITEMS)
            session.send(Frame.Text(NOTIFIED_FRAME))
            raised(SyncTopic.INVITATIONS)
            readPages()
            assertEquals(listOf(1, 1, 1), pageReads())
            assertNull(withTimeoutOrNull(QUIET_MILLIS) { server.connections.receive() })

            whileTheSocketIsDown { server.syncChanges = { changesOf("200", NOTE_ITEM) } }
            window.layer.pages.read(PAGE_ITEM, null)
            assertEquals(2, server.pageReads.getValue("").get())
            assertNull(withTimeoutOrNull(QUIET_MILLIS) { server.connections.receive() })
            window.socket.stop()
        }

    @Test fun `a space that is no longer listed at a connect is deleted with its cursor and a return starts anew`() =
        runBlocking<Unit> {
            val (window, _) = connectedWithBooksKept()
            val lost = Channel<String>(Channel.UNLIMITED)
            scope.launch { window.api.lostSpaces.collect { lost.send(it) } }
            assertEquals("", personalAsked())
            assertEquals(setOf(SPACE_A to "", SPACE_B to ""), spacesAsked(2))
            assertNotNull(window.keptBooks(SPACE_A))

            whileTheSocketIsDown { listSpaces(SPACE_B) }
            everyTopicRaisedIn(SPACE_B)

            assertEquals(SPACE_A, withTimeout(WAIT_MILLIS) { lost.receive() })
            assertNull(window.keptBooks(SPACE_A))
            assertNotNull(window.keptBooks(null))
            assertNotNull(window.keptBooks(SPACE_B))
            assertEquals("100", personalAsked())
            assertEquals(setOf(SPACE_B to "21"), spacesAsked(1))
            assertNull(withTimeoutOrNull(QUIET_MILLIS) { lost.receive() })

            whileTheSocketIsDown { listSpaces(SPACE_A, SPACE_B) }
            everyTopicRaisedIn(SPACE_A)
            assertEquals("100", personalAsked())
            assertEquals(setOf(SPACE_A to "", SPACE_B to "21"), spacesAsked(2))
            window.socket.stop()
        }
}

/** [SyncSocketSpacesTest] against a connect route that fails: every case holds as without the route. */
internal class SyncSocketSpacesFailingConnectTest : SyncSocketSpacesTest() {
    override fun breakConnect(server: FakeSyncServer) = server.failConnect()
}

internal class SyncSocketSpacesUnreadableConnectTest : SyncSocketSpacesTest() {
    override fun breakConnect(server: FakeSyncServer) = server.garbleConnect()
}

internal class SyncSocketSpacesUnansweredConnectTest : SyncSocketSpacesTest() {
    override val connectTimeoutMillis = 500L

    override fun breakConnect(server: FakeSyncServer) = server.stallConnect()
}
