package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.ItemChanges
import cz.alldots.app.domain.MovedItem
import cz.alldots.app.domain.Tenant
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.time.TestTimeSource

private val BATCH_SESSION = StoredSession("https://s.example", "tok")
private const val AGENDA = "/api/calendar/agenda"
private const val MOVED_ITEM_ID = "10000000-0000-4000-8000-000000000001"

/**
 * A server of the batch route: it records each request and the entries of each batch, and answers an entry with its
 * path, or as [entry] says. A request that goes out alone is answered with its path.
 */
private class BatchServer(dispatcher: CoroutineDispatcher) {
    val requests = mutableListOf<String>()
    val batches = mutableListOf<List<JsonObject>>()
    var batchStatus = HttpStatusCode.OK
    var entry: (JsonObject) -> String = { answered(it.getValue("path").text()) }

    val engine = MockEngine(
        MockEngineConfig().apply {
            this.dispatcher = dispatcher
            addHandler { request -> answer(request) }
        },
    )

    fun answered(path: String) = """{"status":200,"etag":null,"body":{"path":"$path"}}"""

    private suspend fun MockRequestHandleScope.answer(request: HttpRequestData): HttpResponseData {
        val query = request.url.encodedQuery.takeIf { it.isNotEmpty() }?.let { "?$it" }.orEmpty()
        val path = request.url.encodedPath + query
        requests += "${request.method.value} $path"
        val json = headersOf(HttpHeaders.ContentType, "application/json")
        return when (path) {
            "/api/batch-read" -> {
                val body = request.body.toByteArray().decodeToString()
                val parsed = checkNotNull(parseJsonObject(body)) { "not a JSON object: $body" }
                val entries = parsed.getValue("entries").jsonArray.map { it.jsonObject }
                batches += entries
                val answers = entries.joinToString(",") { entry(it) }
                respond("""{"entries":[$answers]}""", batchStatus, json)
            }
            "/api/spaces" -> respond("""{"spaces":[]}""", HttpStatusCode.OK, json)
            else -> respond("""{"path":"$path"}""", HttpStatusCode.OK, json)
        }
    }
}

private fun JsonElement.text() = jsonPrimitive.content

@OptIn(ExperimentalCoroutinesApi::class)
class BatchedReadsTest {
    private val storage = InMemorySessionStorage().apply { save(BATCH_SESSION) }
    private val changes = ItemChanges()
    private lateinit var server: BatchServer

    private fun TestScope.api(): AuthenticatedApi {
        val dispatcher = StandardTestDispatcher(testScheduler)
        server = BatchServer(dispatcher)
        val layer = OfflineLayer(OfflineStore(newTestDirectory(), dispatcher), backgroundScope, TestTimeSource())
        return AuthenticatedApi(ApiClient(server.engine), storage, changes, layer) {}
    }

    private suspend fun AuthenticatedApi.agenda(index: Int) =
        send(HttpMethod.Get, AGENDA, query = listOf("i" to "$index"))

    private fun body(index: Int) = """{"path":"$AGENDA?i=$index"}"""

    private fun ApiResponse.text() = assertIs<ApiResponse.Success>(this).body

    @Test fun `many reads go out in batches and answer and are kept as single ones`() = runTest {
        val api = api()

        val answers = api.batched { (0..60).map { async { api.agenda(it) } }.awaitAll() }

        assertEquals((0..60).map { body(it) }, answers.map { it.text() })
        assertEquals(listOf(60, 1), server.batches.map { it.size })
        assertEquals(List(2) { "POST /api/batch-read" }, server.requests)
        val first = server.batches.first().first()
        assertEquals(
            listOf("personal", "GET", "$AGENDA?i=0"),
            listOf("tenant", "method", "path").map { first.getValue(it).text() },
        )
        assertEquals(body(5), api.agenda(5).text())
        assertEquals(2, server.requests.size)
    }

    @Test fun `an entry the server had no room for is asked once more and then alone`() = runTest {
        val api = api()
        server.entry = { entry ->
            val path = entry.getValue("path").text()
            if (path.endsWith("i=1")) """{"status":0,"etag":null,"body":null}""" else server.answered(path)
        }

        val answers = api.batched { (0..1).map { async { api.agenda(it) } }.awaitAll() }

        assertEquals((0..1).map { body(it) }, answers.map { it.text() })
        assertEquals(listOf(2, 1), server.batches.map { it.size })
        assertEquals(listOf("POST /api/batch-read", "POST /api/batch-read", "GET $AGENDA?i=1"), server.requests)
    }

    @Test fun `after a batch that fails each read goes out alone`() = runTest {
        val api = api()
        server.batchStatus = HttpStatusCode.NotFound

        val answers = api.batched {
            val together = (0..1).map { async { api.agenda(it) } }.awaitAll()
            together + api.agenda(2)
        }

        assertEquals((0..2).map { body(it) }, answers.map { it.text() })
        assertEquals(1, server.batches.size)
        assertEquals(3, server.requests.count { it.startsWith("GET $AGENDA") })
    }

    @Test fun `a 404 of a space reads the spaces again and leaves the others`() = runTest {
        val api = api()
        server.entry = { entry ->
            val tenant = entry.getValue("tenant").text()
            if (tenant == SPACE_A) {
                """{"status":404,"etag":null,"body":{"error":{"code":"not_found"}}}"""
            } else {
                server.answered(entry.getValue("path").text())
            }
        }

        val (own, space) = api.batched {
            listOf(async { api.agenda(0) }, async { api.inSpace(SPACE_A).agenda(0) }).awaitAll()
        }

        assertEquals(body(0), own.text())
        assertEquals(404, assertIs<ApiResponse.Failure>(space).status)
        assertEquals(1, server.requests.count { it == "GET /api/spaces" })
        assertEquals(body(0), api.agenda(0).text())
        assertEquals(1, server.batches.size)
    }

    @Test fun `a read told its item moved records the move`() = runTest {
        val api = api()
        val moved = mutableListOf<MovedItem>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { api.movedItems.collect { moved += it } }
        server.entry = {
            """{"status":410,"etag":null,"body":{"error":{"code":"item_moved",""" +
                """"details":{"itemId":"$MOVED_ITEM_ID","spaceId":"$SPACE_A"}}}}"""
        }

        val answer = api.batched { api.agenda(0) }

        assertEquals(410, assertIs<ApiResponse.Failure>(answer).status)
        assertEquals(listOf(MovedItem(MOVED_ITEM_ID, Tenant.Personal, Tenant.Space(SPACE_A))), moved)
    }

    @Test fun `queries are batched, writes are not and nothing is announced`() = runTest {
        val api = api()
        var announced = 0
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { changes.events.collect { announced += 1 } }

        api.batched {
            api.send(HttpMethod.Post, "/api/databases/db-tasks/query", body = """{"limit":1}""")
            api.send(HttpMethod.Get, "/api/overview")
        }

        val batched = server.batches.flatten().map { "${it.getValue("method").text()} ${it.getValue("path").text()}" }
        assertEquals(listOf("POST /api/databases/db-tasks/query"), batched)
        assertEquals("""{"limit":1}""", server.batches.first().first().getValue("body").toString())
        assertEquals(listOf("POST /api/batch-read", "GET /api/overview"), server.requests)
        assertEquals(0, announced)

        api.batched { api.send(HttpMethod.Post, "/api/items", body = "{}") }

        assertEquals(1, server.batches.size)
        assertEquals("POST /api/items", server.requests.last())
    }

    @Test fun `a read of a session that began after the batch opened goes out alone`() = runTest {
        val api = api()

        api.batched {
            storage.save(StoredSession("https://s.example", "other"))
            api.agenda(0)
        }

        assertEquals(0, server.batches.size)
        assertEquals(listOf("GET $AGENDA?i=0"), server.requests)
    }

    @Test fun `a full batch whose scope ended before it was sent lets its callers go`() = runTest {
        val api = api()
        val ended = CoroutineScope(StandardTestDispatcher(testScheduler) + Job().apply { cancel() })
        val carrier = BatchedReads(api, ended)

        val answers = List(60) { index -> async { carrier.carry(ApiRequest(HttpMethod.Get, "$AGENDA?i=$index")) } }

        assertEquals(List(60) { null }, answers.awaitAll())
    }

    @Test fun `a caller that is cancelled leaves the others`() = runTest {
        val api = api()

        val kept = api.batched {
            val cancelled = async { api.agenda(0) }
            val other = async { api.agenda(1) }
            delay(1)
            cancelled.cancel()
            other.await()
        }

        assertEquals(body(1), kept.text())
        assertEquals(1, server.batches.size)
    }
}
