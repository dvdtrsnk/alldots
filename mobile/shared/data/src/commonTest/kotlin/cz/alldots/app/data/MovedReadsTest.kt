package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.FollowsMovedItems
import cz.alldots.app.domain.MovedItem
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val TO_SHARED = MovedItem(MOVED_TASK, Tenant.Personal, Tenant.Space(FIRST_SPACE))

@OptIn(ExperimentalCoroutinesApi::class)
class MovedReadsTest : MovedItemsFixture() {
    @Test fun `a read told its item moved fails as unavailable forgets the kept answer and tells each time`() =
        runTest {
            val device = MovedDevice(this)
            var told = 0
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler), CoroutineStart.UNDISPATCHED) {
                device.layer.changes.collect { told += 1 }
            }
            device.item(MOVED_TASK)
            server.share()
            device.layer.frameArrived()

            val again = device.item(MOVED_TASK)
            runCurrent()
            assertIs<ApiResponse.Success>(again, "the kept answer is given while it is read again")
            assertTrue(told > 0)
            val key = ApiRequest(HttpMethod.Get, "/api/items/$MOVED_TASK").key()
            assertNull(device.layer.store.answers.answer(account, key))

            val answer = assertIs<ApiResponse.Failure>(device.item(MOVED_TASK))
            assertEquals(FailureKind.UNAVAILABLE, answer.kind)
            assertEquals(410, answer.status)
            device.item(MOVED_TASK)
            runCurrent()
            assertEquals(listOf(TO_SHARED, TO_SHARED, TO_SHARED), device.moves.toList())
        }

    @Test fun `a query told that an item moved fails as unavailable and tells`() = runTest {
        val device = MovedDevice(this)
        server.share()
        server.queryMoved = MOVED_TASK
        val path = "/api/databases/${databaseId("tasks", null)}/query"

        val answer = device.at(null).send(HttpMethod.Post, path, body = "{}")
        runCurrent()

        assertEquals(FailureKind.UNAVAILABLE, assertIs<ApiResponse.Failure>(answer).kind)
        assertEquals(listOf(TO_SHARED), device.moves.toList())
    }

    @Test fun `a gone answer that names no move is unreadable and moves nothing`() = runTest {
        val bodies = listOf(
            """{"error":{"code":"item_moved","details":{"itemId":"$MOVED_TASK"}}}""",
            """{"error":{"code":"item_moved","details":{"itemId":"$MOVED_TASK","spaceId":"nope"}}}""",
            """{"error":{"code":"item_moved","details":{"spaceId":null}}}""",
            """{"error":{"code":"other"}}""",
        )
        for (body in bodies) {
            val answer = assertIs<ApiResponse.Failure>(answerOf(410, body, null, null))
            assertEquals(FailureKind.INVALID_DATA, answer.kind, body)
            assertNull(answer.itemMoved())
        }
    }

    @Test fun `only a tenant the header names is read from it`() {
        assertEquals(MovedTo(null), movedTo("personal"))
        assertEquals(MovedTo(FIRST_SPACE), movedTo(FIRST_SPACE))
        assertNull(movedTo("elsewhere"))
        assertNull(movedTo(null))
    }

    @Test fun `an upload answered from another tenant records the move and goes once to the old address`() = runTest {
        val device = MovedDevice(this)
        server.share()

        device.own.upload("/api/tasks/$MOVED_TASK/audio", RawBody("audio/mp4", byteArrayOf(1)), emptyList())
        runCurrent()

        assertEquals(listOf(TO_SHARED), device.moves.toList())
        assertEquals(1, server.requests.count { it.path.endsWith("/audio") && it.space == null })
    }

    @Test fun `the list of spaces read for an unknown space does not hold the request`() = runTest {
        server.share()
        val device = MovedDevice(this)

        val answer = device.item(MOVED_TASK)

        assertIs<ApiResponse.Failure>(answer)
        assertTrue(server.requests.none { it.path == "/api/spaces" })
        runCurrent()
        assertTrue(server.requests.any { it.path == "/api/spaces" })
    }

    @Test fun `a read of an undo step follows the item and names this tenant's databases`() = runTest {
        val device = MovedDevice(this)
        server.share()

        val plain = device.item(MOVED_TASK)
        val followed = withContext(FollowsMovedItems) { device.item(MOVED_TASK) }

        assertEquals(410, assertIs<ApiResponse.Failure>(plain).status)
        val body = assertIs<ApiResponse.Success>(followed).body
        assertEquals(databaseId("tasks", null), parseJsonObject(body)?.text("databaseId"))
    }

    @Test fun `a followed read keeps the move only when the other tenant gives no usable answer`() = runTest {
        for ((there, expected) in listOf(404 to FailureKind.NOT_FOUND, 503 to FailureKind.UNAVAILABLE)) {
            with(MovedReadsTest()) {
                val device = MovedDevice(this@runTest)
                server.share()
                server.readAnswer = there

                val answer = withContext(FollowsMovedItems) { device.item(MOVED_TASK) }

                val failure = assertIs<ApiResponse.Failure>(answer)
                assertEquals(expected, failure.kind, "$there")
                assertEquals(if (there == 404) 404 else 410, failure.status, "$there")
            }
        }
    }

    @Test fun `a reader that goes away as it learns of a move leaves the move applied`() = runTest {
        val device = MovedDevice(this)
        device.disconnect()
        device.layer.observed(UNANSWERED)
        device.rename(MOVED_TASK, "Mine")
        server.reachable = true
        server.writesDown = true
        server.share()
        var reader: Job? = null
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler), CoroutineStart.UNDISPATCHED) {
            device.own.movedItems.collect { reader?.cancel() }
        }

        reader = launch { device.item(MOVED_TASK) }
        runCurrent()

        assertTrue(reader.isCancelled)
        assertEquals(listOf<String?>(FIRST_SPACE), device.queued().writes.map { it.shownIn })
    }
}
