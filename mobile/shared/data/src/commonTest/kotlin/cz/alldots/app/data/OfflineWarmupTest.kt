package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.SessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.JournalPeriod
import cz.alldots.app.domain.JournalPeriodType
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.TaskScope
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.Headers
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.minutes
import kotlin.time.TestTimeSource

private const val WARM_TODAY = "2026-11-23"
private const val DIARY_ITEM = "day-20"
private const val SETTLE_ROUNDS = 20
private val WARM_SESSION = StoredSession("https://s.example", "tok")
private val WARM_DATABASES = listOf(
    "tasks", "projects", "people", "calendars", "invitations", "events", "sleepSettings", "sleepPlans",
)
private val WARM_SCHEMA = """{"tenant":{"timezone":"Europe/Prague","today":"$WARM_TODAY"},"databases":[""" +
    WARM_DATABASES.joinToString(",") { """{"databaseId":"db-$it","key":"$it"}""" } + "]}"
private val WARM_DATABASE_LIST = """{"databases":[""" +
    WARM_DATABASES.joinToString(",") { """{"id":"db-$it","key":"$it"}""" } + "]}"
private const val WARM_PROJECT = """{"items":[{"id":"p1","databaseId":"db-projects",""" +
    """"properties":{"name":"Garden"},"relations":{}}]}"""
private const val WARM_TIMELINE = """{"timezone":"Europe/Prague","today":"$WARM_TODAY",""" +
    """"now":{"date":"$WARM_TODAY","time":"08:00"},"from":"2026-09-21","to":"2027-02-15","items":[]}"""

private const val RECIPES_SCHEMA =
    """{"databaseId":"db-recipes","key":"recipes","name":"Recipes","quickFilters":[{"key":"all","label":"All"},""" +
        """{"key":"favorites","label":"Favorites","isDefault":true,"filter":{"type":"equals","property":"favorite",""" +
        """"value":true},"sort":[{"property":"name","direction":"asc"}]}],""" +
        """"defaultSort":{"system":"createdAt","direction":"desc"}}"""

private const val DATABASE_LIST_START = """{"databases":["""
private const val RECIPES_DATABASE = """{"databases":[{"id":"db-recipes","key":"recipes","name":"Recipes"},"""
private const val RECIPES_ITEMS =
    """{"items":[{"id":"r1","databaseId":"db-recipes","properties":{"name":"Soup"},"relations":{}}]}"""
private const val RECIPES_OVERVIEW = """{"collections":[{"databaseId":"db-recipes","ownerModuleId":"recipes"}]}"""

/** A day of the diary: the 20th has a page, the other days none. */
private fun diaryDay(day: String): String {
    val page = if (day == "2026-11-20") {
        """{"id":"$DIARY_ITEM","properties":{}},"markdown":"Friday""""
    } else {
        """null,"markdown":null"""
    }
    return """{"type":"day","period":"$day","range":{"from":"$day","to":"$day"},"today":"$WARM_TODAY",""" +
        """"item":$page,"inbox":[],"events":[],"birthdays":[]}"""
}

private val SPACE_FORM = Regex("^/api/spaces/([^/]+)(/api/.*)$")

/**
 * A server answering every read of the warm-up; each request is recorded as `METHOD path?query body`. [reachable]
 * false makes every request go unanswered, and [failing] answers `500` on those paths. It answers on [dispatcher],
 * so a test's scheduler runs the requests a background warm-up sends.
 */
private class WarmServer(dispatcher: CoroutineDispatcher) {
    val requests = mutableListOf<String>()
    var reachable = true
    val failing = mutableSetOf<String>()

    /** The shared projects `GET /api/spaces` lists; their space forms answer as the personal routes do. */
    var spaces = listOf<String>()

    /** The space a read of whose project item finds it lost. */
    var losing: String? = null

    /** The overview lists the recipes collection, and the schema describes it. */
    var listsRecipes = false

    val engine = MockEngine(
        MockEngineConfig().apply {
            this.dispatcher = dispatcher
            addHandler { request -> answer(request) }
        },
    )

    var onRequest: (String) -> Unit = {}

    private suspend fun MockRequestHandleScope.answer(request: HttpRequestData): HttpResponseData {
        check(reachable) { "no network" }
        val path = request.url.encodedPath
        val query = request.url.encodedQuery.takeIf { it.isNotEmpty() }?.let { "?$it" }.orEmpty()
        val body = request.body.toByteArray().decodeToString().takeIf { it.isNotEmpty() }?.let { " $it" }.orEmpty()
        requests += "${request.method.value} $path$query$body"
        onRequest(path)
        val json = headersOf(HttpHeaders.ContentType, "application/json")
        val space = SPACE_FORM.matchEntire(path)
        return when {
            path == "/api/spaces" -> respond(spacesAnswer(), HttpStatusCode.OK, json)
            space != null -> answerForSpace(space.groupValues[1], space.groupValues[2], json)
            else -> answerFor(path, json)
        }
    }

    private fun MockRequestHandleScope.answerForSpace(id: String, inner: String, json: Headers): HttpResponseData {
        if (id == losing && inner == "/api/items/p1") spaces = spaces - id
        return if (id in spaces) answerFor(inner, json) else respond("{}", HttpStatusCode.NotFound, json)
    }

    private fun spacesAnswer() = """{"spaces":[""" + spaces.joinToString(",") {
        """{"id":"$it","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
            """"project":{"id":"p1","name":"Garden"}}"""
    } + "]}"

    private fun MockRequestHandleScope.answerFor(path: String, json: Headers): HttpResponseData {
        return when {
            path in failing -> respond("{}", HttpStatusCode.InternalServerError, json)
            path == "/api/items/$DIARY_ITEM/page.md" ->
                respond("Friday", HttpStatusCode.OK, headersOf(HttpHeaders.ETag, "\"v1\""))
            path == "/api/items/p1/page.md" ->
                respond("Notes of the garden", HttpStatusCode.OK, headersOf(HttpHeaders.ETag, "\"v2\""))
            path.startsWith("/api/journal/periods/day/") ->
                respond(diaryDay(path.substringAfterLast('/')), HttpStatusCode.OK, json)
            else -> respond(answerOf(path), HttpStatusCode.OK, json)
        }
    }

    private fun recipesAnswerOf(path: String): String? = when (path) {
        "/api/schema" -> WARM_SCHEMA.replace("]}", ",$RECIPES_SCHEMA]}")
        "/api/databases" -> WARM_DATABASE_LIST.replace(DATABASE_LIST_START, RECIPES_DATABASE)
        "/api/overview" -> RECIPES_OVERVIEW
        "/api/databases/db-recipes/query" -> RECIPES_ITEMS
        else -> null
    }

    private fun answerOf(path: String): String = recipesAnswerOf(path).takeIf { listsRecipes } ?: when (path) {
        "/api/schema" -> WARM_SCHEMA
        "/api/databases" -> WARM_DATABASE_LIST
        "/api/databases/db-projects/query" -> WARM_PROJECT
        "/api/calendar/timeline" -> WARM_TIMELINE
        "/api/sleep/nights" -> """{"nights":[]}"""
        "/api/inbox/cards" -> """{"cards":[],"total":0}"""
        "/api/inbox-types" -> """{"types":[]}"""
        else -> if (path.endsWith("/query") || path == "/api/calendar/agenda") """{"items":[]}""" else "{}"
    }

    fun count(prefix: String) = requests.count { it.startsWith(prefix) }
}

/** The session of [inner]; after [arm], its next read throws, as a read that fails unexpectedly inside a repository. */
private class ThrowingStorage(private val inner: SessionStorage) : SessionStorage by inner {
    private var armed = false

    fun arm() {
        armed = true
    }

    override fun load(): StoredSession? {
        if (!armed) return inner.load()
        armed = false
        throw IllegalStateException("the session cannot be read")
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class OfflineWarmupTest {
    private val directory = newTestDirectory()
    private lateinit var server: WarmServer
    private val time = TestTimeSource()
    private val storage = InMemorySessionStorage().apply { save(WARM_SESSION) }

    /** The layer of a test, and the server it reaches, which answers on the test's scheduler. */
    private fun TestScope.layer(): OfflineLayer = OfflineLayer(
        OfflineStore(directory, StandardTestDispatcher(testScheduler)),
        backgroundScope,
        time,
        QueueClock(now = { "2026-11-23T10:00:00Z" }, random = { 0.0 }, today = { WARM_TODAY }),
    ).also { server = WarmServer(StandardTestDispatcher(testScheduler)) }

    private fun api(layer: OfflineLayer) = AuthenticatedApi(ApiClient(server.engine), storage, offline = layer) {}

    private fun <T> RepositoryResult<T>.content(): T = assertIs<RepositoryResult.Content<T>>(this).value

    @Test fun `a warm-up sends each read of the screens once with their requests`() = runTest {
        val api = api(layer())
        OfflineWarmup(api) { WARM_TODAY }.run { true }

        val expected = listOf(
            "GET /api/schema",
            "GET /api/databases?limit=200",
            "POST /api/databases/db-projects/query {\"include\":{\"relations\":{\"parent\":[]}},\"limit\":200}",
            "POST /api/databases/db-people/query {\"limit\":200}",
            "POST /api/databases/db-calendars/query {\"include\":{\"relations\":{\"account\":[\"addresses\"]}}}",
            "POST /api/databases/db-invitations/query {}",
            "GET /api/calendar/timeline?from=2026-09-21&to=2026-11-16",
            "POST /api/databases/db-calendars/query {}",
            "GET /api/badge-counts",
            "GET /api/calendar/timeline?from=2026-10-19&to=2026-12-14",
            "GET /api/calendar/timeline?from=2026-11-23&to=2027-01-18",
            "GET /api/calendar/timeline?from=2026-12-21&to=2027-02-15",
            "GET /api/calendar/agenda?from=2026-11-23&direction=forward&limit=50",
        ) + (16..20).map { "GET /api/journal/periods/day/2026-11-$it" } + "GET /api/items/$DIARY_ITEM/page.md" +
            (21..30).map { "GET /api/journal/periods/day/2026-11-$it" } + listOf(
                "GET /api/overview",
                "POST /api/databases/db-projects/query {\"filter\":{\"type\":\"equals\",\"property\":\"pinned\"," +
                    "\"value\":true},\"limit\":200}",
                "POST /api/databases/db-sleepSettings/query {}",
                "POST /api/databases/db-sleepPlans/query {}",
                "GET /api/sleep/nights?from=2026-11-23&to=2026-11-23",
                "GET /api/inbox/cards",
                "GET /api/inbox-types",
                "GET /api/transcripts?limit=100",
                "GET /api/mail/threads/facets?includeSubprojects=true",
                "GET /api/mail/mailboxes",
                "GET /api/items/p1?include=links%2Cderived",
                "GET /api/items/p1/related?includeSubprojects=true",
                "GET /api/items/p1/page",
                "GET /api/items/p1/page.md",
            )
        val tasks = server.requests.filter { it.startsWith("POST /api/databases/db-tasks/query") }
        assertEquals(TaskScope.entries.size, tasks.distinct().size)
        // The reads of one screen go out together, so only which requests went out, each once, is fixed. The server
        // has no batch route, so the first batch is refused and every read of it goes out alone.
        val batches = server.requests.filter { it.startsWith("POST /api/batch-read") }
        assertEquals(1, batches.size)
        assertEquals(expected.sorted(), (server.requests - tasks.toSet() - batches.toSet()).sorted())
        assertEquals(0, server.count("GET /api/inbox/cards/count"))
    }

    @Test fun `a warm-up keeps the first page of a collection under the query its screen opens with`() = runTest {
        val layer = layer()
        server.listsRecipes = true
        val api = api(layer)
        OfflineWarmup(api) { WARM_TODAY }.run { true }
        server.reachable = false

        val reads = HttpCollectionReads(api)
        val recipes = reads.schema().content().databaseById("db-recipes")
        checkNotNull(recipes)
        val page = reads.query(recipes, recipes.openingQuery()).content()
        assertEquals(listOf("r1"), page.items.map { it.id })
    }

    @Test fun `after a warm-up the screens open without a connection`() = runTest {
        val layer = layer()
        val api = api(layer)
        OfflineWarmup(api) { WARM_TODAY }.run { true }
        layer.frameArrived()
        server.reachable = false

        val december = HttpCalendarRepository(api, CalendarChanges())
            .window(CalendarDay(2026, 11, 23), CalendarDay(2027, 1, 18)).content()
        assertEquals(WARM_TODAY, december.timeline.today.toString())
        val journal = HttpJournalRepository(api)
        val friday = journal.period(JournalPeriod(JournalPeriodType.DAY, "2026-11-20")).content()
        assertEquals(DIARY_ITEM, friday.itemId)
        assertEquals(PageDocument("Friday", "\"v1\""), journal.page(DIARY_ITEM).content())
        val work = WorkData(api)
        TaskScope.entries.forEach { scope -> work.tasks.tasks(scope).content() }
        HttpOverviewRepository(api).load().content()
        assertEquals(listOf("Garden"), work.catalog.projects().content().map { it.title })
        assertEquals("Notes of the garden", HttpCollectionReads(api).page("p1").content().markdown)
        HttpNotePageRepository(api, journal).info("p1").content()
    }

    @Test fun `a read that fails is left as it is and the next ones go on`() = runTest {
        val api = api(layer())
        server.failing += "/api/overview"
        OfflineWarmup(api) { WARM_TODAY }.run { true }
        assertEquals(1, server.count("GET /api/overview"))
        assertEquals(1, server.count("GET /api/inbox-types"))
    }

    @Test fun `a read that throws is left as it is and the next ones go on`() = runTest {
        val layer = layer()
        val throwing = ThrowingStorage(storage)
        val api = AuthenticatedApi(ApiClient(server.engine), throwing, offline = layer) {}
        runCurrent()
        throwing.arm()
        OfflineWarmup(api) { WARM_TODAY }.run { true }
        assertEquals("GET /api/databases?limit=200", server.requests.first())
        assertEquals(1, server.count("GET /api/inbox-types"))
    }

    @Test fun `the reads stop once the process is offline`() = runTest {
        val api = api(layer())
        var checks = 0
        OfflineWarmup(api) { WARM_TODAY }.run { ++checks <= 2 }
        assertEquals(listOf("GET /api/schema", "GET /api/databases?limit=200"), server.requests)
    }

    @Test fun `a day that cannot be read sends nothing`() = runTest {
        OfflineWarmup(api(layer())) { "nonsense" }.run { true }
        assertTrue(server.requests.isEmpty())
    }

    @Test fun `a window that starts with a session warms up and again only after 30 minutes`() = runTest {
        val layer = layer()
        layer.warmUpWith(OfflineWarmup(api(layer)) { WARM_TODAY })
        settle()
        assertEquals(1, server.count("GET /api/overview"))

        layer.connected()
        settle()
        time += 29.minutes
        layer.connected()
        settle()
        assertEquals(1, server.count("GET /api/overview"))

        time += 1.minutes
        layer.connected()
        settle()
        assertEquals(2, server.count("GET /api/overview"))
    }

    @Test fun `a window that starts offline or signed out warms up only once a later trigger finds it online`() =
        runTest {
            val layer = layer()
            storage.save(null)
            layer.warmUpWith(OfflineWarmup(api(layer)) { WARM_TODAY })
            runCurrent()
            assertTrue(server.requests.isEmpty())

            storage.save(WARM_SESSION)
            layer.observed(ApiResponse.Failure(FailureKind.UNAVAILABLE, null))
            layer.connected()
            layer.observed(ApiResponse.Failure(FailureKind.UNAVAILABLE, null))
            runCurrent()
            assertEquals(0, server.count("GET /api/overview"))

            layer.observed(ApiResponse.Success(200, "{}"))
            settle()
            assertEquals(1, server.count("GET /api/overview"))
        }

    @Test fun `the warm-up reads after the queue replayed what was written offline`() = runTest {
        val layer = layer()
        val api = api(layer)
        server.reachable = false
        api.send(HttpMethod.Delete, "/api/items/t1")
        server.reachable = true
        layer.warmUpWith(OfflineWarmup(api) { WARM_TODAY })
        runCurrent()
        val delete = server.requests.indexOf("DELETE /api/items/t1")
        assertTrue(delete >= 0)
        assertTrue(delete < server.requests.indexOf("GET /api/schema"))
    }

    /** Lets a warm-up of the window run to its end, its batches included. */
    private fun TestScope.settle() {
        repeat(SETTLE_ROUNDS) {
            runCurrent()
            advanceTimeBy(50)
        }
    }

    private suspend fun TestScope.warmedUpFor(api: AuthenticatedApi, layer: OfflineLayer) {
        api.spaces.refresh()
        layer.warmUpWith(OfflineWarmup(api) { WARM_TODAY })
        settle()
    }

    private fun spaceRequests(space: String) = server.requests.filter { "/api/spaces/$space/" in it }

    @Test fun `offline after one warm-up both shared projects open in their tenant`() = runTest {
        val layer = layer()
        val api = api(layer)
        server.spaces = listOf(SPACE_A, SPACE_B)
        warmedUpFor(api, layer)
        server.reachable = false

        listOf(SPACE_A, SPACE_B).forEach { space ->
            val tenant = api.inSpace(space)
            val collections = HttpCollectionReads(tenant)
            collections.schema().content()
            val work = WorkData(tenant)
            TaskScope.entries.forEach { scope -> work.tasks.tasks(scope).content() }
            HttpCalendarRepository(tenant, CalendarChanges())
                .window(CalendarDay(2026, 11, 23), CalendarDay(2027, 1, 18)).content()
            HttpCalendarAgendaRepository(tenant).page(CalendarDay(2026, 11, 23), null).content()
            assertEquals("Notes of the garden", collections.page("p1").content().markdown)
            HttpNotePageRepository(tenant, HttpJournalRepository(tenant)).info("p1").content()
            listOf("journal", "sleep", "inbox", "transcripts", "mail").forEach { personal ->
                assertTrue(spaceRequests(space).none { personal in it }, personal)
            }
        }
    }

    @Test fun `a second warm-up within 30 minutes reads only a project that is new`() = runTest {
        val layer = layer()
        val api = api(layer)
        server.spaces = listOf(SPACE_A)
        warmedUpFor(api, layer)
        val before = spaceRequests(SPACE_A).size

        server.spaces = listOf(SPACE_A, SPACE_B)
        api.spaces.refresh()
        time += 1.minutes
        layer.connected()
        settle()

        assertEquals(before, spaceRequests(SPACE_A).size)
        assertTrue(spaceRequests(SPACE_B).any { it.startsWith("GET /api/spaces/$SPACE_B/api/schema") })
        assertEquals(1, server.count("GET /api/overview"))
    }

    @Test fun `a project lost and joined again within 30 minutes is read again`() = runTest {
        val layer = layer()
        val api = api(layer)
        server.spaces = listOf(SPACE_A)
        warmedUpFor(api, layer)

        server.spaces = emptyList()
        api.spaces.refresh()
        server.spaces = listOf(SPACE_A)
        api.spaces.refresh()
        server.requests.clear()
        time += 1.minutes
        layer.connected()
        settle()

        assertTrue(spaceRequests(SPACE_A).any { it.startsWith("GET /api/spaces/$SPACE_A/api/schema") })
    }

    @Test fun `a project lost halfway stops its own reads only`() = runTest {
        val layer = layer()
        val api = api(layer)
        server.spaces = listOf(SPACE_A, SPACE_B)
        server.losing = SPACE_A
        warmedUpFor(api, layer)

        assertTrue(spaceRequests(SPACE_A).none { "page.md" in it || "tasks" in it || "calendar" in it })
        assertTrue(spaceRequests(SPACE_B).any { "page.md" in it })
        assertTrue(spaceRequests(SPACE_B).any { "calendar/agenda" in it })
    }

    @Test fun `the reads of a project stop once another account signs in`() = runTest {
        val layer = layer()
        val api = api(layer)
        server.spaces = listOf(SPACE_A)
        server.onRequest = { path ->
            if (path.endsWith("/$SPACE_A/api/schema")) storage.save(StoredSession("https://s.example", "other"))
        }

        warmedUpFor(api, layer)

        assertEquals(1, spaceRequests(SPACE_A).size)
    }
}
