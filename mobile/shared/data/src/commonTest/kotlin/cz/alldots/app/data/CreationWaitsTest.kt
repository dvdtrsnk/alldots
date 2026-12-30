package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.ChangeKind
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.io.IOException
import kotlin.coroutines.CoroutineContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

private const val SERVER_ID = "33333333-3333-4333-8333-333333333333"
private const val CREATE = "/api/databases/$PROJECTS_ID/items"
private val SPACE_PREFIX = Regex("^/api/spaces/[^/]+")
private const val DISPATCHES = 8
private const val CREATED = """{"id":"$SERVER_ID","databaseId":"$PROJECTS_ID","properties":{"name":"Garden"}}"""

/** Calls [onDispatch] before each piece of work it passes to [inner]. */
private class Watched(private val inner: CoroutineDispatcher) : CoroutineDispatcher() {
    var onDispatch: () -> Unit = {}

    /** Whether the next piece of work is kept in [held] instead of being passed on. */
    var holds: () -> Boolean = { false }
    var held: (() -> Unit)? = null

    override fun dispatch(context: CoroutineContext, block: Runnable) {
        onDispatch()
        if (holds()) held = { inner.dispatch(context, block) } else inner.dispatch(context, block)
    }
}

/** What the caller of a creation made by a collection gets, and what the queue keeps of it. */
@OptIn(ExperimentalCoroutinesApi::class, ExperimentalUuidApi::class)
class CreationWaitsTest {
    /** The `Idempotency-Key` of each creation the server got. */
    private val keys = mutableListOf<String?>()
    private var creation: suspend MockRequestHandleScope.() -> HttpResponseData =
        { respond(CREATED, HttpStatusCode.Created) }

    private class Window(val layer: OfflineLayer, val api: AuthenticatedApi, val writes: HttpCollectionWrites)

    private fun TestScope.window(
        store: CoroutineDispatcher = StandardTestDispatcher(testScheduler),
    ): Window {
        val engine = MockEngine(
            MockEngineConfig().apply {
                dispatcher = StandardTestDispatcher(testScheduler)
                addHandler { request -> answer(request) }
            },
        )
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val layer = OfflineLayer(
            OfflineStore(newTestDirectory(), store),
            backgroundScope,
            newId = { Uuid.random().toString() },
        )
        val api = AuthenticatedApi(ApiClient(engine), storage, offline = layer) {}
        return Window(layer, api, HttpCollectionWrites(api, HttpCollectionReads(api)))
    }

    private suspend fun MockRequestHandleScope.answer(request: HttpRequestData): HttpResponseData {
        val path = request.url.encodedPath.replace(SPACE_PREFIX, "")
        return when {
            path == "/api/schema" -> json(SCHEMA_JSON)
            request.method != HttpMethod.Post || path != CREATE -> json("{}")
            else -> {
                keys += request.headers["Idempotency-Key"]
                creation()
            }
        }
    }

    private suspend fun Window.projects(): CollectionDatabase {
        val schema = assertIs<RepositoryResult.Content<CollectionSchema>>(HttpCollectionReads(api).schema())
        return assertNotNull(schema.value.database("projects"))
    }

    private suspend fun Window.refused() = layer.status.first().refused

    private suspend fun Window.waiting() = layer.writes.status.value.waiting

    private fun RepositoryResult<CollectionItem>.id(): String =
        assertIs<RepositoryResult.Content<CollectionItem>>(this).value.id

    @Test fun `an accepted creation answers the id of the server`() = runTest {
        val window = window()
        val answer = window.writes.create(window.projects(), "Garden", null)
        runCurrent()
        assertEquals(SERVER_ID, answer.id())
        assertEquals(0, window.waiting())
        assertEquals(emptyList(), window.refused())
    }

    @Test fun `a creation refused while the caller waits answers the refusal and is not listed`() = runTest {
        val rows = listOf(
            HttpStatusCode.BadRequest to FailureKind.REJECTED,
            HttpStatusCode.Forbidden to FailureKind.REJECTED,
            HttpStatusCode.NotFound to FailureKind.NOT_FOUND,
        )
        for ((status, kind) in rows) {
            creation = { respond("", status) }
            val window = window()
            val answer = window.writes.create(window.projects(), "Garden", null)
            runCurrent()
            assertEquals(kind, assertIs<RepositoryResult.Failure>(answer, "$status").kind, "$status")
            assertEquals(0, window.waiting(), "$status")
            assertEquals(emptyList(), window.refused(), "$status")
        }
    }

    @Test fun `without a connection the creation answers the id of the device and waits`() = runTest {
        creation = { throw IOException("offline") }
        val window = window()
        val answer = window.writes.create(window.projects(), "Garden", null)
        assertEquals(false, answer.id() == SERVER_ID)
        assertEquals(1, window.waiting())
        assertEquals(emptyList(), window.refused())
    }

    @Test fun `an answer that comes too late finds the caller gone with the id of the device`() = runTest {
        val rows = listOf(HttpStatusCode.Created to 0, HttpStatusCode.BadRequest to 1)
        for ((status, listed) in rows) {
            creation = {
                delay(QUEUED_WRITE_WAIT + 5.seconds)
                respond(CREATED, status)
            }
            val window = window()
            val answer = window.writes.create(window.projects(), "Garden", null)
            assertEquals(false, answer.id() == SERVER_ID, "$status")
            assertEquals(1, window.waiting(), "$status")
            advanceTimeBy(10.seconds)
            assertEquals(0, window.waiting(), "$status")
            assertEquals(listed, window.refused().size, "$status")
        }
    }

    @Test fun `a refusal after the caller went away is listed`() = runTest {
        creation = {
            delay(3.seconds)
            respond("", HttpStatusCode.BadRequest)
        }
        val window = window()
        val database = window.projects()
        val caller = async { window.writes.create(database, "Garden", null) }
        advanceTimeBy(1.seconds)
        caller.cancelAndJoin()
        advanceTimeBy(1.minutes)
        assertEquals(0, window.waiting())
        assertEquals(listOf("Garden" to ChangeKind.CREATED), window.refused().map { it.title to it.kind })
    }

    @Test fun `what a viewer made in a space stays among the refused changes with its title`() = runTest {
        creation = { throw IOException("offline") }
        val window = window()
        val database = window.projects()
        val space = window.api.inSpace("s1")
        HttpCollectionWrites(space, HttpCollectionReads(space)).create(database, "Garden", null)
        creation = { respond("""{"error":{"code":"space_read_only"}}""", HttpStatusCode.Forbidden) }
        advanceTimeBy(1.minutes)
        assertEquals(0, window.waiting())
        assertEquals(listOf("Garden" to ChangeKind.CREATED), window.refused().map { it.title to it.kind })
    }

    @Test fun `a refusal reaches the caller or is listed whenever the caller leaves`() = runTest {
        var left = 0
        for (dispatch in 1..DISPATCHES) {
            val store = Watched(StandardTestDispatcher(testScheduler))
            val window = window(store)
            val database = window.projects()
            var remaining = 0
            creation = {
                remaining = dispatch
                respond("", HttpStatusCode.BadRequest)
            }
            val caller = async(start = CoroutineStart.LAZY) { window.writes.create(database, "Garden", null) }
            store.onDispatch = { if (remaining > 0 && --remaining == 0) caller.cancel() }
            caller.start()
            advanceTimeBy(1.minutes)
            if (caller.isCancelled) left += 1
            assertEquals(if (caller.isCancelled) 1 else 0, window.refused().size, "$dispatch")
        }
        assertTrue(left > 0)
    }

    @Test fun `a creation in a space that is lost while the caller waits answers not found`() = runTest {
        creation = {
            delay(3.seconds)
            respond(CREATED, HttpStatusCode.Created)
        }
        val window = window()
        val database = window.projects()
        val space = window.api.inSpace("s1")
        val writes = HttpCollectionWrites(space, HttpCollectionReads(space))
        val caller = async { writes.create(database, "Garden", null) }
        advanceTimeBy(1.seconds)
        val account = accountKey(StoredSession("https://s.example", "tok"))
        window.layer.forgetSpaces(account, setOf("s1"))
        runCurrent()
        assertEquals(FailureKind.NOT_FOUND, assertIs<RepositoryResult.Failure>(caller.await()).kind)
        assertEquals(0, window.waiting())
        assertEquals(emptyList(), window.refused())
    }

    @Test fun `a space lost as the session ends refuses nobody`() = runTest {
        creation = {
            delay(3.seconds)
            respond(CREATED, HttpStatusCode.Created)
        }
        val store = Watched(StandardTestDispatcher(testScheduler))
        val window = window(store)
        val database = window.projects()
        val space = window.api.inSpace("s1")
        val writes = HttpCollectionWrites(space, HttpCollectionReads(space))
        val caller = async { writes.create(database, "Garden", null) }
        advanceTimeBy(1.seconds)
        // The second piece of work of the store is the removal, which the end of the session goes ahead of.
        var dispatched = 0
        store.holds = { ++dispatched == 2 }
        val account = accountKey(StoredSession("https://s.example", "tok"))
        val lost = async { window.layer.forgetSpaces(account, setOf("s1")) }
        runCurrent()
        window.layer.store.clear()
        assertNotNull(store.held).invoke()
        lost.await()

        assertIs<RepositoryResult.Content<CollectionItem>>(caller.await())
    }

    @Test fun `a creation whose answer is lost is sent again with the same key and made once`() = runTest {
        var lost = true
        creation = {
            if (lost) {
                lost = false
                throw IOException("the answer was lost")
            }
            respond(CREATED, HttpStatusCode.Created)
        }
        val window = window()
        val made = window.writes.create(window.projects(), "Garden", null).id()
        advanceTimeBy(1.minutes)
        assertEquals(2, keys.size)
        assertEquals(1, keys.toSet().size)
        assertEquals(0, window.waiting())
        assertEquals(SERVER_ID, window.api.lastingId(made))
    }

    @Test fun `a creation another sender makes is answered at once`() = runTest {
        creation = {
            delay(3.seconds)
            respond(CREATED, HttpStatusCode.Created)
        }
        val window = window()
        val answer = window.api.send(HttpMethod.Post, CREATE, body = """{"properties":{"name":"Task"}}""")
        assertEquals(0L, testScheduler.currentTime)
        val body = assertIs<ApiResponse.Success>(answer).body
        assertEquals(false, createdId(ApiRequest(HttpMethod.Post, CREATE), body) == SERVER_ID)
    }
}
