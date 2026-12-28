package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.WorkItem
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private const val PRAGUE = """{"tenant":{"timezone":"Europe/Prague","today":"2026-12-10"},"databases":[]}"""
private const val LONDON_CALL = """"date":"2026-12-10","timeFrom":"10:00","timeTo":"11:00","timeZone":"Europe/London""""
private const val DAILY = """"recurrence":{"kind":"weekdays","days":["mon","tue","wed","thu","fri","sat","sun"]}"""

/** On 10 December from 20:00 in New York is on 11 December from 02:00 in Prague. */
private const val NEW_YORK =
    """"date":"2026-12-10","timeFrom":"20:00","timeTo":"21:00","timeZone":"America/New_York",$DAILY"""

/** The times of an event of another zone while a change of them waits for the server, and after it answered. */
@OptIn(ExperimentalCoroutinesApi::class)
class EventZoneQueueTest : QueueReplayFixture() {
    /** Holds one event with [properties] and stores [patched] when it takes a patch, once [open] lets it answer. */
    private class EventServer(private var properties: String, private val patched: String) {
        val open = CompletableDeferred<Unit>()

        suspend fun answer(method: HttpMethod, path: String): String {
            if (method == HttpMethod.Patch) {
                open.await()
                properties = patched
            }
            return if (path.endsWith("/api/schema")) {
                PRAGUE
            } else {
                """{"id":"e1","databaseId":"db-event","version":"v1","properties":{"name":"Call",$properties}}"""
            }
        }
    }

    private fun TestScope.apiOf(server: EventServer, layer: OfflineLayer): AuthenticatedApi {
        val config = MockEngineConfig()
        // The engine answers on the test's own dispatcher, so the replay runs in the test's time.
        config.dispatcher = StandardTestDispatcher(testScheduler)
        config.addHandler { request ->
            val answer = server.answer(request.method, request.url.encodedPath)
            respond(answer, HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/json"))
        }
        val storage = InMemorySessionStorage().apply { save(QUEUE_SESSION) }
        return AuthenticatedApi(ApiClient(MockEngine(config)), storage, offline = layer) {}
    }

    private fun RepositoryResult<WorkItem>.item(): WorkItem = assertIs<RepositoryResult.Content<WorkItem>>(this).value

    private suspend fun waiting(layer: OfflineLayer) = layer.queued().writes.map { "${it.method} ${it.path}" }

    /** What [load] reads once the server took what waits: the first read is given the kept answer and asks for the new. */
    private suspend fun TestScope.settled(layer: OfflineLayer, load: suspend () -> WorkItem): WorkItem {
        runCurrent()
        assertEquals(emptyList(), waiting(layer))
        layer.frameArrived()
        load()
        runCurrent()
        return load()
    }

    @Test fun `a change of the times shows as chosen while it waits and then as the server stored it`() = runTest {
        // The server keeps another end than the one sent, to tell its answer from the change on the device.
        val server = EventServer(LONDON_CALL, patched = LONDON_CALL.replace("11:00", "12:30"))
        val layer = layer()
        val details = WorkData(apiOf(server, layer)).details
        val before = details.load(ItemKind.EVENT, "e1").item()
        assertEquals(Schedule("2026-12-10", "11:00", "12:00"), before.schedule)
        val chosen = before.schedule.copy(timeTo = "13:00")

        assertEquals(chosen, details.update(before, ItemChange.Reschedule(chosen)).item().schedule)
        // A change of something else in between neither moves the times nor converts them again.
        val renamed = details.update(before, ItemChange.Title("Review")).item()
        assertEquals("Review" to chosen, renamed.title to renamed.schedule)
        assertEquals(List(2) { "PATCH /api/items/e1" }, waiting(layer))

        server.open.complete(Unit)
        val answered = settled(layer) { details.load(ItemKind.EVENT, "e1").item() }
        assertEquals(chosen.copy(timeTo = "13:30"), answered.schedule)
    }

    @Test fun `the later occurrences of a series that starts on another day here keep the day that was shown`() =
        runTest {
            val server = EventServer(NEW_YORK, NEW_YORK.replace("21:00", "22:30").replace("20:00", "21:00"))
            val layer = layer()
            val details = WorkData(apiOf(server, layer)).details
            val before = details.load(ItemKind.EVENT, "e1@2026-12-10").item()
            assertEquals(Schedule("2026-12-11", "02:00", "03:00"), before.schedule)
            val chosen = before.schedule.copy(timeFrom = "03:00", timeTo = "04:00")

            val changed = details.updateFollowing(before, ItemChange.Reschedule(chosen)).item()
            assertEquals("e1@2026-12-10" to chosen, changed.id to changed.schedule)
            assertEquals(listOf("PATCH /api/items/e1"), waiting(layer))

            server.open.complete(Unit)
            val answered = settled(layer) { details.load(ItemKind.EVENT, "e1@2026-12-10").item() }
            assertEquals(chosen.copy(timeTo = "04:30"), answered.schedule)
        }
}
