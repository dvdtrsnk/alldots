package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.core.TasksTab
import cz.alldots.app.data.OfflineLayer
import cz.alldots.app.presentation.HabitsPhase
import cz.alldots.app.presentation.ItemDetailsPhase
import cz.alldots.app.presentation.ItemPhase
import cz.alldots.app.presentation.SessionPhase
import cz.alldots.app.presentation.TasksAction
import cz.alldots.app.presentation.TasksPhase
import cz.alldots.app.presentation.TasksStart
import cz.alldots.app.presentation.TasksState
import cz.alldots.app.presentation.TasksViewModel
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.request.receiveText
import io.ktor.server.response.respondText
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.net.ServerSocket
import java.nio.file.Files
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val SHARED_SPACE = "cccccccc-3333-4333-8333-cccccccccccc"
private const val SHARED_PROJECT = "20000000-0000-4000-8000-000000000001"
private const val OWN_PROJECT = "20000000-0000-4000-8000-000000000002"
private const val OWN_TASK = "20000000-0000-4000-8000-000000000003"
private const val SHARED_TASK = "20000000-0000-4000-8000-000000000004"
private const val DAY = "2026-12-10"
private const val SHARED_WAIT_MILLIS = 12_000L
private val SPACE_ROUTE = Regex("^/api/spaces/$SHARED_SPACE(/api/.*)$")

private class TaskRecord(val space: Boolean, var name: String, var status: String = "notDone")

/** The personal tenant and one shared project, with what a list, a tick and a new task ask of them. */
@Suppress("CyclomaticComplexMethod") // A fake server: one branch per route.
private class SharedTasksServer(private val port: Int = ServerSocket(0).use { it.localPort }) {
    val rows = ConcurrentHashMap<String, TaskRecord>()

    /** Every request as `METHOD path`, a space route with its space in the path. */
    val requests = CopyOnWriteArrayList<String>()
    val url = "http://127.0.0.1:$port"
    private var server: EmbeddedServer<*, *>? = null

    fun start() {
        server = embeddedServer(CIO, port = port, host = "127.0.0.1") {
            routing { route("{...}") { handle { call.answer() } } }
        }.start(wait = false)
    }

    fun stop() {
        server?.stop(gracePeriodMillis = 0, timeoutMillis = 500)
        server = null
    }

    fun toSpaces(): List<String> = requests.filter { "/api/spaces/" in it }

    private fun suffix(space: Boolean) = if (space) "shared" else "own"

    private fun item(id: String): String {
        val row = rows.getValue(id)
        val project = if (row.space) SHARED_PROJECT else OWN_PROJECT
        return """{"id":"$id","databaseId":"db-tasks-${suffix(row.space)}","version":"1",""" +
            """"properties":{"name":"${row.name}","status":"${row.status}","date":"$DAY"},""" +
            """"relations":{"project":[{"id":"$project","name":"P"}]},"links":{}}"""
    }

    private fun databases(space: Boolean) = listOf("tasks", "projects").joinToString(",") { key ->
        """{"databaseId":"db-$key-${suffix(space)}","id":"db-$key-${suffix(space)}","key":"$key","name":"$key",""" +
            """"properties":[{"id":"p-$key","key":"name","type":"text","name":"Name"}]}"""
    }

    private fun project(space: Boolean): String {
        val id = if (space) SHARED_PROJECT else OWN_PROJECT
        return """{"id":"$id","databaseId":"db-projects-${suffix(space)}","properties":{"name":"$id"}}"""
    }

    private suspend fun ApplicationCall.answer() {
        val method = request.httpMethod
        val body = if (method == HttpMethod.Get) "" else receiveText()
        val match = SPACE_ROUTE.matchEntire(request.path())
        val space = match != null
        val path = match?.groupValues?.get(1) ?: request.path()
        requests += "${method.value} ${request.path()}"
        when {
            path == "/api/auth/session" ->
                json("""{"user":{"id":"me","email":"me@example.com","locale":"en","role":"member"}}""")
            path == "/api/spaces" -> json(
                """{"spaces":[{"id":"$SHARED_SPACE","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
                    """"project":{"id":"$SHARED_PROJECT","name":"Cottage"}}]}""",
            )
            path == "/api/shared-projects/places" -> json("""{"places":[]}""")
            path == "/api/databases" -> json("""{"databases":[${databases(space)}]}""")
            path == "/api/schema" ->
                json("""{"tenant":{"timezone":"UTC","today":"$DAY"},"databases":[${databases(space)}]}""")
            path == "/api/habits" -> json("""{"today":"$DAY","habits":[]}""")
            path == "/api/databases/db-projects-${suffix(space)}/query" ->
                json("""{"items":[${project(space)}],"nextCursor":null}""")
            path == "/api/databases/db-tasks-${suffix(space)}/query" -> {
                val listed = rows.filterValues { it.space == space }.keys.sorted().joinToString(",", transform = ::item)
                json("""{"items":[$listed],"nextCursor":null}""")
            }
            path == "/api/databases/db-tasks-${suffix(space)}/items" -> {
                val name = Regex(""""name":"([^"]*)"""").find(body)?.groupValues?.get(1).orEmpty()
                val id = Regex(""""id":"([0-9a-f-]{36})"""").find(body)?.groupValues?.get(1) ?: "made-$name"
                rows[id] = TaskRecord(space, name)
                json(item(id), HttpStatusCode.Created)
            }
            path.startsWith("/api/items/") -> item(method, space, path.removePrefix("/api/items/"), body)
            else -> missing()
        }
    }

    private suspend fun ApplicationCall.item(method: HttpMethod, space: Boolean, rest: String, body: String) {
        val id = rest.substringBefore('/')
        val row = rows[id]?.takeIf { it.space == space }
        when {
            row == null || rest != id -> missing()
            method == HttpMethod.Get -> json(item(id))
            method == HttpMethod.Patch -> {
                Regex(""""status":"([^"]*)"""").find(body)?.let { row.status = it.groupValues[1] }
                json(item(id))
            }
            else -> missing()
        }
    }

    private suspend fun ApplicationCall.missing() =
        json("""{"error":{"code":"not_found","message":"No"}}""", HttpStatusCode.NotFound)

    private suspend fun ApplicationCall.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respondText(body, ContentType.Application.Json, status)
}

/** The one list of tasks over the personal tenant and a shared project, with kept data, over a real server. */
@OptIn(ExperimentalCoroutinesApi::class)
class SharedTasksLiveSDKTest {
    private val server = SharedTasksServer().apply {
        rows[OWN_TASK] = TaskRecord(space = false, "Own")
        rows[SHARED_TASK] = TaskRecord(space = true, "Shared")
        start()
    }
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }
    private val directory = Files.createTempDirectory("shared-tasks-live").toFile()
    private val copies = mutableListOf<File>()
    private val closers = mutableListOf<() -> Unit>()
    private val sdks = mutableListOf<HomeSDK>()
    private val activeDirectories = mutableSetOf<File>()

    // One thread, with the real clock: reads sent in one batch are collected for a real moment.
    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        shutDown()
        Dispatchers.resetMain()
        server.stop()
        directory.deleteRecursively()
        copies.forEach { it.deleteRecursively() }
    }

    private fun shutDown() {
        runBlocking { sdks.forEach { it.sync.stopAndJoin() } }
        closers.forEach { it() }
        runBlocking { activeDirectories.forEach { OfflineLayer.shared(it.path).closeForTesting() } }
        sdks.clear()
        closers.clear()
        activeDirectories.clear()
    }

    private fun sdk(data: File, offersSpaces: Boolean = true) =
        HomeSDK(sessionStorage = storage, dataDirectory = data.path, offersSpaces = offersSpaces)
            .also {
                sdks += it
                activeDirectories += data
            }

    /** The layer is one per directory and process, so a relaunch is another process over a copy of what is kept. */
    private fun relaunched(from: File): File = File("${directory.path}-${copies.size}").also {
        from.copyRecursively(it)
        copies += it
    }

    /** Restores the session, as a launch of the app does. */
    private suspend fun HomeSDK.resumed(): HomeSDK {
        val session = sessionViewModel().also { screen -> closers += { screen.closeAndJoin() } }
        withTimeout(SHARED_WAIT_MILLIS) { session.state.first { it.phase == SessionPhase.SIGNED_IN } }
        return this
    }

    /** Signs the SDK in and reads the schema of the space, which in the app the sync socket does. */
    private suspend fun HomeSDK.signedIn(): HomeSDK {
        resumed()
        val item = space(SHARED_SPACE).collections.itemViewModel(SHARED_TASK, "tasks")
            .also { screen -> closers += { screen.closeAndJoin() } }
        withTimeout(SHARED_WAIT_MILLIS) { item.state.first { it.phase == ItemPhase.CONTENT } }
        assertTrue("GET /api/spaces/$SHARED_SPACE/api/schema" in server.requests)
        return this
    }

    private fun HomeSDK.list(): TasksViewModel =
        tasksViewModel({ DAY }, TasksStart()).also { screen -> closers += { screen.closeAndJoin() } }

    private suspend fun TasksViewModel.shown(condition: (TasksState) -> Boolean): TasksState =
        withTimeout(SHARED_WAIT_MILLIS) { state.first { it.phase == TasksPhase.CONTENT && condition(it) } }

    private fun TasksState.rows() = groups.flatMap { it.rows }

    private fun TasksState.titles() = rows().map { it.title }.toSet()

    private suspend fun until(what: () -> String, condition: () -> Boolean) {
        val met = withTimeoutOrNull(SHARED_WAIT_MILLIS) { while (!condition()) delay(10) }
        check(met != null) { "never: ${what()} ${server.requests}" }
    }

    @Test fun `offline the list shows the shared project and what is done there reaches its space`() =
        runBlocking<Unit> {
            val online = sdk(directory).signedIn().list()
            online.shown { it.titles() == setOf("Own", "Shared") && it.projectOptions.size == 2 }
            // The list of every task is read once too, so that it can be shown offline.
            online.onAction(TasksAction.SelectTab(TasksTab.ALL))
            online.shown { it.tab == TasksTab.ALL && !it.switching }
            online.onAction(TasksAction.SelectTab(TasksTab.TODAY))
            online.shown { it.tab == TasksTab.TODAY && !it.switching }
            server.stop()

            online.onAction(TasksAction.ToggleDone(SHARED_TASK))
            online.shown { state -> state.rows().single { it.id == SHARED_TASK }.done }
            online.onAction(TasksAction.Add("Offline", "", DAY, null, SHARED_PROJECT, false, false))
            online.shown { "Offline" in it.titles() }
            online.onAction(
                TasksAction.Add("Theirs", "", DAY, null, SHARED_PROJECT, false, false, assignees = listOf("u2")),
            )
            online.onAction(TasksAction.MoveToProject(SHARED_TASK, OWN_PROJECT))
            online.shown { it.move.failure != null || it.move.refusal != null }

            shutDown()
            val restarted = relaunched(directory)
            // Whose day a task is in is told by the person's id, which the kept session holds.
            val list = sdk(restarted).resumed().list()
            val offline = list.shown { it.me != null && it.titles() == setOf("Own", "Shared", "Offline") }
            assertTrue(offline.rows().single { it.id == SHARED_TASK }.done)
            assertEquals(SHARED_SPACE, offline.rows().single { it.title == "Offline" }.spaceId)
            // The task given to somebody else is queued with that person: it is in the list of all, not in Today.
            list.onAction(TasksAction.SelectTab(TasksTab.ALL))
            list.shown { "Theirs" in it.titles() }

            server.start()
            server.requests.clear()
            shutDown()
            val back = sdk(relaunched(restarted))
            back.list()
            until({ "the queue replayed" }) {
                server.rows.getValue(SHARED_TASK).status != "notDone" &&
                    server.rows.values.any { it.space && it.name == "Offline" }
            }
            assertTrue(server.requests.none { "move-to-project" in it })
        }

    @Test fun `without spaces the list, the sheet and the habits ask no space`() = runBlocking<Unit> {
        val sdk = sdk(directory, offersSpaces = false)
        sdk.list().shown { it.titles() == setOf("Own") }
        val sheet = sdk.itemDetailsViewModel(ItemKind.TASK, OWN_TASK)
            .also { screen -> closers += { screen.closeAndJoin() } }
        withTimeout(SHARED_WAIT_MILLIS) { sheet.state.first { it.phase == ItemDetailsPhase.CONTENT } }
        val habits = sdk.habits.habitsViewModel().also { screen -> closers += { screen.closeAndJoin() } }
        withTimeout(SHARED_WAIT_MILLIS) { habits.state.first { it.phase == HabitsPhase.CONTENT } }

        assertEquals(emptyList(), server.toSpaces())
        assertTrue(server.requests.none { it == "GET /api/spaces" })
    }
}
