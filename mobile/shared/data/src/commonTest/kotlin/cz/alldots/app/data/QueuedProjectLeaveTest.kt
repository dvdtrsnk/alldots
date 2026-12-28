package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import io.ktor.http.HttpMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

/**
 * What the ordered queue holds and replays when a project leaves its parent for a section of the all-projects list
 * without a connection: the two writes of the move, the clearing of the `parent` relation and then the change of the
 * tags, which the queue keeps in the order they were made and answers as done until the server can be reached.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class QueuedProjectLeaveTest : QueueReplayFixture() {
    private val clearParent = ApiRequest(
        HttpMethod.Put,
        "/api/items/p2/relations/parent",
        body = """{"targetItemId":null}""",
    )
    private val changeTags = ApiRequest(
        HttpMethod.Patch,
        "/api/items/p2",
        body = """{"properties":{"tags":["b"]},"ifVersion":"v2"}""",
    )

    /** Queues the two writes of a move while the device is offline and attaches [sender] to replay them. */
    private suspend fun TestScope.queued(sender: FakeSender): OfflineLayer {
        val layer = layer()
        offline(layer)
        assertIs<ApiResponse.Success>(layer.write(clearParent))
        assertIs<ApiResponse.Success>(layer.write(changeTags))
        layer.writes.attach(sender)
        layer.observed(success())
        runCurrent()
        return layer
    }

    @Test fun `both writes of the move wait in the queue in the order they were made and answer as done`() = runTest {
        val layer = layer()
        offline(layer)

        assertEquals(QueuedRoute.SET_RELATION, QueuedRoute.of(clearParent.method, clearParent.path))
        assertEquals(QueuedRoute.PATCH_ITEM, QueuedRoute.of(changeTags.method, changeTags.path))
        assertIs<ApiResponse.Success>(layer.write(clearParent))
        assertIs<ApiResponse.Success>(layer.write(changeTags))

        assertEquals(
            listOf("PUT" to "/api/items/p2/relations/parent", "PATCH" to "/api/items/p2"),
            layer.queued().writes.map { it.method to it.path },
        )
        assertEquals(2, layer.writes.status.value.waiting)
    }

    @Test fun `the writes go to the server in the same order and the tags keep the version they were read at`() =
        runTest {
            val sender = FakeSender(account)
            val layer = queued(sender)

            assertEquals(
                listOf("/api/items/p2/relations/parent", "/api/items/p2"),
                sender.sent.map { it.path },
            )
            assertEquals("""{"targetItemId":null}""", sender.sent.first().body)
            assertEquals("""{"properties":{"tags":["b"]},"ifVersion":"v2"}""", sender.sent.last().body)
            assertTrue(layer.queued().writes.isEmpty())
            assertTrue(layer.queued().failures.isEmpty())
        }

    @Test fun `a clearing the server refuses is dropped on its own and the tags are still written`() = runTest {
        val sender = FakeSender(account).apply {
            answer = { request ->
                if (request.method == HttpMethod.Put) failure(400, FailureKind.REJECTED) else success()
            }
        }
        val layer = queued(sender)

        assertEquals(listOf(HttpMethod.Put, HttpMethod.Patch), sender.sent.map { it.method })
        assertTrue(layer.queued().writes.isEmpty())
        assertEquals(listOf(QueuedRoute.SET_RELATION.template), layer.queued().failures.map { it.route })
    }

    @Test fun `tags the server refuses leave the clearing written and drop only themselves`() = runTest {
        val sender = FakeSender(account).apply {
            answer = { request ->
                if (request.method == HttpMethod.Patch) failure(400, FailureKind.REJECTED) else success()
            }
        }
        val layer = queued(sender)

        assertEquals(listOf(HttpMethod.Put, HttpMethod.Patch), sender.sent.map { it.method })
        assertTrue(layer.queued().writes.isEmpty())
        assertEquals(listOf(QueuedRoute.PATCH_ITEM.template), layer.queued().failures.map { it.route })
    }

    @Test fun `a server that cannot be reached keeps both writes for the next replay in order`() = runTest {
        val sender = FakeSender(account).apply { answer = { UNANSWERED } }
        val layer = queued(sender)

        assertTrue(sender.sent.isNotEmpty() && sender.sent.all { it.method == HttpMethod.Put })
        assertEquals(
            listOf("/api/items/p2/relations/parent", "/api/items/p2"),
            layer.queued().writes.map { it.path },
        )
    }
}
