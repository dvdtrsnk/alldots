package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.data.OfflineLayer
import cz.alldots.app.presentation.CollectionAction
import cz.alldots.app.presentation.CollectionEffect
import cz.alldots.app.presentation.CollectionPhase
import cz.alldots.app.presentation.CollectionTarget
import cz.alldots.app.presentation.CollectionViewModel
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
import java.net.ServerSocket
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private const val SPACE = "cccccccc-3333-4333-8333-cccccccccccc"
private const val SHARED = "20000000-0000-4000-8000-000000000001"
private const val OWN = "20000000-0000-4000-8000-000000000002"
private const val SUB = "20000000-0000-4000-8000-000000000003"
private const val ITEM = "20000000-0000-4000-8000-000000000009"
private const val SHARED_FILE = "20000000-0000-4000-8000-000000000010"
private const val DAY = "2026-12-10"
private const val WAIT_MILLIS = 12_000L
private val SPACE_ROUTE = Regex("^/api/spaces/$SPACE(/api/.*)$")

/** A database the fake has: its key (none for one a person made), its relation to Projects and its file property. */
private class Db(val name: String, val key: String?, val relation: String, val upload: Boolean = false)

private val DATABASES = listOf(
    Db("tasks", "tasks", "project"),
    Db("projects", "projects", "parent"),
    Db("events", "events", "project"),
    Db("files", "files", "projects", upload = true),
    Db("people", "people", "projects"),
    Db("companies", "companies", "projects"),
    Db("healthRecords", "healthRecords", "projects"),
    Db("transcripts", "transcripts", "project"),
    Db("recipes", null, "linked"),
)

/** A creation or an upload as the server got it. */
private class Made(val path: String, val body: String, val attachTo: String?, val relation: String?)

/** A personal tenant and one shared project with a subproject, whose databases all reach Projects. */
@Suppress("CyclomaticComplexMethod") // A fake server: one branch per route.
private class NewThingsServer(private val port: Int = ServerSocket(0).use { it.localPort }) {
    val requests = CopyOnWriteArrayList<String>()
    val made = CopyOnWriteArrayList<Made>()

    /** The creations of this server: the id it gave each, by the database. */
    val projects = ConcurrentHashMap<String, Pair<Boolean, String>>()
    val tasks = ConcurrentHashMap<String, Triple<Boolean, String, String>>()

    /** What a creation of a project answers with, the server's own. */
    var nextProject = UUID.randomUUID().toString()

    /** The project the shared one is placed under for this person, with [SHARED_FILE] in it. */
    @Volatile var placedUnder: String? = null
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

    private fun suffix(space: Boolean) = if (space) "shared" else "own"

    fun databaseId(name: String, space: Boolean) = "db-$name-${suffix(space)}"

    private fun schemaOf(space: Boolean) = DATABASES.joinToString(",") { db ->
        val id = databaseId(db.name, space)
        val key = db.key?.let { """"key":"$it",""" }.orEmpty()
        val file = if (db.upload) """,{"id":"f-${db.name}","key":"file","type":"file","name":"File"}""" else ""
        """{"databaseId":"$id","id":"$id",$key"name":"${db.name}","properties":[""" +
            """{"id":"n-${db.name}","key":"name","type":"title","name":"Name"},""" +
            """{"id":"r-${db.name}","key":"${db.relation}","type":"relation","name":"Project",""" +
            """"config":{"targetDatabaseId":"${databaseId("projects", space)}"}}$file]}"""
    }

    private fun project(id: String, name: String, space: Boolean, parent: String?) =
        """{"id":"$id","databaseId":"${databaseId("projects", space)}","properties":{"name":"$name"},""" +
            """"relations":{${parent?.let { """"parent":[{"id":"$it","name":"P"}]""" }.orEmpty()}}}"""

    private fun projectsOf(space: Boolean): List<String> {
        val kept = if (space) {
            listOf(project(SHARED, "Cottage", true, null), project(SUB, "Shed", true, SHARED))
        } else {
            listOf(project(OWN, "Own", false, null))
        }
        return kept + projects.filterValues { it.first == space }
            .map { (id, value) -> project(id, value.second, space, SHARED.takeIf { space }) }
    }

    private fun task(id: String): String {
        val (space, name, project) = tasks.getValue(id)
        return """{"id":"$id","databaseId":"${databaseId("tasks", space)}","version":"1",""" +
            """"properties":{"name":"$name","status":"notDone","date":"$DAY"},""" +
            """"relations":{"project":[{"id":"$project","name":"Garden"}]},"links":{}}"""
    }

    private fun items(entries: List<String>) = """{"items":[${entries.joinToString(",")}],"nextCursor":null}"""

    private fun field(body: String, name: String) = Regex(""""$name":"([^"]*)"""").find(body)?.groupValues?.get(1)

    @Suppress("LongMethod") // One branch per route.
    private suspend fun ApplicationCall.answer() {
        val method = request.httpMethod
        val body = if (method == HttpMethod.Get) "" else receiveText()
        val match = SPACE_ROUTE.matchEntire(request.path())
        val space = match != null
        val path = match?.groupValues?.get(1) ?: request.path()
        requests += "${method.value} ${request.path()} $body"
        val database = DATABASES.firstOrNull { path.startsWith("/api/databases/${databaseId(it.name, space)}/") }
        when {
            path == "/api/auth/session" ->
                json("""{"user":{"id":"me","email":"me@example.com","locale":"en","role":"member"}}""")
            path == "/api/spaces" -> json(
                """{"spaces":[{"id":"$SPACE","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
                    """"project":{"id":"$SHARED","name":"Cottage"}}]}""",
            )
            path == "/api/shared-projects/places" -> json(
                placedUnder?.let {
                    """{"places":[{"projectId":"$SHARED","spaceId":"$SPACE","areas":null,"parentProjectId":"$it"}]}"""
                } ?: """{"places":[]}""",
            )
            path == "/api/databases" -> json("""{"databases":[${schemaOf(space)}]}""")
            path == "/api/schema" ->
                json("""{"tenant":{"timezone":"UTC","today":"$DAY"},"databases":[${schemaOf(space)}]}""")
            path == "/api/habits" -> json("""{"today":"$DAY","habits":[]}""")
            path.endsWith("/related") -> {
                val files = databaseId("files", true)
                val below = """{"databaseKey":"files","databaseId":"$files","count":1}"""
                json(if (space) "[$below]" else "[]")
            }
            path == "/api/items/$nextProject" && !space -> json(project(nextProject, "Garden", false, null))
            path == "/api/files" -> {
                val attach = request.headers["X-Attach-To-Item"]
                made += Made(request.path(), "", attach, request.headers["X-Attach-Relation"])
                json("""{"id":"$ITEM","databaseId":"${databaseId("files", space)}"}""", HttpStatusCode.Created)
            }
            path.endsWith("/copies") && path.startsWith("/api/shared-projects/") ->
                json("""{"preview":{"hasNotes":false,"companies":0,"files":0}}""")
            database?.name == "files" && path.endsWith("/query") && space && placedUnder != null -> json(
                items(
                    listOf(
                        """{"id":"$SHARED_FILE","databaseId":"${databaseId("files", true)}",""" +
                            """"properties":{"name":"Plan"},"relations":{}}""",
                    ),
                ),
            )
            database != null && path.endsWith("/query") -> when (database.name) {
                "projects" -> json(items(projectsOf(space)))
                "tasks" -> json(items(tasks.filterValues { it.first == space }.keys.sorted().map(::task)))
                else -> json(items(emptyList()))
            }
            database != null && path.endsWith("/items") && method == HttpMethod.Post -> {
                made += Made(request.path(), body, null, null)
                val name = field(body, "name").orEmpty()
                val id = when (database.name) {
                    "projects" -> nextProject.also { projects[it] = space to name }
                    "tasks" -> UUID.randomUUID().toString().also {
                        val target = Regex(""""targetItemIds":\["([^"]*)"""").find(body)?.groupValues?.get(1)
                        tasks[it] = Triple(space, name, target.orEmpty())
                    }
                    else -> ITEM
                }
                json("""{"id":"$id","databaseId":"${databaseId(database.name, space)}"}""", HttpStatusCode.Created)
            }
            else -> json("""{"error":{"code":"not_found","message":"No"}}""", HttpStatusCode.NotFound)
        }
    }

    private val ApplicationCall.headers get() = request.headers

    private suspend fun ApplicationCall.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respondText(body, ContentType.Application.Json, status)
}

/** What is made from a project is listed, linked and really made, over a real server with kept data. */
@OptIn(ExperimentalCoroutinesApi::class)
class NewThingsLiveSDKTest {
    private val server = NewThingsServer().apply { start() }
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }
    private val directory = Files.createTempDirectory("new-things-live").toFile()
    private val closers = mutableListOf<() -> Unit>()
    private val sdk = HomeSDK(sessionStorage = storage, dataDirectory = directory.path)

    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        runBlocking { sdk.sync.stopAndJoin() }
        closers.forEach { it() }
        runBlocking { OfflineLayer.shared(directory.path).closeForTesting() }
        Dispatchers.resetMain()
        server.stop()
        directory.deleteRecursively()
    }

    private suspend fun signIn() {
        val session = sdk.sessionViewModel().also { screen -> closers += { screen.closeAndJoin() } }
        withTimeout(WAIT_MILLIS) { session.state.first { it.phase == SessionPhase.SIGNED_IN } }
    }

    private suspend fun until(what: () -> String, condition: () -> Boolean) {
        val met = withTimeoutOrNull(WAIT_MILLIS) { while (!condition()) delay(10) }
        check(met != null) { "never: ${what()}\n${server.requests.takeLast(30).joinToString("\n")}" }
    }

    private fun collections(space: Boolean) = if (space) sdk.space(SPACE).collections else sdk.collections

    private suspend fun opened(space: Boolean, target: CollectionTarget): CollectionViewModel {
        val screen = collections(space).collectionViewModel(target)
        closers += { screen.closeAndJoin() }
        val state = withTimeout(WAIT_MILLIS) {
            screen.state.first { it.phase != CollectionPhase.LOADING }
        }
        assertTrue(state.phase != CollectionPhase.ERROR, "$target ${state.failure} ${server.requests}")
        return screen
    }

    /** The related list of [project]: a list without items opens by its relation, one with items by its filter. */
    private fun related(db: Db, space: Boolean, project: String, subtree: Boolean, full: Boolean): CollectionTarget {
        val key = db.key
        if (!full && key != null) return CollectionTarget.OfItem(key, db.relation, project, subtree)
        val type = if (subtree) "relation_in_project_subtree" else "relation_contains"
        val own = """{"type":"$type","property":"${db.relation}","value":"$project"}"""
        val filter = if (db.name == "transcripts") {
            val through = """{"type":"relation_path_contains","path":["event","project"],"value":"$project"}"""
            """{"type":"or","nodes":[$through,$own]}"""
        } else {
            own
        }
        return CollectionTarget.Matching(
            key,
            server.databaseId(db.name, space).takeIf { key == null },
            filter,
            project.takeIf { subtree },
        )
    }

    @Suppress("CyclomaticComplexMethod") // One table, one check per kind of database.
    @Test fun `what is made in a related list is linked to the project whose list it is`() = runBlocking<Unit> {
        signIn()
        val places = listOf(false to OWN, true to SHARED, true to SUB)
        val databases = DATABASES.filterNot { it.name == "tasks" }
        val wrong = mutableListOf<String>()
        for ((space, project) in places) {
            for (db in databases) {
                for (subtree in listOf(false, true)) {
                    // A project has no empty row on the page, so a subproject is made in the list of its item alone.
                    for (full in listOf(false, true).filterNot { it && db.name == "projects" }) {
                        val row = "${db.name} space=$space project=$project subtree=$subtree full=$full"
                        val screen = opened(space, related(db, space, project, subtree, full))
                        val before = server.made.size
                        val asked = server.requests.size
                        val own = db.name == "healthRecords" && space
                        if (db.upload) {
                            screen.onAction(CollectionAction.Write.Upload("a.txt", "text/plain", "YQ=="))
                        } else {
                            screen.onAction(CollectionAction.Write.Create("New"))
                        }
                        until({ "$row ${screen.state.value}" }) { server.made.size > before }
                        val made = server.made.last()
                        val prefix = if (space && !own) "/api/spaces/$SPACE/" else "/api/"
                        if (!made.path.startsWith(prefix)) wrong += "$row went to ${made.path}"
                        when {
                            own -> {
                                val question = withTimeoutOrNull(WAIT_MILLIS) {
                                    screen.state.first { it.bring != null }
                                }
                                val preview = "/api/shared-projects/$project/copies"
                                if (question == null || server.requests.drop(asked).none { preview in it }) {
                                    wrong += "$row is not asked about for the project:"
                                }
                            }
                            db.upload -> if (made.relation != db.relation || made.attachTo != project) {
                                wrong += "$row attached ${made.relation} ${made.attachTo}"
                            }
                            else -> {
                                val link = """"relations":[{"propertyKey":"${db.relation}",""" +
                                    """"targetItemIds":["$project"]}]"""
                                if (link !in made.body) wrong += "$row sent ${made.body}"
                                val dated = """"date":"""" in made.body
                                if (dated != (db.name == "events")) wrong += "$row dated=$dated"
                            }
                        }
                        screen.closeAndJoin()
                    }
                }
            }
        }
        assertEquals(emptyList(), wrong)
    }

    private suspend fun TasksViewModel.shown(condition: (TasksState) -> Boolean): TasksState =
        withTimeoutOrNull(WAIT_MILLIS) { state.first { it.phase == TasksPhase.CONTENT && condition(it) } }
            ?: error("never shown: ${state.value}\n${server.requests.takeLast(30).joinToString("\n")}")

    private fun TasksState.titles() = groups.flatMap { it.rows }.map { it.title }.toSet()

    private fun TasksState.projectName() = projectOptions.firstOrNull { it.id == projectId }?.title

    /** A list opened with the id the device made holds what a shared project placed below the project has. */
    private suspend fun assertHoldsWhatIsBelow(made: String) {
        val files = opened(false, CollectionTarget.OfItem("files", "projects", made, true))
        withTimeoutOrNull(WAIT_MILLIS) {
            files.state.first { state -> state.sections.any { section -> section.rows.any { it.id == SHARED_FILE } } }
        } ?: error("never listed: ${files.state.value}")
        val page = sdk.collections.itemViewModel(made, "projects")
        closers += { page.closeAndJoin() }
        withTimeoutOrNull(WAIT_MILLIS) { page.state.first { state -> state.related.any { it.count == 1 } } }
            ?: error("never counted: ${page.state.value}")
    }

    @Test fun `the task list of a project made without an answer shows its tasks and its name`() = runBlocking<Unit> {
        signIn()
        for (space in listOf(false, true)) {
            // What the person looked at before is kept, so a project can be made and listed without a connection.
            // In a space the project is made as a subproject of the shared one, from the list of its item.
            val target = if (space) {
                CollectionTarget.OfItem("projects", "parent", SHARED, false)
            } else {
                CollectionTarget.Whole("projects", null)
            }
            val whole = opened(space, target)
            val warm = sdk.tasksViewModel({ DAY }, TasksStart()).also { screen -> closers += { screen.closeAndJoin() } }
            warm.shown { it.projectOptions.isNotEmpty() }
            server.stop()

            whole.onAction(CollectionAction.Write.Create("Garden $space"))
            until({ "the project is queued" }) { !whole.state.value.creating }
            val effect = withTimeout(WAIT_MILLIS) { whole.effects.first() }
            val made = assertIs<CollectionEffect.OpenItem>(effect).itemId
            val list = sdk.tasksViewModel({ DAY }, TasksStart(projectId = made))
                .also { screen -> closers += { screen.closeAndJoin() } }
            list.shown { it.projectName() == "Garden $space" }
            list.onAction(TasksAction.Add("Dig $space", "", DAY, null, made, false, false))
            val unanswered = list.shown { "Dig $space" in it.titles() }
            assertEquals("Garden $space", unanswered.projectName(), "$made $unanswered")

            server.nextProject = UUID.randomUUID().toString()
            val answered = server.nextProject
            if (!space) server.placedUnder = answered
            server.start()
            until({ "the queue replayed" }) { server.tasks.values.any { it.second == "Dig $space" } }
            val after = list.shown {
                it.projectId == answered && "Dig $space" in it.titles() && it.projectName() != null
            }
            assertEquals("Garden $space", after.projectName())
            assertEquals(space, server.tasks.values.single { it.second == "Dig $space" }.first)
            if (!space) assertHoldsWhatIsBelow(made)
        }
    }
}
