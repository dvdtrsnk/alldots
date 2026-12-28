package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.coroutines.CoroutineContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

private const val APP_MODULES = "/api/app-modules"
private val SESSION = StoredSession("https://s.example", "tok")
private val ACCOUNT = accountKey(SESSION)

private const val BOOKS_ITEM = """{"id":"b1","databaseId":"books-db","properties":{"title":"Dune"}}"""
private const val OTHER_BOOK = """{"id":"b2","databaseId":"books-db","properties":{"title":"Emma"}}"""
private const val TASK_ITEM = """{"id":"t1","databaseId":"tasks-db","properties":{"name":"Call"}}"""
private const val PROJECT_TARGET = """{"id":"p1","title":"Home","databaseKey":"projects"}"""
private const val BOOK_TARGET = """{"id":"b1","title":"Dune","databaseKey":"books"}"""
private const val TASK_WITH_BOOK = """{"id":"t1","databaseId":"tasks-db","properties":{"name":"Call"},
    "relations":{"reading":[$BOOK_TARGET],"project":[$PROJECT_TARGET]}}"""
private const val TASK_WITHOUT_BOOK = """{"id":"t1","databaseId":"tasks-db","properties":{"name":"Call"},
    "relations":{"reading":[],"project":[$PROJECT_TARGET]}}"""
private const val OVERVIEW_WITH_BOOKS = """{"inboxPending":1,"collections":[
    {"databaseId":"tasks-db","ownerModuleId":"tasks"},{"databaseId":"books-db","ownerModuleId":"books"}]}"""
private const val OVERVIEW_WITHOUT_BOOKS =
    """{"inboxPending":1,"collections":[{"databaseId":"tasks-db","ownerModuleId":"tasks"}]}"""
private const val RELATED_WITH_BOOKS = """[{"databaseKey":"books","databaseId":"books-db","count":1},
    {"databaseKey":"projects","databaseId":"projects-db","count":2}]"""
private const val RELATED_WITHOUT_BOOKS = """[{"databaseKey":"projects","databaseId":"projects-db","count":2}]"""
private const val CATALOG_WITH_BOOKS = """{"databases":[{"id":"tasks-db","key":"tasks"},
    {"id":"books-db","key":"books","ownerModuleId":"books"}],"nextCursor":null}"""
private const val CATALOG_WITHOUT_BOOKS = """{"databases":[{"id":"tasks-db","key":"tasks"}],"nextCursor":null}"""

private const val LAUNCH_SCHEMA_WITH_BOOKS = """{"tenant":{"timezone":"Europe/Prague","today":"2026-12-10"},
    "databases":[{"databaseId":"tasks-db","key":"tasks","name":"Tasks","quickFilters":[],"properties":[]},
    {"databaseId":"books-db","key":"books","name":"Books","quickFilters":[],"properties":[]}]}"""
private const val LAUNCH_SCHEMA_WITHOUT_BOOKS = """{"tenant":{"timezone":"Europe/Prague","today":"2026-12-10"},
    "databases":[{"databaseId":"tasks-db","key":"tasks","name":"Tasks","quickFilters":[],"properties":[]}]}"""

private val BOOKS_ON_LIST =
    mapOf(AppModuleKey.BOOKS to true, AppModuleKey.MOVIES to true, AppModuleKey.RECIPES to false)

private fun list(books: Boolean, movies: Boolean = true, recipes: Boolean = false) =
    """{"modules":[{"key":"books","enabled":$books},{"key":"movies","enabled":$movies},
        {"key":"recipes","enabled":$recipes}]}"""

private fun read(method: HttpMethod, path: String, query: List<Pair<String, String>> = emptyList()) =
    ApiRequest(method, path, query, body = "{}".takeIf { method == HttpMethod.Post })

/** The reads of the databases the Books app module owns, which the offline layer keeps. */
private val BOOKS_READS = listOf(
    read(HttpMethod.Post, "/api/databases/books-db/query"),
    read(HttpMethod.Post, "/api/databases/books-db/facets"),
    read(HttpMethod.Get, "/api/items/b1", listOf("include" to "links,relations")),
    read(HttpMethod.Get, "/api/items/b1/related"),
    read(HttpMethod.Get, "/api/items/b1/page"),
)

private val CATALOG_READ = read(HttpMethod.Get, "/api/databases", listOf("limit" to "200"))
private val TASK_READ = read(HttpMethod.Get, "/api/items/t1", listOf("include" to "links,relations"))
private val OVERVIEW_READ = read(HttpMethod.Get, "/api/overview")
private val RELATED_READ = read(HttpMethod.Get, "/api/items/t1/related")
private val SCHEMA_READ = read(HttpMethod.Get, "/api/schema")

/** The reads of other databases and the ones that only list databases, which the offline layer keeps too. */
private val OTHER_READS = listOf(
    read(HttpMethod.Post, "/api/databases/tasks-db/query"),
    TASK_READ,
    CATALOG_READ,
    OVERVIEW_READ,
    RELATED_READ,
    SCHEMA_READ,
)

/** What the device answers the same reads with once the list is loaded and Books is on. */
private val WITH_BOOKS = mapOf(
    CATALOG_READ to CATALOG_WITH_BOOKS,
    OVERVIEW_READ to OVERVIEW_WITH_BOOKS,
    TASK_READ to TASK_WITH_BOOK,
    RELATED_READ to RELATED_WITH_BOOKS,
    SCHEMA_READ to LAUNCH_SCHEMA_WITH_BOOKS,
)

/** A dispatcher that runs [onDispatch] before it hands each task to [delegate]. */
private class HookedDispatcher(private val delegate: CoroutineDispatcher) : CoroutineDispatcher() {
    var onDispatch: () -> Unit = {}

    override fun isDispatchNeeded(context: CoroutineContext): Boolean = delegate.isDispatchNeeded(context)

    override fun dispatch(context: CoroutineContext, block: Runnable) {
        onDispatch()
        delegate.dispatch(context, block)
    }
}

/** The schema the collection reads of a window answer with, which they keep for the session. */
private suspend fun HttpCollectionReads.kept(): CollectionSchema =
    assertIs<RepositoryResult.Content<CollectionSchema>>(schema()).value

private suspend fun HttpCollectionReads.databaseIds(): List<String> = kept().databases.map { it.id }

/** What the server answers a read of the list that fails, as a status and a body. */
private val FAILING_READS = listOf(
    "a server error" to (HttpStatusCode.InternalServerError to """{"error":"internal"}"""),
    "a route the server does not know" to (HttpStatusCode.NotFound to """{"error":"not_found"}"""),
    "a body that is no list" to (HttpStatusCode.OK to "not json"),
)

/**
 * The server of one tenant: the app modules, the databases of Books and Tasks, and what the Books routes answer while
 * the Books app module is off, which is `404` as the real one does.
 */
private class LaunchServer {
    var books = true
    var movies = true
    var reachable = true
    var listAnswer: Pair<HttpStatusCode, String>? = null

    /** The engine answers on [dispatcher], so that a test's scheduler runs the reads that go out in the background. */
    fun engine(dispatcher: CoroutineDispatcher) = MockEngine(
        MockEngineConfig().apply {
            this.dispatcher = dispatcher
            addHandler { request ->
                if (!reachable) error("no network")
                val route = "${request.method.value} ${request.url.encodedPath}"
                when {
                    route.endsWith(APP_MODULES) -> appModules(route)
                    route.endsWith("/page.md") -> pageRoute(route)
                    route.contains("books-db") || route.contains("/api/items/b") -> booksRoute(route)
                    else -> otherRoute(route)
                }
            }
        },
    )

    private fun MockRequestHandleScope.appModules(route: String) =
        if (route.startsWith("GET")) {
            listAnswer?.let { (status, body) -> respond(body, status) } ?: respond(list(books, movies))
        } else {
            respond(list(books, movies))
        }

    /** The note page of an item: its id as the text, and `404` for an item of Books while Books is off. */
    private fun MockRequestHandleScope.pageRoute(route: String): HttpResponseData {
        val id = route.substringAfter("/api/items/").substringBefore('/')
        return if (id.startsWith("b") && !books) {
            respond("""{"error":"not_found"}""", HttpStatusCode.NotFound)
        } else {
            respond("Page of $id", HttpStatusCode.OK, headersOf(HttpHeaders.ETag, "\"v1\""))
        }
    }

    private fun MockRequestHandleScope.booksRoute(route: String) = when {
        !books -> respond("""{"error":"not_found"}""", HttpStatusCode.NotFound)
        route.startsWith("POST") -> respond("""{"items":[$BOOKS_ITEM,$OTHER_BOOK],"nextCursor":null}""")
        route == "GET /api/items/b1" -> respond(BOOKS_ITEM)
        route == "GET /api/items/b2" -> respond(OTHER_BOOK)
        else -> respond("[]")
    }

    private fun MockRequestHandleScope.otherRoute(route: String) = when (route) {
        "GET /api/databases" -> respond(if (books) CATALOG_WITH_BOOKS else CATALOG_WITHOUT_BOOKS)
        "GET /api/overview" -> respond(if (books) OVERVIEW_WITH_BOOKS else OVERVIEW_WITHOUT_BOOKS)
        "GET /api/items/t1/related" -> respond(if (books) RELATED_WITH_BOOKS else RELATED_WITHOUT_BOOKS)
        "POST /api/databases/tasks-db/query" -> respond("""{"items":[$TASK_ITEM],"nextCursor":null}""")
        "GET /api/items/t1" -> respond(if (books) TASK_WITH_BOOK else TASK_WITHOUT_BOOK)
        "GET /api/schema" -> respond(if (books) LAUNCH_SCHEMA_WITH_BOOKS else LAUNCH_SCHEMA_WITHOUT_BOOKS)
        else -> respond("""{"n":1}""")
    }
}

/** One launch of the app: a store, an offline layer and a window over the directory every launch shares. */
private class Launch(
    val api: AuthenticatedApi,
    val store: OfflineStore,
    val layer: OfflineLayer,
    private val server: LaunchServer,
) {
    /** Whether the device answers [request] without the server, which is cut off while it asks. */
    suspend fun isKept(request: ApiRequest): Boolean {
        val before = server.reachable
        server.reachable = false
        val answer = api.send(request.method, request.path, request.query, request.body)
        server.reachable = before
        return answer is ApiResponse.Success
    }

    /** What the device answers [request] with while the server is cut off, or `null` when it answers nothing. */
    suspend fun keptBody(request: ApiRequest): JsonElement? {
        val before = server.reachable
        server.reachable = false
        val answer = api.send(request.method, request.path, request.query, request.body)
        server.reachable = before
        return (answer as? ApiResponse.Success)?.let { Json.parseToJsonElement(it.body) }
    }

    /** What the device answers a read of the note page of [itemId] with while the server is cut off, or `null`. */
    suspend fun keptPage(itemId: String): String? {
        val before = server.reachable
        server.reachable = false
        val read = layer.pages.read(itemId, null)
        server.reachable = before
        return (read as? RepositoryResult.Content)?.value?.markdown
    }

    suspend fun keptList() = store.appModules.list(ACCOUNT)

    /** The answer the store holds for [request] as a JSON tree, or `null` when it holds none. */
    suspend fun keptTree(request: ApiRequest): JsonElement? =
        store.answers.answer(ACCOUNT, request.key())?.let { Json.parseToJsonElement(it.body) }

    suspend fun keepsAnswerOf(request: ApiRequest) = store.answers.answer(ACCOUNT, request.key()) != null
}

@OptIn(ExperimentalCoroutinesApi::class, ExperimentalAtomicApi::class)
class AppModulesLaunchTest {
    private val directory = newTestDirectory()
    private val server = LaunchServer()

    private fun TestScope.launchOver(
        directory: String,
        server: LaunchServer,
        token: String = SESSION.token,
        dispatcher: CoroutineDispatcher = StandardTestDispatcher(testScheduler),
    ): Launch {
        val store = OfflineStore(directory, dispatcher)
        val storage = InMemorySessionStorage().apply { save(StoredSession(SESSION.serverUrl, token)) }
        val layer = OfflineLayer(store, backgroundScope)
        val engine = server.engine(StandardTestDispatcher(testScheduler))
        return Launch(AuthenticatedApi(ApiClient(engine), storage, offline = layer) {}, store, layer, server)
    }

    private fun TestScope.launch(token: String = SESSION.token) = launchOver(directory, server, token)

    /** A launch that read what the screens read and loaded the list, then ended: what the device keeps afterwards. */
    private suspend fun TestScope.firstLaunch(load: Boolean = true) {
        val first = launch()
        (BOOKS_READS + OTHER_READS).forEach { first.api.send(it.method, it.path, it.query, it.body) }
        listOf("b1", "t1").forEach { first.layer.pages.read(it, null) }
        if (load) first.api.loadedAppModules.refresh()
    }

    @Test fun `an app module switched off while the app was closed is closed after the first list of the launch`() =
        runTest {
            firstLaunch()
            server.books = false

            val launch = launch()
            // Without a connection nothing says that Books was switched off, so the device answers by the list it kept,
            // which has Books on: the databases of the app module, the note pages and the answers that name them.
            server.reachable = false
            (BOOKS_READS + OTHER_READS).forEach { assertTrue(launch.isKept(it), "${it.path} without a connection") }
            assertEquals("Page of b1", launch.keptPage("b1"))
            assertEquals("Page of t1", launch.keptPage("t1"))
            server.reachable = true
            launch.api.loadedAppModules.refresh()

            assertEquals(1, launch.api.appModuleSwitches())
            BOOKS_READS.forEach { assertFalse(launch.keepsAnswerOf(it), "${it.path} kept") }
            server.reachable = false
            (BOOKS_READS + OTHER_READS).forEach { assertFalse(launch.isKept(it), "${it.path} after the list") }
            listOf("b1", "t1").forEach { assertNull(launch.keptPage(it), "the page of $it after the list") }
            assertEquals(BOOKS_ON_LIST + (AppModuleKey.BOOKS to false), launch.keptList())
        }

    @Test fun `a process without a connection goes by the kept list that leaves an app module off`() =
        runTest {
            server.books = false
            firstLaunch()
            val launch = launch()
            server.reachable = false

            assertTrue(launch.isKept(OTHER_READS.first()))
            assertFalse(launch.isKept(BOOKS_READS.first()))
            assertTrue(launch.api.loadedAppModules.isLoaded())
            assertEquals(false, AppModuleKey.BOOKS in launch.api.loadedAppModules.enabled.first())
            assertEquals(true, AppModuleKey.MOVIES in launch.api.loadedAppModules.enabled.first())
            assertEquals(0, launch.api.appModuleSwitches())
        }

    @Test fun `the read that adopts the kept list does not wait for the windows to be told`() =
        runTest {
            firstLaunch()
            val launch = launch()
            server.reachable = false
            launch.api.send(HttpMethod.Get, "/api/mail/threads")
            val before = testScheduler.currentTime

            assertTrue(launch.isKept(OTHER_READS.first()))

            assertEquals(before, testScheduler.currentTime)
        }

    @Test fun `a process that learned it is offline from a request outside the offline set goes by the kept list`() =
        runTest {
            firstLaunch()
            val launch = launch()
            server.reachable = false

            launch.api.send(HttpMethod.Get, "/api/mail/threads")

            assertTrue(launch.isKept(BOOKS_READS.first()))
            assertEquals("Page of b1", launch.keptPage("b1"))
        }

    @Test fun `a note page read that adopts the kept list tells the windows`() =
        runTest {
            firstLaunch()
            val launch = launch()
            var told = 0
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler), start = CoroutineStart.UNDISPATCHED) {
                launch.layer.changes.collect { told += 1 }
            }
            server.reachable = false
            launch.api.send(HttpMethod.Get, "/api/mail/threads")
            runCurrent()
            assertEquals(0, told)

            assertEquals("Page of t1", launch.keptPage("t1"))
            runCurrent()

            assertEquals(1, told)
        }

    @Test fun `a read of an app module's database before the list is loaded goes to the server alone`() =
        runTest {
            firstLaunch()
            server.books = false
            val launch = launch()

            val answer = launch.api.send(HttpMethod.Post, "/api/databases/books-db/query", body = "{}")

            assertIs<ApiResponse.Failure>(answer)
            assertEquals(HttpStatusCode.NotFound.value, answer.status)
            assertFalse(launch.keepsAnswerOf(BOOKS_READS.first()))
        }

    @Test fun `the databases of an app module that stays on are answered from the device once the list is loaded`() =
        runTest {
            firstLaunch()
            val launch = launch()
            server.reachable = false
            BOOKS_READS.forEach { assertTrue(launch.isKept(it), "${it.path} without a connection") }
            server.reachable = true

            launch.api.loadedAppModules.refresh()

            assertEquals(0, launch.api.appModuleSwitches())
            server.reachable = false
            (BOOKS_READS + OTHER_READS).forEach { assertTrue(launch.isKept(it), "${it.path} after the list") }
            assertEquals("Page of b1", launch.keptPage("b1"))
            WITH_BOOKS.forEach { (request, shown) ->
                assertEquals(Json.parseToJsonElement(shown), launch.keptBody(request), "${request.path} after")
            }
        }

    @Test fun `a schema that a window kept before the first list is read again once the list is loaded`() = runTest {
        // Books stays on, or is switched off elsewhere while the app is closed: either way the copy that was read
        // while the list was not loaded, without the databases of the app modules, is not the one to keep.
        mapOf(true to listOf("tasks-db", "books-db"), false to listOf("tasks-db")).forEach { (books, expected) ->
            val directory = newTestDirectory()
            val server = LaunchServer()
            val first = launchOver(directory, server)
            listOf(CATALOG_READ, SCHEMA_READ).forEach { first.api.send(it.method, it.path, it.query) }
            first.api.loadedAppModules.refresh()
            server.books = books
            val launch = launchOver(directory, server)
            val reads = HttpCollectionReads(launch.api)
            // The device starts offline: what a screen reads before the first list is what the gate leaves of the
            // kept schema.
            server.reachable = false
            assertEquals(listOf("tasks-db"), reads.databaseIds(), "Books $books, before the list")
            server.reachable = true

            launch.api.loadedAppModules.refresh()

            assertEquals(expected, reads.databaseIds(), "Books $books, after the list")
            assertSame(reads.kept(), reads.kept(), "Books $books, the copy read after the list is kept")
        }
    }

    @Test fun `a schema that a window read after the first list is kept until a switch`() = runTest {
        firstLaunch()
        val launch = launch()
        val reads = HttpCollectionReads(launch.api)
        launch.api.loadedAppModules.refresh()
        val schema = reads.kept()
        assertEquals(listOf("tasks-db", "books-db"), schema.databases.map { it.id })

        // A list that changes nothing leaves the copy as it is, and so does a second read of it.
        launch.api.loadedAppModules.refresh()

        assertSame(schema, reads.kept())
        assertEquals(0, launch.api.appModuleSwitches())
    }

    @Test fun `an item that a list holds is answered from that copy without a connection`() = runTest {
        firstLaunch()
        val launch = launch()
        val unseen = read(HttpMethod.Get, "/api/items/b2")
        server.reachable = false

        assertTrue(launch.isKept(unseen))

        server.reachable = true
        launch.api.loadedAppModules.refresh()
        server.reachable = false
        assertTrue(launch.isKept(unseen))
    }

    @Test fun `answers of a database that no catalog the device read gives to an app module are not held back`() =
        runTest {
            val first = launch()
            first.api.send(HttpMethod.Post, "/api/databases/books-db/query", body = "{}")
            first.api.loadedAppModules.refresh()
            val launch = launch()
            server.reachable = false

            assertTrue(launch.isKept(BOOKS_READS.first()))
        }

    @Test fun `a catalog that the server already answers without the app module does not open its databases`() =
        runTest {
            firstLaunch()
            server.books = false
            val launch = launch()

            // The screens read the catalog first, and the server's answer, which no longer names Books, replaces the
            // kept one before any Books read is made and before the list is loaded.
            // The device answers with the kept catalog at once, and the read behind it, which the scheduler of the test
            // runs, comes back with the catalog the server holds.
            launch.layer.read(SESSION, CATALOG_READ) { ApiResponse.Success(200, CATALOG_WITHOUT_BOOKS, "\"v2\"") }
            runCurrent()
            assertEquals(Json.parseToJsonElement(CATALOG_WITHOUT_BOOKS), launch.keptTree(CATALOG_READ))

            BOOKS_READS.forEach { request ->
                val answer = launch.api.send(request.method, request.path, request.query, request.body)
                assertEquals(HttpStatusCode.NotFound.value, assertIs<ApiResponse.Failure>(answer).status, request.path)
            }
            server.reachable = false
            BOOKS_READS.forEach { assertFalse(launch.isKept(it), "${it.path} offline") }
        }

    @Test fun `the related list and page of an item that no answer places are answered offline`() =
        runTest {
            val first = launch()
            first.api.send(CATALOG_READ.method, CATALOG_READ.path, CATALOG_READ.query)
            val unplaced = listOf("/api/items/zz/related", "/api/items/zz/page").map { read(HttpMethod.Get, it) }
            unplaced.forEach { first.api.send(it.method, it.path) }
            first.api.loadedAppModules.refresh()
            val launch = launch()
            server.reachable = false

            unplaced.forEach { assertTrue(launch.isKept(it), "${it.path} without a connection") }

            server.reachable = true
            launch.api.loadedAppModules.refresh()
            server.reachable = false
            unplaced.forEach { assertTrue(launch.isKept(it), "${it.path} after the list") }
        }

    @Test fun `a page that holds a local text and a page that no kept answer places are answered before the list`() =
        runTest {
            firstLaunch()
            val first = launch()
            first.layer.pages.read("zz", null)
            // The person wrote on the page of a book while the server could not be reached.
            server.reachable = false
            first.layer.pages.write("b1", "my text", "\"v1\"", "Page of b1", null)
            server.reachable = true
            val launch = launch()

            assertEquals("my text", launch.keptPage("b1"))
            assertEquals("Page of zz", launch.keptPage("zz"))
        }

    @Test fun `a list that is loaded is kept on the device even when the window that read it ends meanwhile`() =
        runTest {
            val dispatcher = HookedDispatcher(StandardTestDispatcher(testScheduler))
            val window = launchOver(directory, server, dispatcher = dispatcher)
            val reading = launch { window.api.loadedAppModules.refresh() }
            // The window ends when the list has just become the loaded one and is about to be written.
            dispatcher.onDispatch = { if (window.store.loadedAppModules.load() != null) reading.cancel() }

            reading.join()

            assertTrue(reading.isCancelled)
            assertEquals(BOOKS_ON_LIST, launch().keptList())
        }

    @Test fun `a first list drops the answers only for an app module that was on and is off`() = runTest {
        class Case(val kept: String?, val read: String, val drops: Long)
        val cases = mapOf(
            "no list kept" to Case(null, list(books = false), 0),
            "the same list" to Case(list(books = true), list(books = true), 0),
            "the same list with Books off" to Case(list(books = false), list(books = false), 0),
            "Books on and then off" to Case(list(books = true), list(books = false), 1),
            "Books off and then on" to Case(list(books = false), list(books = true), 0),
            "Movies on and then off" to Case(list(books = true), list(books = true, movies = false), 1),
            "Recipes on and then off" to Case(list(books = true, recipes = true), list(books = true), 1),
        )
        val overview = read(HttpMethod.Get, "/api/overview")
        cases.forEach { (name, case) ->
            val directory = newTestDirectory()
            val server = LaunchServer()
            val first = launchOver(directory, server)
            first.api.send(overview.method, overview.path)
            case.kept?.let { kept ->
                server.listAnswer = HttpStatusCode.OK to kept
                first.api.loadedAppModules.refresh()
            }

            val launch = launchOver(directory, server)
            server.listAnswer = HttpStatusCode.OK to case.read
            launch.api.loadedAppModules.refresh()

            assertEquals(case.drops, launch.api.appModuleSwitches(), name)
            assertEquals(case.drops == 0L, launch.keepsAnswerOf(overview), name)
        }
    }

    @Test fun `a first list that cannot be loaded leaves the list kept and the answers as they are`() = runTest {
        firstLaunch()
        server.books = false
        val launch = launch()
        val kept = launch.keptList()

        val failures: List<Pair<String, Pair<HttpStatusCode, String>?>> = FAILING_READS + ("no answer" to null)
        failures.forEach { (reason, answer) ->
            server.listAnswer = answer
            server.reachable = answer != null
            launch.api.loadedAppModules.refresh()

            assertEquals(0, launch.api.appModuleSwitches(), reason)
            assertEquals(BOOKS_ON_LIST, launch.keptList(), reason)
            (BOOKS_READS + OTHER_READS).forEach { assertTrue(launch.keepsAnswerOf(it), "$reason: ${it.path}") }
            server.reachable = false
            // A read that finds no connection cannot tell that the app module was switched off, so the list the device
            // kept, which has it on, is what the screens go by.
            assertTrue(launch.isKept(BOOKS_READS.first()), reason)
            assertTrue(launch.isKept(OTHER_READS.first()), reason)
        }

        // The list is still the first one of the launch, so the next read that succeeds is compared with the one kept.
        server.listAnswer = null
        server.reachable = true
        launch.api.loadedAppModules.refresh()

        assertEquals(1, launch.api.appModuleSwitches())
        BOOKS_READS.forEach { assertFalse(launch.keepsAnswerOf(it), it.path) }
    }

    @Test fun `every list that is loaded is kept on the device`() = runTest {
        val first = launch()
        assertNull(first.keptList())

        first.api.loadedAppModules.refresh()
        assertEquals(BOOKS_ON_LIST, first.keptList())

        // A connect that finds a switch no frame told.
        server.books = false
        first.api.loadedAppModules.refresh()
        assertEquals(BOOKS_ON_LIST + (AppModuleKey.BOOKS to false), first.keptList())

        // The window's own switch, answered with the list it made.
        server.books = true
        first.api.send(HttpMethod.Patch, APP_MODULES, body = """{"modules":{"books":true}}""")
        assertEquals(BOOKS_ON_LIST, first.keptList())
        assertEquals(BOOKS_ON_LIST, launch().keptList())
    }

    @Test fun `a switch this window made is not applied again by the next launch`() = runTest {
        val first = launch()
        first.api.loadedAppModules.refresh()
        server.books = false
        first.api.send(HttpMethod.Patch, APP_MODULES, body = """{"modules":{"books":false}}""")
        first.api.send(HttpMethod.Get, "/api/overview")

        val launch = launch()
        launch.api.loadedAppModules.refresh()

        assertEquals(0, launch.api.appModuleSwitches())
        assertTrue(launch.keepsAnswerOf(read(HttpMethod.Get, "/api/overview")))
    }

    @Test fun `a frame whose list could not be read leaves the next launch to drop what the server then holds off`() =
        runTest {
            server.books = false
            val first = launch()
            first.api.loadedAppModules.refresh()
            // Books is switched on elsewhere, and the read of the list that follows the frame finds no answer. This
            // window then reads the databases of Books before the app ends.
            server.books = true
            server.listAnswer = HttpStatusCode.InternalServerError to """{"error":"internal"}"""
            first.api.loadedAppModules.switchedByFrame()
            server.listAnswer = null
            BOOKS_READS.forEach { first.api.send(it.method, it.path, it.query, it.body) }
            assertEquals(AppModuleKey.entries.associateWith { true }, first.keptList())
            // Books is switched off again while the app is closed.
            server.books = false

            val launch = launch()
            launch.api.loadedAppModules.refresh()

            assertEquals(1, launch.api.appModuleSwitches())
            BOOKS_READS.forEach { assertFalse(launch.keepsAnswerOf(it), it.path) }
            assertEquals(
                mapOf(AppModuleKey.BOOKS to false, AppModuleKey.MOVIES to true, AppModuleKey.RECIPES to false),
                launch.keptList(),
            )
        }

    @Test fun `a frame whose list was read leaves the device with that list and the next launch drops nothing`() =
        runTest {
            server.books = false
            val first = launch()
            first.api.loadedAppModules.refresh()
            server.books = true
            first.api.loadedAppModules.switchedByFrame()
            BOOKS_READS.forEach { first.api.send(it.method, it.path, it.query, it.body) }
            assertEquals(BOOKS_ON_LIST, first.keptList())

            val launch = launch()
            launch.api.loadedAppModules.refresh()

            assertEquals(0, launch.api.appModuleSwitches())
            BOOKS_READS.forEach { assertTrue(launch.keepsAnswerOf(it), it.path) }
        }

    @Test fun `the list of another account is no baseline for a launch of this one`() = runTest {
        firstLaunch()
        server.books = false

        val other = launch(token = "other")
        other.api.loadedAppModules.refresh()

        assertEquals(0, other.api.appModuleSwitches())
        assertNull(other.store.appModules.list(ACCOUNT))
    }
}
