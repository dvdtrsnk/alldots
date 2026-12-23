package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.CollectionTarget
import cz.alldots.app.presentation.OverviewPhase
import cz.alldots.app.presentation.OverviewViewModel
import cz.alldots.app.presentation.SempAgentPhase
import cz.alldots.app.presentation.SempRunPhase
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.path
import io.ktor.server.response.respond
import io.ktor.server.response.respondText
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.routing
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.net.ServerSocket
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotSame
import kotlin.test.assertSame
import kotlin.test.assertTrue

private const val SPACE_WAIT_MILLIS = 10_000L
private const val OWN_SPACE = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa"
private const val SPACE_PROJECTS = "projects-db"
private const val SPACE_BOOKS = "books-db"
private const val SPACE_DATABASES = """{"databases":[
    {"id":"$SPACE_PROJECTS","key":"projects","name":"Projects"},
    {"id":"$SPACE_BOOKS","key":"books","name":"Books","overviewOrder":1}]}"""
private const val SPACE_SCHEMA = """{"tenant":{"timezone":"UTC","today":"2026-12-10"},"databases":[]}"""
private const val SPACE_PINNED = """{"items":[{"id":"p1","databaseId":"$SPACE_PROJECTS",
    "properties":{"name":"Roof","pinned":true,"pinnedOrder":1,"status":"inProgress","color":"#007AFF"}}],
    "nextCursor":null}"""

private const val SPACE_GUIDANCE = """{"sections":{"purpose":"Mend the roof","allowed":"","notAllowed":"",
    "generalInstructions":""},"updatedAt":null}"""
private const val SPACE_RUN = """{"id":"r1","title":"Morning","displayStatus":"done","startedAt":"t",
    "trigger":{"kind":"heartbeat"},"result":"All dry.","usage":null}"""

/**
 * The spaces list and the space form of the databases routes on the loopback interface, and the personal routes a
 * space must not read: every path asked is recorded in [asked].
 */
private class SpaceServer {
    @Volatile var spaces = listOf(OWN_SPACE)
    val asked = CopyOnWriteArrayList<String>()
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing {
            get("/api/spaces") {
                asked += "/api/spaces"
                val listed = spaces.joinToString(",") {
                    """{"id":"$it","role":"editor","timezone":"UTC","name":"S","locale":"en"}"""
                }
                call.respondText("""{"spaces":[$listed]}""", ContentType.Application.Json)
            }
            get("/api/spaces/{space}/api/databases") {
                asked += call.request.path()
                if (call.parameters["space"] in spaces) {
                    call.respondText(SPACE_DATABASES, ContentType.Application.Json)
                } else {
                    call.respond(HttpStatusCode.NotFound)
                }
            }
            get("/api/spaces/{space}/api/schema") {
                asked += call.request.path()
                if (call.parameters["space"] in spaces) {
                    call.respondText(SPACE_SCHEMA, ContentType.Application.Json)
                } else {
                    call.respond(HttpStatusCode.NotFound)
                }
            }
            post("/api/spaces/{space}/api/databases/{id}/query") {
                asked += call.request.path()
                call.respondText(SPACE_PINNED, ContentType.Application.Json)
            }
            get("/api/spaces/{space}/api/{rest...}") {
                asked += call.request.path()
                when {
                    call.request.path().endsWith("/agent-guidance") ->
                        call.respondText(SPACE_GUIDANCE, ContentType.Application.Json)
                    call.request.path().endsWith("/agent-runs/r1") ->
                        call.respondText(SPACE_RUN, ContentType.Application.Json)
                    else -> call.respond(HttpStatusCode.InternalServerError)
                }
            }
            get("/api/overview") {
                asked += "/api/overview"
                call.respond(HttpStatusCode.InternalServerError)
            }
        }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
}

/** The content of a space of a real [HomeSDK] over a real server on the loopback interface. */
@OptIn(ExperimentalCoroutinesApi::class)
class SpaceContentLiveSDKTest {
    private val server = SpaceServer()
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }
    private val dataDirectory = Files.createTempDirectory("alldots-space-content-live").toFile()
    private val closers = mutableListOf<() -> Unit>()

    @BeforeTest fun installMain() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @AfterTest fun tearDown() {
        closers.forEach { it() }
        Dispatchers.resetMain()
        server.stop()
        dataDirectory.deleteRecursively()
    }

    private fun open(sdk: HomeSDK): OverviewViewModel {
        val viewModel = sdk.space(OWN_SPACE).overviewViewModel()
        closers += viewModel::close
        return viewModel
    }

    @Test fun `the overview of a space loads its databases and pinned projects through the space route`() =
        runBlocking<Unit> {
            val sdk = HomeSDK(sessionStorage = storage, dataDirectory = dataDirectory.path)
            val overview = open(sdk)

            val shown = withTimeout(SPACE_WAIT_MILLIS) { overview.state.first { it.phase == OverviewPhase.CONTENT } }

            assertEquals(listOf("Roof"), shown.projects.map { it.name })
            assertEquals(setOf("Projects", "Books"), shown.collections.map { it.name }.toSet())
            assertEquals(
                setOf(
                    "/api/spaces/$OWN_SPACE/api/databases",
                    "/api/spaces/$OWN_SPACE/api/databases/$SPACE_PROJECTS/query",
                ),
                server.asked.toSet(),
            )
            assertTrue("/api/overview" !in server.asked)
        }

    @Test fun `the agent of a project and its run are read in the space by what the member's role allows`() =
        runBlocking<Unit> {
            val space = HomeSDK(sessionStorage = storage, dataDirectory = dataDirectory.path).space(OWN_SPACE)
            val agent = space.projectAgentViewModel("p1").also { closers += it::close }
            val run = space.runViewModel("r1", null).also { closers += it::close }

            val page = withTimeout(SPACE_WAIT_MILLIS) { agent.state.first { it.phase == SempAgentPhase.READY } }
            val shown = withTimeout(SPACE_WAIT_MILLIS) { run.state.first { it.phase == SempRunPhase.READY } }

            assertEquals("Mend the roof", page.sections.purpose)
            assertTrue(page.canEdit && !page.canManage)
            assertEquals("All dry.", shown.run?.result)
            val agentRoutes = server.asked.filter { it != "/api/spaces" }
            assertTrue(agentRoutes.all { it.startsWith("/api/spaces/$OWN_SPACE/api/") }, "$agentRoutes")
            val refused = listOf("/steps", "/mcp-grants", "/mcp-servers", "/database-grants")
            assertTrue(agentRoutes.none { path -> refused.any(path::endsWith) }, "$agentRoutes")
        }

    @Test fun `a space that answers not found and is gone from the list is lost and its screens are told`() =
        runBlocking<Unit> {
            val sdk = HomeSDK(sessionStorage = storage, dataDirectory = dataDirectory.path)
            val overview = open(sdk)
            withTimeout(SPACE_WAIT_MILLIS) { overview.state.first { it.phase == OverviewPhase.CONTENT } }
            val before = sdk.space(OWN_SPACE)
            assertSame(before, sdk.space(OWN_SPACE))
            val lost = async(Dispatchers.Default, start = CoroutineStart.UNDISPATCHED) { before.lost.first() }

            server.spaces = emptyList()
            val collection = sdk.space(OWN_SPACE).collections.collectionViewModel(CollectionTarget.Whole("books", null))
            closers += collection::close

            withTimeout(SPACE_WAIT_MILLIS) { lost.await() }
            assertNotSame(before, sdk.space(OWN_SPACE))
            // The membership check of the missing space reads the list once. The collection screen's role reads it too,
            // unless it finds the list that check kept.
            assertTrue(server.asked.count { it == "/api/spaces" } in 1..2, "${server.asked}")
            assertTrue("/api/overview" !in server.asked)
        }
}
