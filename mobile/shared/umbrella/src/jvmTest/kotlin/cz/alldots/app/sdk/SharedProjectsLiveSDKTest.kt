package cz.alldots.app.sdk

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.CalendarAgendaAction
import cz.alldots.app.presentation.CalendarAgendaSearchPhase
import cz.alldots.app.presentation.CalendarListPhase
import cz.alldots.app.presentation.CollectionPhase
import cz.alldots.app.presentation.CollectionState
import cz.alldots.app.presentation.CollectionTarget
import cz.alldots.app.presentation.FieldContent
import cz.alldots.app.presentation.ItemAction
import cz.alldots.app.presentation.ItemPhase
import cz.alldots.app.presentation.OverviewPhase
import cz.alldots.app.presentation.OverviewState
import cz.alldots.app.presentation.ScreenViewModel
import cz.alldots.app.presentation.SearchAction
import cz.alldots.app.presentation.SearchPhase
import cz.alldots.app.presentation.SessionPhase
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.request.receiveText
import io.ktor.server.response.respond
import io.ktor.server.response.respondText
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.io.File
import java.net.ServerSocket
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val LIVE_WAIT_MILLIS = 20_000L
private const val RETRY_MILLIS = 200L
private const val GARDEN_SPACE = "cccccccc-3333-4333-8333-cccccccccccc"
private const val GARDEN_PREFIX = "/api/spaces/$GARDEN_SPACE"
private const val OWN_SPACE = "dddddddd-4444-4444-8444-dddddddddddd"
private const val OWN_PREFIX = "/api/spaces/$OWN_SPACE"
private const val ME_SESSION = """{"user":{"id":"me-1","email":"jana@example.com","locale":"en","role":"member"}}"""
private const val OVERVIEW = """{"inboxPending":0,"mailUnread":0,"problemCount":0,
    "habits":{"total":0,"scheduledToday":0,"doneToday":0},"collections":[]}"""

private fun databaseOf(tenant: String) = "$tenant-projects"

private fun schemaOf(tenant: String): String {
    val areas = if (tenant == "own") """{"key":"work","label":"Work"},{"key":"home","label":"Home"}""" else ""
    fun property(key: String, type: String, more: String = "") =
        """{"id":"$tenant-p-$key","type":"$type","filterable":true,"key":"$key","name":"$key","owner":"user",
            "locked":false,"config":{}$more}"""
    val parent = """{"id":"$tenant-p-parent","type":"relation","filterable":true,"key":"parent","name":"parent",
        "owner":"user","locked":false,
        "config":{"targetDatabaseId":"${databaseOf(tenant)}","cardinality":"many_to_one"}}"""
    val properties = listOf(
        property("name", "title"),
        property("tags", "multi_select", ""","options":[$areas]"""),
        property("pinned", "checkbox"),
        property("pinnedOrder", "number"),
        parent,
    ).joinToString(",")
    return """{"tenant":{"timezone":"UTC","today":"2026-12-25"},"databases":[{"databaseId":"${databaseOf(tenant)}",
        "key":"projects","name":"Projects","quickFilters":[],"properties":[$properties]}]}"""
}

private fun project(tenant: String, id: String, name: String, order: Int) =
    """{"id":"$id","databaseId":"${databaseOf(tenant)}","version":"1","createdAt":"2026-12-01T00:00:00Z",
        "properties":{"name":"$name","pinned":true,"pinnedOrder":$order},"relations":{"parent":[]}}"""

private const val FAMILY_SPACE = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa"
private const val FAMILY_PREFIX = "/api/spaces/$FAMILY_SPACE"
private const val FAMILY_LIST =
    """{"spaces":[{"id":"$FAMILY_SPACE","role":"editor","timezone":"UTC","locale":"en",
    "project":{"id":"family-root","name":"Family"}}]}"""
private const val DATABASES = """{"tenant":{"timezone":"UTC","today":"2026-12-10"},"databases":[
    {"databaseId":"calendars-db","key":"calendars"},{"databaseId":"settings-db","key":"sleepSettings"},
    {"databaseId":"plans-db","key":"sleepPlans"}]}"""
private const val SLEEP_OFF = """{"items":[{"id":"sleep","version":"1","properties":{"enabled":false,
    "showInCalendar":false,"muteSemp":false,"alarmSound":"piano","alarmSnooze":false,"goalMinutes":480,
    "prepReminder":false,"prepReminderMinutes":30}}],"nextCursor":null}"""

private const val NOTHING_STORED = """{"items":[],"nextCursor":null}"""

private fun searchOf(owner: String) = """{"groups":[{"type":"task","total":1,
    "items":[{"itemId":"$owner-task","databaseKey":"tasks","title":"Roof",
    "subtitleParts":[{"kind":"date","value":"2026-12-12"}]}]}]}"""

private fun timelineOf(owner: String) = """{"timezone":"UTC","today":"2026-12-10",
    "now":{"date":"2026-12-10","time":"08:00"},"from":"2026-12-01","to":"2026-12-31","items":[{"kind":"task",
    "id":"$owner-task","title":"Roof","date":"2026-12-12","timeFrom":"10:00","allDay":false,
    "calendarId":"$owner-calendar","status":"notDone","notifications":true,"readOnly":false,"version":"1"}]}"""

private fun calendarsOf(owner: String) = """{"items":[{"id":"$owner-calendar","version":"1","properties":{
    "name":"$owner","color":"#007AFF","notify":true,"hidden":false,"isDefault":false,"kind":"own"}}],
    "nextCursor":null}"""

private const val PROJECT_DATABASE = """{"databases":[{"id":"projects-db","key":"projects"}]}"""

private fun projectsOf(owner: String) = """{"items":[{"id":"$owner-project","databaseId":"projects-db",
    "properties":{"name":"$owner"},"relations":{"parent":[]}}],"nextCursor":null}"""

private const val NOTHING_FOUND = """{"groups":[]}"""

/** One tenant's answers, whose task and calendar are named after [owner]. */
private fun tenantAnswer(path: String, owner: String): String? = when (path) {
    "/api/schema" -> DATABASES
    "/api/databases" -> PROJECT_DATABASE
    "/api/databases/projects-db/query" -> projectsOf(owner)
    "/api/notification-preferences", "/api/badge-counts" -> "{}"
    "/api/search" -> searchOf(owner)
    "/api/calendar/timeline" -> timelineOf(owner)
    "/api/databases/calendars-db/query" -> calendarsOf(owner)
    "/api/databases/settings-db/query" -> SLEEP_OFF
    "/api/databases/plans-db/query" -> NOTHING_STORED
    "/api/shared-projects/places" -> """{"places":[]}"""
    else -> null
}

/** The personal tenant and the tenant of one shared project on the loopback interface. */
private class TwoTenantServer {
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing {
            route("{path...}") {
                handle {
                    val path = call.request.path()
                    val answer = when {
                        path.endsWith("/api/search") && call.request.queryParameters["scope"] == "event" ->
                            NOTHING_FOUND
                        path == "/api/spaces" -> FAMILY_LIST
                        path.startsWith(FAMILY_PREFIX) -> tenantAnswer(path.removePrefix(FAMILY_PREFIX), "family")
                        else -> tenantAnswer(path, "own")
                    }
                    if (answer == null) {
                        call.respond(HttpStatusCode.InternalServerError)
                    } else {
                        call.respondText(answer, ContentType.Application.Json)
                    }
                }
            }
        }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
}

/**
 * The person with one project of their own, "Own", and one shared with them, "Garden". [stop] takes the server off the
 * network and [start] brings it back on the same address; every request is recorded in [asked].
 */
private class GardenServer {
    @Volatile var shared = true

    /** Whether another device shared "Own", which moves it to a space of its own. */
    @Volatile var ownIsShared = false
    @Volatile var areas: String = "null"
    @Volatile var parent: String = "null"
    val asked = CopyOnWriteArrayList<String>()
    val writes = CopyOnWriteArrayList<Pair<String, String>>()
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private var server: EmbeddedServer<*, *>? = null

    fun start() {
        server = embeddedServer(CIO, port = port, host = "127.0.0.1") {
            routing {
                route("{path...}") {
                    handle {
                        val path = call.request.path()
                        val method = call.request.httpMethod.value
                        val (status, body) = serve(method, path, call.receiveText())
                        call.respondText(body, ContentType.Application.Json, status)
                    }
                }
            }
        }.start(wait = false)
    }

    fun stop() {
        server?.stop(gracePeriodMillis = 0, timeoutMillis = 500)
        server = null
    }

    @Suppress("CyclomaticComplexMethod", "ReturnCount") // One branch per case.
    private fun serve(method: String, full: String, body: String): Pair<HttpStatusCode, String> {
        // A server without the batched read: the client asks for each read on its own.
        if (full == "/api/batch-read") return HttpStatusCode.NotFound to "{}"
        asked += "$method $full"
        val inSpace = full.startsWith(GARDEN_PREFIX)
        if (inSpace && !shared) return HttpStatusCode.NotFound to "{}"
        val tenant = when {
            inSpace -> "garden"
            full.startsWith(OWN_PREFIX) -> "moved"
            else -> "own"
        }
        val path = full.removePrefix(GARDEN_PREFIX).removePrefix(OWN_PREFIX)
        if (method == "PUT" && path == "/api/shared-projects/g1/place") {
            writes += path to body
            Regex(""""areas":(\[[^]]*]|null)""").find(body)?.let { areas = it.groupValues[1] }
            Regex(""""parentProjectId":("[^"]*"|null)""").find(body)?.let { parent = it.groupValues[1] }
            return HttpStatusCode.OK to """{"place":${place()}}"""
        }
        val answered = when {
            path == "/api/auth/session" -> ME_SESSION
            path == "/api/spaces" -> spaces()
            path == "/api/shared-projects/places" -> """{"places":[${if (shared) place() else ""}]}"""
            path == "/api/shared-projects/copies" -> """{"copies":[]}"""
            path == "/api/schema" -> schemaOf(tenant)
            path == "/api/databases" ->
                """{"databases":[{"id":"${databaseOf(tenant)}","key":"projects","name":"Projects"}]}"""
            path == "/api/databases/${databaseOf(tenant)}/query" ->
                """{"items":[${projectsOf(tenant).joinToString(",")}],"nextCursor":null}"""
            inSpace && path == "/api/items/g1" -> project("garden", "g1", "Garden", 1)
            path == "/api/items/p1" && !ownIsShared -> project("own", "p1", "Own", 2)
            path == "/api/search" -> searchOf(tenant)
            path == "/api/overview" -> OVERVIEW
            path == "/api/habits" -> """{"today":"2026-12-25","habits":[]}"""
            path.endsWith("/related") -> "[]"
            path == "/api/badge-counts" || path == "/api/notification-preferences" -> "{}"
            else -> return HttpStatusCode.NotFound to "{}"
        }
        return HttpStatusCode.OK to answered
    }

    private fun space(id: String, projectId: String, name: String) =
        """{"id":"$id","role":"editor","timezone":"UTC","name":"$name space","locale":"en",
            "project":{"id":"$projectId","name":"$name"}}"""

    private fun spaces(): String {
        val spaces = listOfNotNull(
            space(GARDEN_SPACE, "g1", "Garden").takeIf { shared },
            space(OWN_SPACE, "p1", "Own").takeIf { ownIsShared },
        )
        return """{"spaces":[${spaces.joinToString(",")}]}"""
    }

    private fun place() =
        """{"projectId":"g1","spaceId":"$GARDEN_SPACE","areas":$areas,"parentProjectId":$parent}"""

    private fun projectsOf(tenant: String): List<String> {
        val own = project(tenant, "p1", "Own", 2)
        return when (tenant) {
            "garden" -> listOf(project(tenant, "g1", "Garden", 1))
            "moved" -> listOf(own)
            else -> listOfNotNull(own.takeIf { !ownIsShared })
        }
    }

    private fun searchOf(tenant: String): String {
        val (id, title) = if (tenant == "garden") "g1" to "Garden" else "p1" to "Own"
        return """{"groups":[{"type":"project","total":1,"items":[{"itemId":"$id","databaseKey":"projects",
            "title":"$title","subtitleParts":[]}]}]}"""
    }
}

/** The list of projects, the pins and a shared project's page of a real [HomeSDK] that keeps what it reads. */
@OptIn(ExperimentalCoroutinesApi::class)
class SharedProjectsLiveSDKTest {
    private val server = GardenServer().apply { start() }
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }
    private val dataDirectory = Files.createTempDirectory("alldots-shared-projects-live").toFile()
    private val relaunched = File("${dataDirectory.path}-relaunched")
    private val screens = mutableListOf<ScreenViewModel<*, *, *>>()

    private var twoTenants: TwoTenantServer? = null
    private val tenants by lazy {
        InMemorySessionStorage().apply { save(StoredSession(checkNotNull(twoTenants).url, "tok")) }
    }

    // One thread, with the real clock: reads sent in one batch are collected for a real moment.
    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        screens.forEach { it.close() }
        server.stop()
        twoTenants?.stop()
        // What a screen started resumes on the main dispatcher, so it ends before that is taken away.
        runBlocking { screens.forEach { it.viewModelScope.coroutineContext.job.join() } }
        Dispatchers.resetMain()
        dataDirectory.deleteRecursively()
        relaunched.deleteRecursively()
    }

    private suspend fun signedIn(directory: File = dataDirectory): HomeSDK {
        val sdk = HomeSDK(sessionStorage = storage, dataDirectory = directory.path)
        val session = sdk.sessionViewModel()
        screens += session
        withTimeout(LIVE_WAIT_MILLIS) { session.state.first { it.phase == SessionPhase.SIGNED_IN } }
        return sdk
    }

    /** The app started again over what it kept: nothing of it is fresh, so it is read again from the server. */
    private suspend fun relaunch(): HomeSDK {
        // An answer being kept is a temporary file that is renamed, so one may vanish while the copy is made.
        dataDirectory.copyRecursively(relaunched) { _, error ->
            if (error is NoSuchFileException) OnErrorAction.SKIP else throw error
        }
        // The layer is one per directory and process, so a relaunch is another one over a copy of what is kept.
        return signedIn(relaunched)
    }

    private suspend fun HomeSDK.projectList(holds: (CollectionState) -> Boolean = { true }): CollectionState {
        val list = collections.collectionViewModel(CollectionTarget.Whole("projects", null))
        screens += list
        return withTimeout(LIVE_WAIT_MILLIS) {
            list.state.first { it.phase == CollectionPhase.CONTENT && holds(it) }
        }
    }

    private fun CollectionState.titles(): List<Pair<String, Boolean>> =
        sections.flatMap { section -> section.rows.map { it.title to it.isShared } }.distinct().sortedBy { it.first }

    private suspend fun HomeSDK.pins(holds: (OverviewState) -> Boolean = { true }): List<String> {
        val overview = overviewViewModel()
        screens += overview
        return withTimeout(LIVE_WAIT_MILLIS) {
            overview.state.first { it.phase == OverviewPhase.CONTENT && !it.refreshing && holds(it) }
        }.projects.map { it.name }
    }

    private suspend fun HomeSDK.found(): List<String> {
        val search = searchViewModel()
        screens += search
        search.onAction(SearchAction.QueryChanged("a"))
        search.onAction(SearchAction.Retry)
        return withTimeout(LIVE_WAIT_MILLIS) { search.state.first { it.phase == SearchPhase.RESULTS } }
            .groups.flatMap { it.results }.map { it.title }.sorted()
    }

    /** The page of the shared project, opened in its tenant. */
    private suspend fun HomeSDK.sharedPage(): String? {
        val page = space(GARDEN_SPACE).collections.itemViewModel("g1", "projects")
        screens += page
        return withTimeout(LIVE_WAIT_MILLIS) { page.state.first { it.phase == ItemPhase.CONTENT } }.header?.title
    }

    /** The area of the shared project and whether it has a parent, as its page shows them to the person. */
    private suspend fun HomeSDK.placeShown(): Pair<List<String>, Boolean> {
        val page = space(GARDEN_SPACE).collections.itemViewModel("g1", "projects")
        screens += page
        val shown = withTimeout(LIVE_WAIT_MILLIS) { page.state.first { it.phase == ItemPhase.CONTENT } }
        fun content(key: String) = shown.fields.firstOrNull { it.propertyKey == key }?.content
        val areas = (content("tags") as? FieldContent.Choices)?.options?.map { it.key }.orEmpty()
        return areas to (shown.project?.parent != null)
    }

    /** Opens the screen again until [read] is [expected]: a kept answer is shown while it is read again. */
    private suspend fun <T> eventually(expected: T, read: suspend () -> T) {
        var found = read()
        val start = System.currentTimeMillis()
        while (found != expected && System.currentTimeMillis() - start < LIVE_WAIT_MILLIS) {
            delay(RETRY_MILLIS)
            found = read()
        }
        assertEquals(expected, found)
    }

    @Test fun `offline the list of projects, the pins and the page of a shared project open`() = runBlocking<Unit> {
        val sdk = signedIn()
        val listed = sdk.projectList().titles()
        val pinned = sdk.pins()
        val page = sdk.sharedPage()
        assertEquals(listOf("Garden" to true, "Own" to false), listed)
        assertEquals(listOf("Garden", "Own"), pinned)
        assertEquals("Garden", page)

        server.stop()

        assertEquals(listed, sdk.projectList().titles())
        assertEquals(pinned, sdk.pins())
        assertEquals(page, sdk.sharedPage())
    }

    @Test fun `an area and a parent changed offline are shown at once, after a restart, and reach the server`() =
        runBlocking<Unit> {
            val sdk = signedIn()
            sdk.projectList()
            assertEquals(emptyList<String>() to false, sdk.placeShown())
            server.stop()

            val page = sdk.space(GARDEN_SPACE).collections.itemViewModel("g1", "projects")
            screens += page
            withTimeout(LIVE_WAIT_MILLIS) { page.state.first { it.phase == ItemPhase.CONTENT } }
            page.onAction(ItemAction.Edit.SetChoices("tags", listOf("home")))
            page.onAction(ItemAction.Edit.AddTarget("parent", "p1"))
            withTimeout(LIVE_WAIT_MILLIS) { page.state.first { !it.saving } }

            assertEquals(listOf("home") to true, sdk.placeShown())
            assertEquals(listOf("home") to true, relaunch().placeShown())
            assertTrue(server.writes.isEmpty())

            server.start()
            // The relaunched app holds a copy of the queue, so each write may arrive from both.
            eventually(2) { sdk.projectList().let { server.writes.distinct().size } }
            assertEquals("""["home"]""", server.areas)
            assertEquals("\"p1\"", server.parent)
        }

    @Test fun `a project that was lost is gone from the list, the pins and the search`() = runBlocking<Unit> {
        val sdk = signedIn()
        assertEquals(listOf("Garden" to true, "Own" to false), sdk.projectList().titles())
        assertEquals(listOf("Garden", "Own"), sdk.pins())
        assertEquals(listOf("Garden", "Own"), sdk.found())

        server.shared = false
        val next = relaunch()

        eventually(listOf("Own" to false)) { next.projectList().titles() }
        eventually(listOf("Own")) { next.pins() }
        eventually(listOf("Own")) { next.found() }
    }

    @Test fun `a project another device shared changes only its mark`() = runBlocking<Unit> {
        val sdk = signedIn()
        val before = sdk.projectList().titles()

        assertEquals(listOf("Garden" to true, "Own" to false), before)
        server.ownIsShared = true
        val next = relaunch()

        // The same rows, "Own" marked now.
        eventually(listOf("Garden" to true, "Own" to true)) { next.projectList().titles() }
    }

    private suspend fun foundTasks(): List<Pair<String?, String?>> {
        val search = HomeSDK(sessionStorage = tenants).searchViewModel()
        search.onAction(SearchAction.QueryChanged("roof"))
        // A retry searches at once, without waiting for more typing.
        search.onAction(SearchAction.Retry)
        val found = withTimeout(LIVE_WAIT_MILLIS) { search.state.first { it.phase == SearchPhase.RESULTS } }
        search.close()
        return found.groups.flatMap { it.results }.map { it.itemId to it.spaceId }
    }

    private suspend fun foundInCalendar(): List<Pair<String, String?>> {
        val agenda = HomeSDK(sessionStorage = tenants)
            .calendar.calendarAgendaViewModel("2026-12-10")
        agenda.onAction(CalendarAgendaAction.Search("roof"))
        val found = withTimeout(LIVE_WAIT_MILLIS) {
            agenda.state.first { it.searchPhase == CalendarAgendaSearchPhase.RESULTS }
        }
        agenda.close()
        return found.matches.single { it.day == "2026-12-12" }.entries.map { it.id to it.spaceId }
    }

    private suspend fun calendars(): List<Pair<String, String?>> {
        val list = HomeSDK(sessionStorage = tenants).calendar.calendarListViewModel()
        val shown = withTimeout(LIVE_WAIT_MILLIS) { list.state.first { it.phase == CalendarListPhase.CONTENT } }
        list.close()
        return shown.calendars.map { it.id to it.spaceId }
    }

    private suspend fun reminders(): List<Pair<String, String?>>? =
        DevicePushSDK(sessionStorage = tenants)
            .notifications.reminders("2026-12-10T08:00:00Z")?.map { it.itemId to it.spaceId }

    @Test fun `search, the calendar, its lists and reminders hold the items of a shared project`() =
        runBlocking<Unit> {
            twoTenants = TwoTenantServer()

            assertEquals(listOf("own-task" to null, "family-task" to FAMILY_SPACE), foundTasks())
            assertEquals(listOf("own-task" to null, "family-task" to FAMILY_SPACE), foundInCalendar())
            assertEquals(listOf("own-calendar" to null, "family-calendar" to FAMILY_SPACE), calendars())
            assertEquals(setOf("own-task" to null, "family-task" to FAMILY_SPACE), reminders()?.toSet())
        }
}
