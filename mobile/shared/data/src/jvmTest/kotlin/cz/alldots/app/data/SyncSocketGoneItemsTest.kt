package cz.alldots.app.data

import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.websocket.DefaultWebSocketServerSession
import io.ktor.websocket.Frame
import io.ktor.websocket.close
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

private const val FIRST_ITEM = "11111111-0000-4000-8000-000000000001"
private const val SECOND_ITEM = "11111111-0000-4000-8000-000000000002"

/** The items of a space the server says are gone, through the real socket and offline layer. */
internal class SyncSocketGoneItemsTest : SyncSocketHarness() {
    override val connectTimeoutMillis = 2_000L

    /** What the next connects answer for the space: whether its changes are unknown and which items it names. */
    @Volatile private var reset = false

    @Volatile private var changed: List<String> = emptyList()

    private var session: DefaultWebSocketServerSession? = null
    private val gone = Channel<SpaceItem>(Channel.UNLIMITED)

    private fun tenant(id: String): String {
        val space = if (id == "personal") "null" else server.spaceJson(id)
        val named = if (id == SPACE_A) changed else emptyList()
        val changes = named.joinToString(",") { """{"scope":"item","databaseId":"db-books","itemId":"$it"}""" }
        return """{"tenant":"$id","space":$space,"cursor":"5","reset":${id == SPACE_A && reset},""" +
            """"changes":[$changes],"schema":{"version":"v1","databases":[]},"error":null}"""
    }

    private suspend fun connected(): OfflineWindow {
        server.spaces = listOf(SPACE_A)
        server.connectReply = { """{"tenants":[${tenant("personal")},${tenant(SPACE_A)}]}""" }
        server.start()
        signIn()
        val window = offlineWindow()
        scope.launch { window.socket.goneItems.collect { gone.send(it) } }
        window.socket.start()
        session = connection()
        everyTopicRaised()
        return window
    }

    private suspend fun reconnect(change: () -> Unit) {
        change()
        checkNotNull(session).close()
        session = connection()
        everyTopicRaised()
    }

    private suspend fun frame(text: String) = checkNotNull(session).send(Frame.Text(text))

    private suspend fun told() = withTimeout(WAIT_MILLIS) { gone.receive() }

    private suspend fun toldNothingMore() = assertNull(withTimeoutOrNull(QUIET_MILLIS) { gone.receive() })

    private fun reads(item: String) = server.requests.count { it == "GET /api/spaces/$SPACE_A/api/items/$item" }

    private suspend fun readAtLeast(item: String, count: Int) =
        withTimeout(WAIT_MILLIS) { while (reads(item) < count) delay(20) }

    private fun deletedFrame(space: String?, item: String): String {
        val tenant = space?.let { """"spaceId":"$it",""" }.orEmpty()
        return """{$tenant"type":"invalidate","scope":"item","databaseId":"db-books","itemId":"$item",""" +
            """"op":"delete","updatedAt":"2026-11-23T10:00:00Z"}"""
    }

    @Test fun `a frame tells a deleted item of a space and none of the person's own`() = runBlocking<Unit> {
        val window = connected()

        frame(deletedFrame(null, FIRST_ITEM))
        frame(deletedFrame(SPACE_A, SECOND_ITEM))

        assertEquals(SpaceItem(SPACE_A, SECOND_ITEM), told())
        toldNothingMore()
        window.socket.stop()
    }

    @Test fun `only a 404 of the read of an item of a space tells it gone`() = runBlocking<Unit> {
        val window = connected()
        val space = window.api.inSpace(SPACE_A)
        server.itemStatuses[FIRST_ITEM] = HttpStatusCode.NotFound
        server.itemStatuses[SECOND_ITEM] = HttpStatusCode.Gone

        window.api.send(HttpMethod.Get, "/api/items/$FIRST_ITEM")
        space.send(HttpMethod.Get, "/api/items/$SECOND_ITEM")
        space.send(HttpMethod.Get, "/api/databases/db-books/items")
        space.send(HttpMethod.Get, "/api/items/$FIRST_ITEM")

        assertEquals(SpaceItem(SPACE_A, FIRST_ITEM), told())
        toldNothingMore()
        window.socket.stop()
    }

    @Test fun `an item that moved out of the space is not told as gone`() = runBlocking<Unit> {
        val window = connected()

        frame("""{"spaceId":"$SPACE_A","type":"doc:moved","docId":"d","itemId":"$FIRST_ITEM","movedTo":null}""")
        frame(deletedFrame(SPACE_A, FIRST_ITEM))
        frame(deletedFrame(SPACE_A, SECOND_ITEM))

        assertEquals(SpaceItem(SPACE_A, SECOND_ITEM), told())
        toldNothingMore()
        window.socket.stop()
    }

    @Test fun `a 404 of an item of a space the person lost is not told`() = runBlocking<Unit> {
        val window = connected()
        server.spaces = emptyList()
        server.itemStatuses[FIRST_ITEM] = HttpStatusCode.NotFound

        window.api.inSpace(SPACE_A).send(HttpMethod.Get, "/api/items/$FIRST_ITEM")

        toldNothingMore()
        window.socket.stop()
    }

    @Test fun `a connect reads the named items it names, or all of a space it cannot tell`() = runBlocking<Unit> {
        val cases = listOf<Pair<String, () -> Unit>>(
            "names both" to { changed = listOf(FIRST_ITEM, SECOND_ITEM) },
            "answers reset" to { reset = true },
        )
        val window = connected()
        server.itemStatuses[SECOND_ITEM] = HttpStatusCode.OK
        window.socket.keepsNamesOf(setOf(SpaceItem(SPACE_A, FIRST_ITEM), SpaceItem(SPACE_A, SECOND_ITEM)))
        for ((name, change) in cases) {
            val before = reads(SECOND_ITEM)
            server.itemStatuses[FIRST_ITEM] = HttpStatusCode.NotFound

            reconnect {
                changed = emptyList()
                reset = false
                change()
            }

            assertEquals(SpaceItem(SPACE_A, FIRST_ITEM), told(), name)
            readAtLeast(SECOND_ITEM, before + 1)
            toldNothingMore()
        }
        window.socket.stop()
    }

    @Test fun `a connect that names neither item reads neither`() = runBlocking<Unit> {
        val window = connected()
        window.socket.keepsNamesOf(setOf(SpaceItem(SPACE_A, FIRST_ITEM), SpaceItem(SPACE_A, SECOND_ITEM)))

        reconnect { changed = listOf("11111111-0000-4000-8000-000000000009") }
        toldNothingMore()

        assertEquals(0, reads(FIRST_ITEM) + reads(SECOND_ITEM))
        window.socket.stop()
    }

    @Test fun `a read with no answer is made again on the next connect whatever it names`() = runBlocking<Unit> {
        val window = connected()
        window.socket.keepsNamesOf(setOf(SpaceItem(SPACE_A, FIRST_ITEM)))
        server.itemStatuses[FIRST_ITEM] = HttpStatusCode.ServiceUnavailable
        reconnect { changed = listOf(FIRST_ITEM) }
        readAtLeast(FIRST_ITEM, 1)
        toldNothingMore()

        // Nor does a refused or a timed out read say anything about the item.
        for (status in listOf(HttpStatusCode.Forbidden, HttpStatusCode.RequestTimeout)) {
            val unanswered = reads(FIRST_ITEM)
            reconnect {
                changed = emptyList()
                server.itemStatuses[FIRST_ITEM] = status
            }
            readAtLeast(FIRST_ITEM, unanswered + 1)
            toldNothingMore()
        }

        reconnect {
            changed = emptyList()
            server.itemStatuses[FIRST_ITEM] = HttpStatusCode.NotFound
        }

        assertEquals(SpaceItem(SPACE_A, FIRST_ITEM), told())
        val answered = reads(FIRST_ITEM)
        reconnect {}
        toldNothingMore()
        assertEquals(answered, reads(FIRST_ITEM))
        window.socket.stop()
    }

    @Test fun `a named item that answers 410 is settled and not told`() = runBlocking<Unit> {
        val window = connected()
        window.socket.keepsNamesOf(setOf(SpaceItem(SPACE_A, FIRST_ITEM)))
        server.itemStatuses[FIRST_ITEM] = HttpStatusCode.Gone
        reconnect { changed = listOf(FIRST_ITEM) }
        readAtLeast(FIRST_ITEM, 1)
        val answered = reads(FIRST_ITEM)

        reconnect { changed = emptyList() }
        toldNothingMore()

        assertEquals(answered, reads(FIRST_ITEM))
        window.socket.stop()
    }
}
