package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds

private const val OLD_LIST = """{"items":[{"id":"i1","databaseId":"d1","properties":{"name":"Old"}}]}"""

/** A write the device shows stays shown after the server acknowledged it, until a read made after it replaces it. */
@OptIn(ExperimentalCoroutinesApi::class)
class QueueAcknowledgedTest : QueueReplayFixture() {
    private val list = ApiRequest(HttpMethod.Post, "/api/databases/d1/query", body = "{}")
    private val itemRead = ApiRequest(HttpMethod.Get, "/api/items/i1")

    private suspend fun OfflineLayer.read(request: ApiRequest, answer: suspend () -> ApiResponse) =
        read(QUEUE_SESSION, request) { answer() }

    /** A read that goes out behind an answer given at once and is never answered. */
    private suspend fun OfflineLayer.readKept(request: ApiRequest) =
        read(request) { CompletableDeferred<ApiResponse>().await() }

    private fun items(answer: ApiResponse): List<JsonObject> =
        Json.parseToJsonElement(assertIs<ApiResponse.Success>(answer).body).jsonObject.getValue("items").jsonArray
            .map { it.jsonObject }

    private fun names(answer: ApiResponse): List<String> =
        items(answer).map { it.getValue("properties").jsonObject.getValue("name").jsonPrimitive.content }

    /** Sends what is queued with [sender] until the queue is empty. */
    private fun TestScope.replay(layer: OfflineLayer, sender: FakeSender) {
        layer.writes.attach(sender)
        runCurrent()
    }

    @Test fun `an acknowledged write is still shown in an answer kept before it`() = runTest {
        val layer = layer()
        layer.read(list) { success(OLD_LIST) }
        layer.write(patch)
        replay(layer, FakeSender(account))
        assertTrue(layer.queued().writes.isEmpty())
        assertEquals(listOf("A"), names(layer.readKept(list)))
    }

    @Test fun `an answer whose request went out after the acknowledgement shows the server's value`() = runTest {
        val layer = layer()
        layer.write(patch)
        replay(layer, FakeSender(account))
        val read = layer.read(itemRead) { success("""{"id":"i1","databaseId":"d1","properties":{"name":"B"}}""") }
        val body = Json.parseToJsonElement(assertIs<ApiResponse.Success>(read).body).jsonObject
        assertEquals("B", body.getValue("properties").jsonObject.getValue("name").jsonPrimitive.content)
    }

    @Test fun `a refused write is no longer shown`() = runTest {
        val layer = layer()
        layer.read(list) { success(OLD_LIST) }
        layer.write(patch)
        assertEquals(listOf("A"), names(layer.readKept(list)))
        replay(layer, FakeSender(account).apply { answer = { failure(400, FailureKind.REJECTED) } })
        assertEquals(listOf("Old"), names(layer.readKept(list)))
    }

    @Test fun `an acknowledged create is shown once under the server's id`() = runTest {
        val layer = layer()
        layer.write(create)
        layer.read(list) { success("""{"items":[{"id":"s1","databaseId":"d1","properties":{"name":"T"}}]}""") }
        replay(layer, FakeSender(account).apply { answer = { success("""{"id":"s1"}""", 201) } })
        assertEquals(listOf("s1"), items(layer.readKept(list)).map { it.getValue("id").jsonPrimitive.content })
    }

    @Test fun `what an answer kept before an acknowledgement shows is found again after a restart`() = runTest {
        val first = layer()
        first.read(list) { success(OLD_LIST) }
        first.write(patch)
        replay(first, FakeSender(account))
        assertEquals(listOf("A"), names(layer().readKept(list)))
    }

    @Test fun `the queue remembers only the newest acknowledged writes`() = runTest {
        val layer = layer()
        repeat(MAX_SETTLED_WRITES + 2) { layer.write(patch) }
        replay(layer, FakeSender(account))
        val queued = layer.queued()
        assertEquals(MAX_SETTLED_WRITES, queued.settled.size)
        assertEquals((MAX_SETTLED_WRITES + 2).toLong(), queued.acknowledged)
        assertEquals(queued.acknowledged, queued.settled.last().seq)
    }

    @Test fun `waiting for the queue returns at once when nothing waits or the device is offline`() = runTest {
        val layer = layer()
        layer.writes.drained()
        layer.write(patch)
        offline(layer)
        layer.writes.drained()
    }

    @Test fun `waiting for the queue returns once the writes reached the server`() = runTest {
        val layer = layer()
        val gate = CompletableDeferred<Unit>()
        layer.write(patch)
        layer.writes.attach(
            FakeSender(account).apply {
                answer = {
                    gate.await()
                    success()
                }
            },
        )
        val waiting = async { layer.writes.drained() }
        runCurrent()
        assertFalse(waiting.isCompleted)
        gate.complete(Unit)
        runCurrent()
        assertTrue(waiting.isCompleted)
    }

    @Test fun `waiting for the queue gives up after ten seconds`() = runTest {
        val layer = layer()
        layer.write(patch)
        layer.writes.attach(FakeSender(account).apply { answer = { CompletableDeferred<ApiResponse>().await() } })
        val waiting = async { layer.writes.drained() }
        advanceTimeBy(QUEUED_WRITE_WAIT - 1.milliseconds)
        assertFalse(waiting.isCompleted)
        advanceTimeBy(2.milliseconds)
        assertTrue(waiting.isCompleted)
    }
}
