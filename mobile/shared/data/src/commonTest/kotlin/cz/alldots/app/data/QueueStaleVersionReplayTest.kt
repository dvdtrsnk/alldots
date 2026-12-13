package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import io.ktor.http.HttpMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

@OptIn(ExperimentalCoroutinesApi::class)
class QueueStaleVersionReplayTest : QueueReplayFixture() {
    @Test fun `a stale version is read again and the change sent once more against it`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(patch)
        var patches = 0
        val sender = FakeSender(account).apply {
            answer = { request ->
                when (request.method) {
                    HttpMethod.Get -> success("""{"id":"i1","version":"v9"}""")
                    else -> if (++patches == 1) failure(409, FailureKind.REJECTED) else success()
                }
            }
        }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(listOf(HttpMethod.Patch, HttpMethod.Get, HttpMethod.Patch), sender.sent.map { it.method })
        val resent = Json.parseToJsonElement(checkNotNull(sender.sent.last().body)).jsonObject
        assertEquals("v9", resent.getValue("ifVersion").jsonPrimitive.content)
        assertEquals("A", resent.getValue("properties").jsonObject.getValue("name").jsonPrimitive.content)
        assertTrue(layer.queued().writes.isEmpty())
        assertTrue(layer.queued().failures.isEmpty())
    }

    @Test fun `a version stale twice is dropped`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(patch)
        val sender = FakeSender(account).apply {
            answer = { request ->
                when (request.method) {
                    HttpMethod.Get -> success("""{"version":"v9"}""")
                    else -> failure(409, FailureKind.REJECTED)
                }
            }
        }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(3, sender.sent.size)
        assertEquals(FailureKind.REJECTED, layer.queued().failures.single().kind)
    }

    @Test fun `a conflict of a change without a version is dropped without reading the item`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(ApiRequest(HttpMethod.Patch, "/api/items/i1", body = """{"properties":{}}"""))
        val sender = FakeSender(account).apply { answer = { failure(409, FailureKind.REJECTED) } }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(1, sender.sent.size)
        assertEquals(1, layer.queued().failures.size)
    }

    @Test fun `a stale version whose item cannot be read is dropped`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(patch)
        val sender = FakeSender(account).apply {
            answer = { request ->
                when (request.method) {
                    HttpMethod.Get -> failure(404, FailureKind.NOT_FOUND)
                    else -> failure(409, FailureKind.REJECTED)
                }
            }
        }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(FailureKind.REJECTED, layer.queued().failures.single().kind)
    }

    private fun staleThenReadingAnswers(reading: ApiResponse): suspend (ApiRequest) -> ApiResponse = { request ->
        when (request.method) {
            HttpMethod.Get -> reading
            else -> failure(409, FailureKind.REJECTED)
        }
    }

    /** A queued `PATCH` whose connection is back, so that an answer to it does not end an offline state. */
    private suspend fun TestScope.queuedPatchOnline(layer: OfflineLayer) {
        offline(layer)
        layer.write(patch)
        layer.observed(success())
        runCurrent()
    }

    @Test fun `a stale version whose item gets no answer stays queued and is tried again after the backoff`() =
        runTest {
            val layer = layer()
            queuedPatchOnline(layer)
            val sender = FakeSender(account).apply { answer = staleThenReadingAnswers(UNANSWERED) }
            layer.writes.attach(sender)
            runCurrent()
            assertEquals(listOf(HttpMethod.Patch, HttpMethod.Get), sender.sent.map { it.method })
            assertEquals(0, layer.queued().writes.single().attempts)
            assertTrue(layer.queued().failures.isEmpty())
            sender.answer = { request ->
                when (request.method) {
                    HttpMethod.Get -> success("""{"id":"i1","version":"v9"}""")
                    else -> if (request.body?.contains("v9") == true) success() else failure(409, FailureKind.REJECTED)
                }
            }
            advanceTimeBy(1.seconds + 1.milliseconds)
            assertTrue(layer.queued().writes.isEmpty())
            assertTrue(layer.queued().failures.isEmpty())
        }

    @Test fun `a stale version whose item gets no answer in a row is tried again after a growing delay`() = runTest {
        val layer = layer(random = { 1.0 })
        queuedPatchOnline(layer)
        val start = testScheduler.currentTime
        val readAt = mutableListOf<Long>()
        val sender = FakeSender(account).apply {
            answer = { request ->
                if (request.method == HttpMethod.Get) {
                    readAt += testScheduler.currentTime - start
                    UNANSWERED
                } else {
                    failure(409, FailureKind.REJECTED)
                }
            }
        }
        layer.writes.attach(sender)
        advanceTimeBy(7.seconds + 1.milliseconds)
        assertEquals(listOf(0L, 1_000L, 3_000L, 7_000L), readAt)
    }

    @Test fun `a stale version whose item answers a server error stays queued and is counted`() = runTest {
        val layer = layer()
        queuedPatchOnline(layer)
        val sender = FakeSender(account).apply {
            answer = staleThenReadingAnswers(failure(503, FailureKind.UNAVAILABLE))
        }
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(listOf(HttpMethod.Patch, HttpMethod.Get), sender.sent.map { it.method })
        assertEquals(1, layer.queued().writes.single().attempts)
        assertTrue(layer.queued().failures.isEmpty())
    }

    @Test fun `a stale version whose item keeps answering a throttle is dropped as unavailable after eight attempts`() =
        runTest {
            val layer = layer()
            queuedPatchOnline(layer)
            val sender = FakeSender(account).apply {
                answer = staleThenReadingAnswers(failure(429, FailureKind.UNAVAILABLE))
            }
            layer.writes.attach(sender)
            advanceTimeBy(10.seconds * MAX_QUEUED_WRITE_ATTEMPTS * 10)
            assertEquals(MAX_QUEUED_WRITE_ATTEMPTS * 2, sender.sent.size)
            assertTrue(layer.queued().writes.isEmpty())
            assertEquals(FailureKind.UNAVAILABLE, layer.queued().failures.single().kind)
        }

    @Test fun `a stale version whose item is refused the session stops the replay and keeps the write`() = runTest {
        val layer = layer()
        queuedPatchOnline(layer)
        val sender = FakeSender(account).apply {
            answer = staleThenReadingAnswers(failure(401, FailureKind.UNAUTHORIZED))
        }
        layer.writes.attach(sender)
        advanceTimeBy(5.seconds * 60)
        assertEquals(listOf(HttpMethod.Patch, HttpMethod.Get), sender.sent.map { it.method })
        assertEquals(1, layer.queued().writes.size)
        assertTrue(layer.queued().failures.isEmpty())
    }
}
