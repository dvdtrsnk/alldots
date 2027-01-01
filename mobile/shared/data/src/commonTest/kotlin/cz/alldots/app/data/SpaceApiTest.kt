package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.LoadDeviceReminders
import cz.alldots.app.domain.PageContent
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceReminderCalendar
import cz.alldots.app.domain.SpaceReminderCalendars
import cz.alldots.app.domain.SpaceZones
import cz.alldots.app.domain.UpcomingReminder
import cz.alldots.app.domain.map
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import kotlinx.datetime.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private data class SentRequest(val method: String, val path: String, val query: String, val body: String)

private val SESSION = StoredSession("https://s.example", "tok")

/** The routes the space form serves that [SpaceApiTest] sends, and the ones of a family that stays personal. */
private val SPACE_ROUTES = listOf(
    Triple(HttpMethod.Get, "/api/schema", null),
    Triple(HttpMethod.Get, "/api/items/i1", null),
    Triple(HttpMethod.Post, "/api/databases/d1/query", """{"limit":5}"""),
    Triple(HttpMethod.Patch, "/api/items/i1", """{"properties":{"name":"A"}}"""),
    Triple(HttpMethod.Put, "/api/items/i1/page.md", "# Page"),
    Triple(HttpMethod.Post, "/api/items/i1/page/subpages", """{"fromBlockIds":["b1"]}"""),
    Triple(HttpMethod.Delete, "/api/items/i1", null),
    Triple(HttpMethod.Get, "/api/calendar/reminders", null),
    Triple(HttpMethod.Get, "/api/calendar/timeline", null),
    Triple(HttpMethod.Get, "/api/calendar/agenda", null),
    Triple(HttpMethod.Get, "/api/calendar/feed-link", null),
    Triple(HttpMethod.Post, "/api/calendar/feed-link", null),
    Triple(HttpMethod.Delete, "/api/calendar/feed-link", null),
    Triple(HttpMethod.Get, "/api/calendar/calendars/c1/cancellation-impact", null),
    Triple(HttpMethod.Post, "/api/calendar/items/i1/duplicate", """{"date":"2026-12-21"}"""),
    Triple(HttpMethod.Put, "/api/tasks/t1/recurrence", """{"preset":"daily"}"""),
    Triple(HttpMethod.Delete, "/api/tasks/t1/recurrence", null),
    Triple(HttpMethod.Post, "/api/tasks/t1/recurrence/skip", null),
    Triple(HttpMethod.Post, "/api/tasks/series/s1/occurrences/2026-12-21", null),
    Triple(HttpMethod.Put, "/api/tasks/t1/host-events/e1", null),
    Triple(HttpMethod.Delete, "/api/tasks/t1/host-events/e1", null),
    Triple(HttpMethod.Delete, "/api/tasks/t1/host-events", """{"date":"2026-12-21"}"""),
    Triple(HttpMethod.Put, "/api/tasks/t1/completed-in-event/e1", null),
    Triple(HttpMethod.Put, "/api/tasks/t1/day-time/2026-12-21", """{"timeFrom":"09:00"}"""),
    Triple(HttpMethod.Post, "/api/events/series/s1/occurrences/2026-12-21", null),
    Triple(HttpMethod.Post, "/api/events/series/s1/end", """{"from":"2026-12-21"}"""),
    Triple(HttpMethod.Post, "/api/events/series/s1/split", """{"from":"2026-12-21"}"""),
    Triple(HttpMethod.Post, "/api/events/pages/s1@2026-12-21", null),
    Triple(HttpMethod.Get, "/api/events/e1/tasks", null),
    Triple(HttpMethod.Get, "/api/events/e1/transcript-action-items", null),
    Triple(HttpMethod.Get, "/api/events/e1/bindings", null),
    Triple(HttpMethod.Get, "/api/calendar/write-through", null),
    Triple(HttpMethod.Put, "/api/calendar/write-through", """{"writeThrough":true}"""),
    Triple(HttpMethod.Get, "/api/projects/p1/agent-guidance", null),
    Triple(HttpMethod.Post, "/api/projects/p1/heartbeats", """{"name":"A"}"""),
    Triple(HttpMethod.Post, "/api/heartbeats/h1/trigger", null),
    Triple(HttpMethod.Post, "/api/agent-guidance-drift/f1/resolve", """{"choice":"dismiss"}"""),
    Triple(HttpMethod.Get, "/api/agent-runs/r1", null),
    Triple(HttpMethod.Get, "/api/mcp-servers", null),
    Triple(HttpMethod.Get, "/api/habits", null),
    Triple(HttpMethod.Get, "/api/habits/s1", null),
    Triple(HttpMethod.Put, "/api/tasks/series/s1/habit", null),
    Triple(HttpMethod.Delete, "/api/tasks/series/s1/habit", null),
    Triple(HttpMethod.Get, "/api/mail/threads", null),
    Triple(HttpMethod.Get, "/api/mail/threads/th1", null),
    Triple(HttpMethod.Get, "/api/mail/messages/m1/content", null),
    Triple(HttpMethod.Post, "/api/mail/messages/m1/attachments/a1/save", "{}"),
    Triple(HttpMethod.Post, "/api/mail/threads/th1/tasks", null),
    Triple(HttpMethod.Delete, "/api/mail/threads/th1/project", null),
    Triple(HttpMethod.Get, "/api/calendar/events/e1/attendance", null),
    Triple(HttpMethod.Post, "/api/calendar/events/e1/attendance/respond", """{"response":"accepted"}"""),
    Triple(HttpMethod.Post, "/api/calendar/events/e1/attendance/invitees", """{"emails":["a@b.cz"]}"""),
)

private val PERSONAL_ONLY = listOf(
    HttpMethod.Get to "/api/overview",
    HttpMethod.Post to "/api/calendar/events/e1/attendance",
    HttpMethod.Get to "/api/calendar/events/e1/attendance/respond",
    HttpMethod.Get to "/api/events/e1/people",
    HttpMethod.Post to "/api/events/e1/invitations",
    HttpMethod.Post to "/api/events/pages",
    HttpMethod.Get to "/api/events",
    HttpMethod.Get to "/api/calendar/calendars/c1",
    HttpMethod.Get to "/api/calendar/timeline/day",
    HttpMethod.Get to "/api/calendar/feed-link/more",
    HttpMethod.Get to "/api/calendar/write-through/more",
    HttpMethod.Get to "/api/events/e1/bindings/more",
    HttpMethod.Get to "/api/calendar/feeds/token",
    HttpMethod.Get to "/api/calendar/calendars/c1/cancellation-impact/more",
    HttpMethod.Get to "/api/mail/threads/changes",
    HttpMethod.Get to "/api/mail/threads/facets",
    HttpMethod.Get to "/api/mail/threads/th1/tasks",
    HttpMethod.Post to "/api/mail/threads",
    HttpMethod.Post to "/api/mail/threads/th1/reply",
    HttpMethod.Patch to "/api/mail/threads/th1",
    HttpMethod.Delete to "/api/mail/threads/th1",
    HttpMethod.Post to "/api/mail/threads/th1/project",
    HttpMethod.Get to "/api/mail/messages/m1",
    HttpMethod.Get to "/api/mail/messages/m1/attachments/a1/save",
    HttpMethod.Post to "/api/mail/messages",
    HttpMethod.Get to "/api/mail/accounts",
    HttpMethod.Get to "/api/mail/mailboxes",
    HttpMethod.Get to "/api/inbox/cards",
    HttpMethod.Get to "/api/inbox-types",
    HttpMethod.Get to "/api/semp-status/summary",
    HttpMethod.Get to "/api/journal/periods/day/2026-12-19",
    HttpMethod.Get to "/api/sleep/nights",
)

private const val CALENDAR_SCHEMA = """{"databases":[{"databaseId":"db-cal","key":"calendars"},
    {"databaseId":"db-set","key":"sleepSettings"},{"databaseId":"db-plan","key":"sleepPlans"}]}"""
private const val SLEEP_OFF = """{"items":[{"id":"set1","version":"1","properties":{"enabled":false,
    "showInCalendar":true,"muteSemp":false,"alarmSound":"piano","alarmSnooze":true,"goalMinutes":480,
    "prepReminder":false,"prepReminderMinutes":30}}]}"""

/** A timeline with one event of [tenant] on 21 December 2026 at 10:00 UTC that reminds 15 minutes before. */
private fun timelineOf(tenant: String) = """{"timezone":"UTC","today":"2026-12-21",
    "now":{"date":"2026-12-21","time":"06:00"},"from":"2026-12-01","to":"2026-12-31","items":[{"kind":"event",
    "id":"event-$tenant","title":"Standup","date":"2026-12-21","timeFrom":"10:00","timeTo":"10:30",
    "alertMinutes":15,"version":"v1"}]}"""

@OptIn(ExperimentalCoroutinesApi::class)
class SpaceApiTest {
    private val directory = newTestDirectory()
    private val sent = mutableListOf<SentRequest>()
    private var listed = listOf(SPACE_A, SPACE_B)
    private var gone = emptySet<String>()
    private var listStatus = HttpStatusCode.OK

    /** Holds back the answer of a `GET /api/spaces`, which is what the server listed when it was asked. */
    private var beforeList: suspend () -> Unit = {}
    private var down = false

    private fun TestScope.api(offline: Boolean = false): AuthenticatedApi {
        val config = MockEngineConfig().apply {
            dispatcher = StandardTestDispatcher(testScheduler)
            addHandler { request ->
                check(!down) { "no network" }
                val path = request.url.encodedPath
                val body = request.body.toByteArray().decodeToString()
                sent += SentRequest(request.method.value, path, request.url.encodedQuery, body)
                val space = SPACES_FORM.matchEntire(path)?.groupValues?.get(1)
                when {
                    path == "/api/spaces" -> spacesBody().let { listed ->
                        beforeList()
                        respond(listed, listStatus, JSON)
                    }
                    space != null && space in gone -> respond("{}", HttpStatusCode.NotFound, JSON)
                    path.endsWith("/api/items/missing") -> respond("{}", HttpStatusCode.NotFound, JSON)
                    path.endsWith("/page.md") && request.method == HttpMethod.Get ->
                        respond("Page of ${space ?: "personal"}", headers = headersOf(HttpHeaders.ETag, "\"v1\""))
                    else -> respond(bodyOf(path.removePrefix("/api/spaces/$space"), space), HttpStatusCode.OK, JSON)
                }
            }
        }
        val storage = InMemorySessionStorage().apply { save(SESSION) }
        val layer = OfflineLayer(OfflineStore(directory, StandardTestDispatcher(testScheduler)), backgroundScope)
            .takeIf { offline }
        return AuthenticatedApi(ApiClient(MockEngine(config)), storage, offline = layer) {}
    }

    private fun bodyOf(path: String, space: String?): String = when (path) {
        "/api/schema" -> CALENDAR_SCHEMA
        "/api/calendar/timeline" -> timelineOf(space ?: "personal")
        "/api/databases/db-cal/query", "/api/databases/db-plan/query" -> """{"items":[]}"""
        "/api/databases/db-set/query" -> SLEEP_OFF
        else -> """{"id":"i1","properties":{"name":"x"}}"""
    }

    private fun spacesBody() = """{"spaces":[${
        listed.joinToString(",") {
            """{"id":"$it","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
                """"project":{"id":"p-$it","name":"S"}}"""
        }
    }]}"""

    private suspend fun AuthenticatedApi.sendRoute(route: Triple<HttpMethod, String, String?>) =
        send(route.first, route.second, listOf("x" to "1"), route.third)

    @Test fun `a request of a space reaches its space form with the method and query and body of its personal form`() =
        runTest {
            val api = api()
            val inSpace = api.inSpace(SPACE_A)
            SPACE_ROUTES.forEach { route ->
                api.sendRoute(route)
                inSpace.sendRoute(route)
            }
            val personal = sent.filterIndexed { index, _ -> index % 2 == 0 }
            val space = sent.filterIndexed { index, _ -> index % 2 == 1 }
            assertEquals(SPACE_ROUTES.size, space.size)
            assertEquals(SPACE_ROUTES.map { it.second }, personal.map { it.path })
            assertEquals(personal.map { it.copy(path = "/api/spaces/$SPACE_A${it.path}") }, space)
            assertTrue(personal.all { it.query == "x=1" })
        }

    @Test fun `an upload and a download of a space go to its space form`() = runTest {
        val api = api().inSpace(SPACE_B)
        api.upload("/api/files", RawBody("text/plain", "hello".encodeToByteArray()), emptyList())
        api.download("/api/blobs/b1")
        assertEquals(
            listOf("/api/spaces/$SPACE_B/api/files", "/api/spaces/$SPACE_B/api/blobs/b1"),
            sent.map { it.path },
        )
    }

    @Test fun `a request of a family that stays personal is not sent from a space but is from the personal tenant`() =
        runTest {
            val api = api()
            val inSpace = api.inSpace(SPACE_A)
            PERSONAL_ONLY.forEach { (method, path) ->
                val refused = inSpace.send(method, path)
                assertEquals(ApiResponse.Failure(FailureKind.NOT_FOUND, 404), refused, path)
            }
            assertTrue(sent.isEmpty())

            PERSONAL_ONLY.forEach { (method, path) -> api.send(method, path) }
            assertEquals(PERSONAL_ONLY.map { it.second }, sent.map { it.path })
        }

    @Test fun `a request that the server answers not found for a space that is still listed deletes nothing`() =
        runTest {
            val api = api(offline = true)
            val inSpace = api.inSpace(SPACE_A)
            inSpace.send(HttpMethod.Get, "/api/items/i1")
            val lost = lostSpaces(api)

            val missing = inSpace.send(HttpMethod.Get, "/api/items/missing")

            assertIs<ApiResponse.Failure>(missing)
            assertEquals(listOf("GET /api/spaces"), sent.drop(2).map { "${it.method} ${it.path}" })
            assertTrue(lost.isEmpty())
            assertNotNull(keptItem(api, SPACE_A))
        }

    @Test fun `a request that answers not found for a space that is gone from the list deletes it and emits its id`() =
        runTest {
            val api = api(offline = true)
            SCOPES_OF_API.forEach { space -> (space?.let(api::inSpace) ?: api).send(HttpMethod.Get, "/api/items/i1") }
            val lost = lostSpaces(api)
            listed = listOf(SPACE_B)
            gone = setOf(SPACE_A)

            val answer = api.inSpace(SPACE_A).send(HttpMethod.Post, "/api/databases/d1/query", body = "{}")

            assertIs<ApiResponse.Failure>(answer)
            assertEquals(listOf(SPACE_A), lost)
            assertNull(keptItem(api, SPACE_A))
            assertNotNull(keptItem(api, null))
            assertNotNull(keptItem(api, SPACE_B))
        }

    @Test fun `the list read again names the spaces the device kept something of and finds them gone`() = runTest {
        val api = api(offline = true)
        api.inSpace(SPACE_A).send(HttpMethod.Get, "/api/items/i1")
        api.inSpace(SPACE_B).send(HttpMethod.Get, "/api/items/i1")
        val lost = lostSpaces(api)
        listed = listOf(SPACE_B)

        // A process that never read the list before knows of the spaces from what it kept.
        val restarted = api(offline = true)
        val restartedLost = lostSpaces(restarted)
        assertEquals(setOf(SPACE_B), restarted.spaces.refresh())

        assertEquals(listOf(SPACE_A), restartedLost)
        assertTrue(lost.isEmpty())
        assertNull(keptItem(restarted, SPACE_A))
        assertNotNull(keptItem(restarted, SPACE_B))
    }

    @Test fun `a list that cannot be read changes nothing`() = runTest {
        val api = api(offline = true)
        api.inSpace(SPACE_A).send(HttpMethod.Get, "/api/items/i1")
        val lost = lostSpaces(api)
        listed = emptyList()
        val unreadable = api.spaces

        assertEquals(emptySet(), unreadable.refresh())
        assertEquals(listOf(SPACE_A), lost)

        val offlineApi = AuthenticatedApi(
            ApiClient(MockEngine { respond("", HttpStatusCode.ServiceUnavailable) }),
            InMemorySessionStorage().apply { save(SESSION) },
        ) {}
        assertNull(offlineApi.spaces.refresh())
    }

    @Test fun `a list that cannot be read after a request answers not found deletes nothing`() = runTest {
        val api = api(offline = true)
        api.inSpace(SPACE_A).send(HttpMethod.Get, "/api/items/i1")
        val lost = lostSpaces(api)
        gone = setOf(SPACE_A)
        listStatus = HttpStatusCode.ServiceUnavailable

        assertIs<ApiResponse.Failure>(api.inSpace(SPACE_A).send(HttpMethod.Get, "/api/items/i2"))

        assertTrue(lost.isEmpty())
        assertNotNull(keptItem(api, SPACE_A))
    }

    @Test fun `a device that kept only the members of a space finds it lost after a restart`() = runTest {
        val members = "/api/spaces/$SPACE_A/members"
        api(offline = true).send(HttpMethod.Get, members)
        listed = listOf(SPACE_B)

        val restarted = api(offline = true)
        val lost = lostSpaces(restarted)
        restarted.spaces.refresh()

        assertEquals(listOf(SPACE_A), lost)
        val key = ApiRequest(HttpMethod.Get, members).key()
        assertNull(checkNotNull(restarted.offline).store.answers.answer(accountKey(SESSION), key))
    }

    @Test fun `the page of an item of a space is read from the space and is another one than the personal page`() =
        runTest {
            val api = api(offline = true)
            val tenants = listOf(SPACE_A, null, SPACE_B)
            suspend fun pages() = tenants.map { space ->
                HttpCollectionReads(space?.let(api::inSpace) ?: api).page("i1")
            }
            val expected =
                tenants.map { RepositoryResult.Content(PageContent("Page of ${it ?: "personal"}", "\"v1\"")) }

            assertEquals(expected, pages())
            val forms = listOf("/api/spaces/$SPACE_A", "", "/api/spaces/$SPACE_B")
            assertEquals(forms.map { "GET $it/api/items/i1/page.md" }, sent.map { "${it.method} ${it.path}" })

            withoutConnection(api)
            assertEquals(expected, pages())
        }

    @Test fun `the list that found the loss is the kept one and a calendar that reloads asks the space no more`() =
        runTest {
            val api = api(offline = true)
            val spaces = HttpSpacesRepository(api)
            suspend fun listedNow() = (spaces.spaces() as? RepositoryResult.Content)?.value?.map { it.id }
            val zones = SpaceZones(spaces::spaces, HttpCollectionReads(api)::refreshSchema)
            val personal = HttpCalendarRepository(api, CalendarChanges())
            val spaceOf = { space: String ->
                val inSpace = api.inSpace(space)
                SpaceCalendars(
                    HttpCalendarRepository(inSpace, CalendarChanges()),
                    HttpCalendarAgendaRepository(inSpace),
                    HttpCalendarCatalogRepository(inSpace, CalendarChanges()),
                )
            }
            val noProjects = suspend { RepositoryResult.Content(ProjectTree.of(emptyList())) }
            val calendar =
                MergedCalendarRepository(personal, spaces, zones, spaceOf, noProjects, api, ItemTenants())
            suspend fun entries(): Set<String>? {
                val window = calendar.window(CalendarDay(2026, 12, 1), CalendarDay(2026, 12, 31))
                return (window as? RepositoryResult.Content)?.value?.timeline?.entries?.map { it.id }?.toSet()
            }
            assertEquals(setOf("event-personal", "event-$SPACE_A", "event-$SPACE_B"), entries())
            val lost = lostSpaces(api)
            listed = listOf(SPACE_B)
            gone = setOf(SPACE_A)

            api.inSpace(SPACE_A).send(HttpMethod.Get, "/api/items/i2")
            assertEquals(listOf(SPACE_A), lost)
            sent.clear()
            var reloads = 0
            while (lost.isNotEmpty() && reloads < 5) {
                lost.clear()
                reloads += 1
                assertEquals(setOf("event-personal", "event-$SPACE_B"), entries())
            }

            assertEquals(1, reloads)
            assertEquals(listOf(SPACE_B), listedNow())
            assertEquals(setOf("event-personal" to null, "event-$SPACE_B" to SPACE_B), planned(api))
            assertTrue(sent.none { SPACE_A in it.path || it.path == "/api/spaces" }, "$sent")
            withoutConnection(api)
            assertEquals(listOf(SPACE_B), listedNow())
            assertEquals(setOf("event-personal", "event-$SPACE_B"), entries())
        }

    @Test fun `a caller that goes away does not leave a loss half told`() = runTest {
        val api = api(offline = true)
        val store = checkNotNull(api.offline).store
        val list = ApiRequest(HttpMethod.Get, "/api/spaces").key()
        val lost = lostSpaces(api)
        val told = (0 until 40).map { step ->
            listed = listOf(SPACE_A, SPACE_B)
            gone = emptySet()
            api.spaces.refresh()
            api.inSpace(SPACE_A).send(HttpMethod.Get, "/api/items/i1")
            lost.clear()
            listed = listOf(SPACE_B)
            gone = setOf(SPACE_A)

            val asking = launch { api.spaces.refresh(unlisted = SPACE_A) }
            repeat(step) { yield() }
            asking.cancel()
            runCurrent()

            val names = SPACE_A in store.answers.answer(accountKey(SESSION), list)?.body.orEmpty()
            assertEquals(names, keptItem(api, SPACE_A) != null, "$step")
            assertEquals(if (names) emptyList() else listOf(SPACE_A), lost, "$step")
            !names
        }
        assertEquals(setOf(false, true), told.toSet())
    }

    @Test fun `an older list that arrives after the one that found the loss is neither fresh nor kept`() = runTest {
        val api = api(offline = true)
        val spaces = HttpSpacesRepository(api)
        val release = CompletableDeferred<Unit>()
        beforeList = { release.await() }
        val older = async { spaces.spaces() }
        runCurrent()
        beforeList = {}
        listed = listOf(SPACE_B)
        api.spaces.refresh(unlisted = SPACE_A)
        assertEquals(2, sent.size)

        release.complete(Unit)
        older.await()

        suspend fun listedNow() = assertIs<RepositoryResult.Content<List<Space>>>(spaces.spaces()).value.map { it.id }
        assertEquals(listOf(SPACE_B), listedNow())
        assertEquals(3, sent.size)
        withoutConnection(api)
        assertEquals(listOf(SPACE_B), listedNow())
    }

    /** The item and the space of each reminder the device plans. */
    private suspend fun planned(api: AuthenticatedApi): Set<Pair<String, String?>> {
        val load = LoadDeviceReminders(
            HttpCalendarRepository(api, CalendarChanges()),
            HttpSleepRepository(api),
            HttpAccountNotificationRepository(api),
            SpaceReminderCalendars {
                HttpSpacesRepository(api).spaces().map { spaces ->
                    spaces.map { space ->
                        val inSpace = HttpCalendarRepository(api.inSpace(space.id), CalendarChanges())
                        SpaceReminderCalendar(space, inSpace)
                    }
                }
            },
        )
        val plan = load(Instant.parse("2026-12-21T06:00:00Z"), CalendarDay(2026, 12, 21))
        return assertIs<RepositoryResult.Content<List<UpcomingReminder>>>(plan).value
            .map { it.itemId to it.spaceId }.toSet()
    }

    private suspend fun withoutConnection(api: AuthenticatedApi) {
        down = true
        checkNotNull(api.offline).observed(UNANSWERED)
    }

    private fun TestScope.lostSpaces(api: AuthenticatedApi): MutableList<String> {
        val lost = mutableListOf<String>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler), start = CoroutineStart.UNDISPATCHED) {
            api.lostSpaces.collect { lost += it }
        }
        return lost
    }

    private suspend fun keptItem(api: AuthenticatedApi, space: String?) =
        checkNotNull(api.offline).store.answers.answer(
            accountKey(SESSION),
            ApiRequest(HttpMethod.Get, "/api/items/i1", space = space).key(),
        )

    private companion object {
        val SCOPES_OF_API = listOf(null, SPACE_A, SPACE_B)
        val SPACES_FORM = Regex("^/api/spaces/([^/]+)/api/.*$")
        val JSON = headersOf(HttpHeaders.ContentType, "application/json")
    }
}
