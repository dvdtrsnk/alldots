package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxItemRefusal
import cz.alldots.app.domain.ChangeKind
import cz.alldots.app.domain.RefusedChange
import io.ktor.http.HttpMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** A change the server refused is shown with what it was, and can be sent once more or forgotten. */
@OptIn(ExperimentalCoroutinesApi::class)
class QueueRefusedTest : QueueReplayFixture() {
    private val refusing = FakeSender(account).apply { answer = { failure(400, FailureKind.REJECTED) } }

    @Test fun `a refused change is listed with the title its item had what it did and why`() = runTest {
        val layer = layer()
        layer.read(QUEUE_SESSION, ApiRequest(HttpMethod.Get, "/api/items/i1")) {
            success("""{"id":"i1","databaseId":"d1","properties":{"name":"Call"}}""")
        }
        layer.write(patch)
        layer.write(create)
        layer.write(ApiRequest(HttpMethod.Delete, "/api/items/i9"))
        layer.writes.attach(refusing)
        runCurrent()
        val status = layer.status.first()
        val ids = layer.queued().failures.map { it.id }
        assertEquals(
            listOf(
                RefusedChange(ids[0], "Call", ChangeKind.CHANGED, FailureKind.REJECTED),
                RefusedChange(ids[1], "T", ChangeKind.CREATED, FailureKind.REJECTED),
                RefusedChange(ids[2], null, ChangeKind.DELETED, FailureKind.REJECTED),
            ),
            status.refused,
        )
        assertEquals(3, status.failed)
    }

    @Test fun `a change and a delete refused with 403 are listed as rejected and the replay goes on`() = runTest {
        val layer = layer()
        layer.write(patch)
        layer.write(ApiRequest(HttpMethod.Delete, "/api/items/i9"))
        val sender = FakeSender(account).apply { answer = { failure(403, FailureKind.UNAUTHORIZED) } }
        layer.writes.attach(sender)
        runCurrent()

        assertEquals(
            listOf(
                ChangeKind.CHANGED to FailureKind.REJECTED,
                ChangeKind.DELETED to FailureKind.REJECTED,
            ),
            layer.status.first().refused.map { it.kind to it.reason },
        )
        assertTrue(layer.queued().writes.isEmpty())
    }

    @Test fun `a waiting change of an Inbox item refused over its card in a space is listed with that reason`() =
        runTest {
            val layer = layer()
            layer.write(ApiRequest(HttpMethod.Patch, "/api/inbox/items/i1", body = """{"text":"New"}"""))
            layer.write(ApiRequest(HttpMethod.Delete, "/api/inbox/items/i2"))
            layer.write(ApiRequest(HttpMethod.Patch, "/api/inbox/items/i3", body = """{"text":"New"}"""))
            val sender = FakeSender(account).apply {
                answer = { request ->
                    val code = if (request.path.endsWith("i3")) "version_conflict" else "inbox_card_in_space"
                    ApiResponse.Failure(FailureKind.REJECTED, 409, """{"error":{"code":"$code","message":"No"}}""")
                }
            }
            layer.writes.attach(sender)
            runCurrent()

            assertEquals(
                listOf(InboxItemRefusal.CARD_IN_SPACE, InboxItemRefusal.CARD_ENTERING_SPACE, null),
                layer.status.first().refused.map { it.inboxItem },
            )
            assertTrue(layer.queued().writes.isEmpty())
        }

    @Test fun `an ended session stops the replay and refuses nothing`() = runTest {
        val layer = layer()
        layer.write(patch)
        layer.write(create)
        val sender = FakeSender(account).apply { answer = { failure(401, FailureKind.UNAUTHORIZED) } }
        layer.writes.attach(sender)
        runCurrent()

        assertEquals(1, sender.sent.size)
        assertEquals(2, layer.queued().writes.size)
        assertTrue(layer.queued().failures.isEmpty())
    }

    @Test fun `a retried change is sent once more and its failure is forgotten`() = runTest {
        val layer = layer()
        layer.write(patch)
        val sender = refusing
        layer.writes.attach(sender)
        runCurrent()
        val id = layer.queued().failures.single().id
        sender.answer = { success() }
        layer.retry(id)
        runCurrent()
        val queued = layer.queued()
        assertTrue(queued.failures.isEmpty())
        assertTrue(queued.writes.isEmpty())
        assertEquals(listOf(patch.path, patch.path), sender.sent.map { it.path })
        assertEquals(1L, queued.acknowledged)
    }

    @Test fun `a retried create is no longer dropped so a change queued after it names its new id`() = runTest {
        val layer = layer()
        val made = layer.write(create)
        layer.writes.attach(refusing)
        runCurrent()
        val madeId = (made as ApiResponse.Success).body.substringAfter("\"id\":\"").substringBefore('"')
        val sender = FakeSender(account).apply {
            answer = { request ->
                if (request.method == HttpMethod.Post) success("""{"id":"s1"}""", 201) else success()
            }
        }
        layer.writes.attach(sender)
        layer.retry(layer.queued().failures.single().id)
        layer.write(ApiRequest(HttpMethod.Patch, "/api/items/$madeId", body = """{"properties":{"name":"U"}}"""))
        runCurrent()
        assertEquals(listOf("/api/databases/d1/items", "/api/items/s1"), sender.sent.map { it.path })
        assertTrue(layer.queued().failures.isEmpty())
    }

    @Test fun `a discarded change is forgotten and nothing is sent`() = runTest {
        val layer = layer()
        layer.write(patch)
        layer.write(create)
        layer.writes.attach(refusing)
        runCurrent()
        val failures = layer.queued().failures
        layer.discard(failures.first().id)
        assertEquals(listOf(failures.last()), layer.queued().failures)
        assertEquals(2, refusing.sent.size)
    }

    @Test fun `retrying or discarding a change that is not recorded changes nothing`() = runTest {
        val layer = layer()
        layer.write(patch)
        layer.writes.attach(refusing)
        runCurrent()
        val before = layer.queued()
        layer.retry("unknown")
        layer.discard("unknown")
        assertEquals(before, layer.queued())
    }
}
