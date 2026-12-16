package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

private const val APP_MODULE_DISABLED =
    """{"error":{"code":"app_module_disabled","message":"Database d1 is closed."}}"""

@OptIn(ExperimentalCoroutinesApi::class)
class QueueReplayTest : QueueReplayFixture() {

    @Test fun `a write that reached the server or waits in the queue tells an owner without a window`() = runTest {
        val layer = layer()
        val owner = signals(layer)
        layer.write(patch) { success() }
        assertEquals(1, owner())
        offline(layer)
        val beforeQueued = owner()
        layer.write(patch)
        assertEquals(beforeQueued + 1, owner())
    }

    @Test fun `a refused direct write tells an owner without a window nothing`() = runTest {
        val layer = layer()
        val owner = signals(layer)
        layer.write(direct) { failure(400, FailureKind.REJECTED) }
        assertEquals(0, owner())
    }

    @Test fun `a write sent directly returns the server's answer and queues nothing`() = runTest {
        val layer = layer()
        val answer = success("""{"server":true}""")
        assertEquals(answer, layer.write(direct) { answer })
        assertTrue(layer.queued().writes.isEmpty())
    }

    @Test fun `a refused direct write is returned as it came and queues nothing`() = runTest {
        val layer = layer()
        val refused = failure(400, FailureKind.REJECTED)
        assertEquals(refused, layer.write(direct) { refused })
        assertTrue(layer.queued().writes.isEmpty())
    }

    @Test fun `a direct write without an answer waits in the queue and answers the made-up answer`() = runTest {
        val layer = layer()
        assertEquals(success(), layer.write(direct))
        assertEquals(listOf(direct.path), layer.queued().writes.map { it.path })
        assertEquals(1, layer.writes.status.value.waiting)
    }

    @Test fun `a write the device shows is queued and answered at once with a connection`() = runTest {
        val layer = layer()
        var transmitted = 0
        val answer = assertIs<ApiResponse.Success>(
            layer.write(patch) {
                transmitted += 1
                success()
            },
        )
        assertEquals(0, transmitted)
        assertEquals("i1", Json.parseToJsonElement(answer.body).jsonObject.getValue("id").jsonPrimitive.content)
        assertEquals(listOf("/api/items/i1"), layer.queued().writes.map { it.path })
        assertEquals(1, layer.writes.status.value.waiting)
    }

    @Test fun `a direct write answered with a server error or a throttle waits in the queue`() = runTest {
        val layer = layer()
        layer.write(direct) { failure(503, FailureKind.UNAVAILABLE) }
        layer.write(direct) { failure(429, FailureKind.UNAVAILABLE) }
        assertEquals(2, layer.queued().writes.size)
    }

    @Test fun `offline a write is queued at once without going out`() = runTest {
        val layer = layer()
        offline(layer)
        var transmitted = 0
        layer.write(patch) {
            transmitted += 1
            success()
        }
        assertEquals(0, transmitted)
        assertEquals(1, layer.queued().writes.size)
    }

    @Test fun `behind a waiting write the caller gets its own answer from the server`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(create)
        val gate = CompletableDeferred<Unit>()
        val sender = FakeSender(account).apply {
            answer = { request ->
                if (request.path.endsWith("/items")) gate.await()
                when (request.method) {
                    HttpMethod.Post -> success("""{"id":"s1"}""", 201)
                    else -> success("""{"server":true}""")
                }
            }
        }
        layer.writes.attach(sender)
        layer.observed(success())
        runCurrent()
        val second = async { layer.write(direct) }
        runCurrent()
        gate.complete(Unit)
        assertEquals(success("""{"server":true}"""), second.await())
        assertEquals(listOf("/api/databases/d1/items", direct.path), sender.sent.map { it.path })
    }

    @Test fun `a caller waiting behind others gets the made-up answer after ten seconds`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(create)
        val sender = FakeSender(account).apply { answer = { CompletableDeferred<ApiResponse>().await() } }
        layer.writes.attach(sender)
        layer.observed(success())
        runCurrent()
        val second = async { layer.write(direct) }
        advanceTimeBy(QUEUED_WRITE_WAIT - 1.milliseconds)
        assertTrue(second.isActive)
        advanceTimeBy(2.milliseconds)
        val answer = assertIs<ApiResponse.Success>(second.await())
        assertEquals(200, answer.status)
        assertEquals(2, layer.queued().writes.size)
    }

    @Test fun `a caller waiting behind others gets the made-up answer at once when the replay stops`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(create)
        val gate = CompletableDeferred<Unit>()
        val sender = FakeSender(account).apply {
            answer = {
                gate.await()
                UNANSWERED
            }
        }
        layer.writes.attach(sender)
        layer.observed(success())
        runCurrent()
        val second = async { layer.write(direct) }
        runCurrent()
        gate.complete(Unit)
        runCurrent()
        assertTrue(second.isCompleted)
        assertIs<ApiResponse.Success>(second.await())
    }

    @Test fun `the queue is found again by a new layer and replayed when a sender attaches`() = runTest {
        val first = layer()
        offline(first)
        first.write(patch)
        val second = layer()
        val sender = FakeSender(account)
        second.writes.attach(sender)
        runCurrent()
        assertEquals(listOf("/api/items/i1"), sender.sent.map { it.path })
        assertTrue(second.queued().writes.isEmpty())
    }

    @Test fun `the server id of a create replaces the made id in the writes that name it`() = runTest {
        val layer = layer()
        offline(layer)
        val created = assertIs<ApiResponse.Success>(layer.write(create))
        val made = Json.parseToJsonElement(created.body).jsonObject.getValue("id").jsonPrimitive.content
        layer.write(ApiRequest(HttpMethod.Patch, "/api/items/$made", body = """{"properties":{"name":"B"}}"""))
        layer.write(ApiRequest(HttpMethod.Put, "/api/items/p1/relations/tasks/$made"))
        layer.write(ApiRequest(HttpMethod.Patch, "/api/items/p1", body = """{"properties":{"ref":"$made"}}"""))
        val sender = FakeSender(account).apply {
            answer = { request ->
                if (request.path == "/api/databases/d1/items") success("""{"id":"s1"}""", 201) else success()
            }
        }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(
            listOf("/api/databases/d1/items", "/api/items/s1", "/api/items/p1/relations/tasks/s1", "/api/items/p1"),
            sender.sent.map { it.path },
        )
        assertEquals("""{"properties":{"ref":"s1"}}""", sender.sent.last().body)
        assertEquals(mapOf(made to "s1"), layer.queued().ids)
    }

    @Test fun `a refused create drops the writes that name what it would have created`() = runTest {
        val layer = layer()
        offline(layer)
        val made = Json.parseToJsonElement(assertIs<ApiResponse.Success>(layer.write(create)).body)
            .jsonObject.getValue("id").jsonPrimitive.content
        layer.write(ApiRequest(HttpMethod.Patch, "/api/items/$made", body = """{"properties":{}}"""))
        layer.write(patch)
        val sender = FakeSender(account).apply {
            answer = { request ->
                if (request.path.startsWith("/api/databases")) failure(422, FailureKind.REJECTED) else success()
            }
        }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(listOf("/api/databases/d1/items", "/api/items/i1"), sender.sent.map { it.path })
        val failures = layer.queued().failures
        assertEquals(listOf("POST /api/databases/:id/items", "PATCH /api/items/:id"), failures.map { it.route })
        assertEquals(listOf(FailureKind.REJECTED, FailureKind.REJECTED), failures.map { it.kind })
        assertEquals(QUEUED_AT, failures.first().at)
    }

    @Test fun `a write without an answer stays and is sent again after the backoff`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(patch)
        val sender = FakeSender(account).apply { answer = { UNANSWERED } }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(1, sender.sent.size)
        advanceTimeBy(999.milliseconds)
        assertEquals(1, sender.sent.size)
        advanceTimeBy(2.milliseconds)
        assertEquals(2, sender.sent.size)
        assertEquals(1, layer.queued().writes.size)
        assertEquals(0, layer.queued().writes.single().attempts)
    }

    @Test fun `writes without an answer in a row are sent again after a growing delay that an answer resets`() =
        runTest {
            val layer = layer(random = { 1.0 })
            offline(layer)
            layer.write(patch)
            val start = testScheduler.currentTime
            val sentAt = mutableListOf<Long>()
            var answered = false
            val sender = FakeSender(account).apply {
                answer = {
                    sentAt += testScheduler.currentTime - start
                    if (answered) success() else UNANSWERED
                }
            }
            layer.writes.attach(sender)
            advanceTimeBy(7.seconds + 1.milliseconds)
            assertEquals(listOf(0L, 1_000L, 3_000L, 7_000L), sentAt)
            answered = true
            advanceTimeBy(8.seconds)
            assertTrue(layer.queued().writes.isEmpty())
            sentAt.clear()
            answered = false
            val second = testScheduler.currentTime - start
            layer.write(patch)
            advanceTimeBy(1.seconds + 1.milliseconds)
            assertEquals(listOf(second, second + 1_000L), sentAt)
        }

    @Test fun `a replay that ends in a retry job still runs what follows a replay`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(patch)
        layer.write(ApiRequest(HttpMethod.Patch, "/api/items/i2", body = patch.body))
        var ran = 0
        layer.writes.afterReplay = { ran += 1 }
        var firstPass = true
        val sender = FakeSender(account).apply {
            answer = { request ->
                when {
                    firstPass -> UNANSWERED
                    request.path == "/api/items/i1" -> success()
                    else -> failure(503, FailureKind.UNAVAILABLE)
                }
            }
        }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(1, ran)
        firstPass = false

        advanceTimeBy(1.seconds + 1.milliseconds)

        assertEquals(2, ran)
        assertEquals(listOf("/api/items/i2"), layer.queued().writes.map { it.path })
    }

    @Test fun `a write answered with server errors is dropped after eight attempts`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(patch)
        val sender = FakeSender(account).apply { answer = { failure(503, FailureKind.UNAVAILABLE) } }
        layer.writes.attach(sender)
        advanceTimeBy(10.seconds * MAX_QUEUED_WRITE_ATTEMPTS * 10)
        assertEquals(MAX_QUEUED_WRITE_ATTEMPTS, sender.sent.size)
        assertTrue(layer.queued().writes.isEmpty())
        assertEquals(FailureKind.UNAVAILABLE, layer.queued().failures.single().kind)
    }

    @Test fun `a refused session stops the replay and keeps the write`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(patch)
        val sender = FakeSender(account).apply { answer = { failure(401, FailureKind.UNAUTHORIZED) } }
        layer.writes.attach(sender)
        advanceTimeBy(5.seconds * 60)
        assertEquals(1, sender.sent.size)
        assertEquals(1, layer.queued().writes.size)
    }

    @Test fun `deleting an item that is gone already counts as done`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(ApiRequest(HttpMethod.Delete, "/api/items/i1"))
        val sender = FakeSender(account).apply { answer = { failure(404, FailureKind.NOT_FOUND) } }
        layer.writes.attach(sender)
        runCurrent()
        assertTrue(layer.queued().writes.isEmpty())
        assertTrue(layer.queued().failures.isEmpty())
    }

    /**
     * Replays what [layer] holds through the window's own sender and the real client, against a server that answers
     * the paths in [refused] with 403 and [APP_MODULE_DISABLED], and every other with 200; returns what it sent.
     * The replay is over when the queue's status shows nothing waiting; the engine answers on its own threads, and the
     * test scheduler is told when each answer is back, so nothing here waits for a stretch of time.
     */
    private suspend fun replayedAgainst(
        layer: OfflineLayer,
        refused: Set<String>,
    ): List<String> {
        // The status starts at nothing waiting, so a replay is told by it falling from what the queue holds.
        check(layer.writes.status.value.waiting > 0) { "Nothing waits in the queue to be replayed." }
        val sent = mutableListOf<String>()
        val engine = MockEngine { request ->
            sent += "${request.method.value} ${request.url.encodedPath}"
            val json = headersOf(HttpHeaders.ContentType, "application/json")
            if (request.url.encodedPath in refused) {
                respond(APP_MODULE_DISABLED, HttpStatusCode.Forbidden, json)
            } else {
                respond("{}", HttpStatusCode.OK, json)
            }
        }
        AuthenticatedApi(ApiClient(engine), InMemorySessionStorage().apply { save(QUEUE_SESSION) }, offline = layer) {}
        layer.writes.status.first { it.waiting == 0 }
        return sent
    }

    @Test fun `a write that a switched-off app module refuses is dropped as not found and the replay goes on`() =
        runTest {
            val layer = layer()
            offline(layer)
            layer.write(patch)
            layer.write(ApiRequest(HttpMethod.Patch, "/api/items/i2", body = """{"properties":{"name":"B"}}"""))

            val sent = replayedAgainst(layer, refused = setOf("/api/items/i1"))

            assertEquals(listOf("PATCH /api/items/i1", "PATCH /api/items/i2"), sent)
            assertTrue(layer.queued().writes.isEmpty())
            assertEquals(FailureKind.NOT_FOUND, layer.queued().failures.single().kind)
        }

    @Test fun `with the app module on the same writes are done and nothing fails`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(patch)

        val sent = replayedAgainst(layer, refused = emptySet())

        assertEquals(listOf("PATCH /api/items/i1"), sent)
        assertTrue(layer.queued().writes.isEmpty())
        assertTrue(layer.queued().failures.isEmpty())
    }

    @Test fun `a delete that a switched-off app module refuses is not counted as done`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(ApiRequest(HttpMethod.Delete, "/api/items/i1"))

        replayedAgainst(layer, refused = setOf("/api/items/i1"))

        assertTrue(layer.queued().writes.isEmpty())
        assertEquals(FailureKind.NOT_FOUND, layer.queued().failures.single().kind)
    }

    @Test fun `changing an item that is gone is dropped as not found`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(patch)
        val sender = FakeSender(account).apply { answer = { failure(404, FailureKind.NOT_FOUND) } }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(FailureKind.NOT_FOUND, layer.queued().failures.single().kind)
    }

    @Test fun `a create gets the id it answers as its idempotency key and its replay sends it`() = runTest {
        val layer = layer()
        val made = assertIs<ApiResponse.Success>(layer.write(create))
        val id = Json.parseToJsonElement(made.body).jsonObject.getValue("id").jsonPrimitive.content
        val sender = FakeSender(account).apply { answer = { success("""{"id":"s1"}""", 201) } }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(id, sender.sent.single().extraHeaders.single { it.first == "Idempotency-Key" }.second)
    }

    @Test fun `a create that carries its own idempotency key keeps it`() = runTest {
        val layer = layer()
        layer.write(create.copy(extraHeaders = listOf("Idempotency-Key" to "own")))
        val sender = FakeSender(account).apply { answer = { success("""{"id":"s1"}""", 201) } }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(listOf("Idempotency-Key" to "own"), sender.sent.single().extraHeaders)
    }

    @Test fun `a write that creates nothing gets no idempotency key`() = runTest {
        val layer = layer()
        layer.write(patch)
        val sender = FakeSender(account)
        layer.writes.attach(sender)
        runCurrent()
        assertTrue(sender.sent.single().extraHeaders.isEmpty())
    }

    @Test fun `a create answered without an id drops what names it`() = runTest {
        val layer = layer()
        offline(layer)
        val made = Json.parseToJsonElement(assertIs<ApiResponse.Success>(layer.write(create)).body)
            .jsonObject.getValue("id").jsonPrimitive.content
        layer.write(ApiRequest(HttpMethod.Delete, "/api/items/$made"))
        val sender = FakeSender(account).apply { answer = { success("{}", 201) } }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(1, sender.sent.size)
        assertEquals(FailureKind.INVALID_DATA, layer.queued().failures.single().kind)
    }

    @Test fun `every outcome of the replay tells the windows`() = runTest {
        val layer = layer()
        var told = 0
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler), start = CoroutineStart.UNDISPATCHED) {
            layer.changes.collect { told += 1 }
        }
        offline(layer)
        layer.write(patch)
        layer.write(ApiRequest(HttpMethod.Delete, "/api/items/i2"))
        layer.observed(success())
        told = 0
        val sender = FakeSender(account).apply {
            answer = { request -> refusingDeletes(request) }
        }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(2, told)
    }

    @Test fun `the status counts the waiting writes and the failures until they are forgotten`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(patch)
        layer.write(ApiRequest(HttpMethod.Delete, "/api/items/i2"))
        assertEquals(2, layer.writes.status.value.waiting)
        val sender = FakeSender(account).apply {
            answer = { request -> refusingDeletes(request) }
        }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(0, layer.writes.status.value.waiting)
        assertEquals(1, layer.writes.status.value.failures.size)
        layer.writes.forgetFailures()
        assertTrue(layer.writes.status.value.failures.isEmpty())
        assertTrue(layer.queued().failures.isEmpty())
    }

    @Test fun `nobody signed in replays nothing`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(patch)
        val sender = FakeSender(null)
        layer.writes.attach(sender)
        runCurrent()
        assertTrue(sender.sent.isEmpty())
    }

    @Test fun `the end of the session removes the queue and later writes go out as before`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(patch)
        layer.clear()
        var transmitted = 0
        val answer = layer.write(patch) {
            transmitted += 1
            UNANSWERED
        }
        assertEquals(UNANSWERED, answer)
        assertEquals(1, transmitted)
        assertNull(layer.store.queue.state(account))
    }

    @Test fun `the replay delay doubles from a second up to a minute`() {
        assertEquals(1_000L, nextReplayDelayMillis(0) { 1.0 })
        assertEquals(2_000L, nextReplayDelayMillis(1) { 1.0 })
        assertEquals(32_000L, nextReplayDelayMillis(5) { 1.0 })
        assertEquals(60_000L, nextReplayDelayMillis(6) { 1.0 })
        assertEquals(60_000L, nextReplayDelayMillis(30) { 1.0 })
        assertEquals(1_000L, nextReplayDelayMillis(30) { 0.0 })
    }
}
