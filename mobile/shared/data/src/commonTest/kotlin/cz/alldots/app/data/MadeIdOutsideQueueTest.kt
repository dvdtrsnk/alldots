package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CalendarChanges
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

private const val CREATE = "/api/databases/d1/items"
private const val SERVER_ID = "item-on-the-server"
private const val ATTACHED_ITEM = "X-Attach-To-Item"
private val CREATE_TAKES = 80.milliseconds

/**
 * What a screen of a just created item sends keeps naming the item by the id the device made for it, while the server
 * knows the item by its own id alone.
 */
@OptIn(ExperimentalCoroutinesApi::class, ExperimentalUuidApi::class)
class MadeIdOutsideQueueTest {
    private val requests = mutableListOf<String>()
    private val attachedTo = mutableListOf<String?>()

    private fun TestScope.api(): AuthenticatedApi {
        val engine = MockEngine(
            MockEngineConfig().apply {
                dispatcher = StandardTestDispatcher(testScheduler)
                addHandler { request -> answer(request) }
            },
        )
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val layer = OfflineLayer(
            OfflineStore(newTestDirectory(), StandardTestDispatcher(testScheduler)),
            backgroundScope,
            newId = { Uuid.random().toString() },
        )
        return AuthenticatedApi(ApiClient(engine), storage, offline = layer) {}
    }

    /** Answers the item's creation with the server's own id after [CREATE_TAKES], and everything else at once. */
    private suspend fun MockRequestHandleScope.answer(request: HttpRequestData): HttpResponseData {
        requests += "${request.method.value} ${request.url.encodedPath}"
        attachedTo += request.headers[ATTACHED_ITEM]
        if (request.url.encodedPath != CREATE) return respond("{}")
        delay(CREATE_TAKES)
        return respond("""{"id":"$SERVER_ID","databaseId":"d1"}""", HttpStatusCode.Created)
    }

    /** Creates an item and answers the id the device made for it, [head] after it was sent. */
    private suspend fun TestScope.created(api: AuthenticatedApi, head: Duration): String {
        val answer = api.send(HttpMethod.Post, CREATE, body = """{"properties":{"name":"Anna"}}""")
        val item = assertIs<ApiResponse.Success>(answer).body
        val made = checkNotNull(createdId(ApiRequest(HttpMethod.Post, CREATE), item))
        advanceTimeBy(head)
        requests.clear()
        attachedTo.clear()
        return made
    }

    @Test fun `the page of an item is saved under the id the server gave the item`() = runTest {
        val api = api()
        val made = created(api, head = 1.seconds)
        api.send(HttpMethod.Put, "/api/items/$made/page.md", body = "Text")
        assertEquals(listOf("PUT /api/items/$SERVER_ID/page.md"), requests)
    }

    @Test fun `the page of an item the server has not answered yet waits for its id`() = runTest {
        val api = api()
        val made = created(api, head = Duration.ZERO)
        api.send(HttpMethod.Put, "/api/items/$made/page.md", body = "Text")
        assertEquals("PUT /api/items/$SERVER_ID/page.md", requests.last())
    }

    @Test fun `a write the queue sends directly names the item by the id of the server`() = runTest {
        val api = api()
        val made = created(api, head = 1.seconds)
        api.send(HttpMethod.Put, "/api/tasks/$made/recurrence", body = "{}")
        assertEquals(listOf("PUT /api/tasks/$SERVER_ID/recurrence"), requests)
    }

    @Test fun `a file is attached to the item the server knows`() = runTest {
        val api = api()
        val made = created(api, head = 1.seconds)
        api.upload("/api/files", RawBody("text/plain", byteArrayOf(1)), listOf(ATTACHED_ITEM to made))
        assertEquals(listOf<String?>(SERVER_ID), attachedTo)
    }

    @Test fun `a calendar added on the device has the id of the server once it was created`() = runTest {
        val api = api()
        val catalog = HttpCalendarCatalogRepository(api, CalendarChanges())
        val made = created(api, head = Duration.ZERO)
        assertEquals(made, catalog.lastingId(made))
        advanceTimeBy(1.seconds)
        assertEquals(SERVER_ID, catalog.lastingId(made))
    }
}
