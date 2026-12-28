package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.core.TasksTab
import cz.alldots.app.presentation.MemberPickerAction
import cz.alldots.app.presentation.MemberPickerPhase
import cz.alldots.app.presentation.MemberPickerRow
import cz.alldots.app.presentation.MemberView
import cz.alldots.app.presentation.SessionPhase
import cz.alldots.app.presentation.SpaceSettingsPhase
import cz.alldots.app.presentation.TasksPhase
import cz.alldots.app.presentation.TasksStart
import io.ktor.http.ContentType
import io.ktor.server.application.call
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.path
import io.ktor.server.request.receiveText
import io.ktor.server.response.respondText
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.routing
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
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

private const val MEMBERS_WAIT_MILLIS = 10_000L
private const val MEMBERS_SPACE = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb"
private const val ME = "me-1"
private const val MEMBERS_DATABASES = """{"databases":[
    {"id":"projects-db","key":"projects","name":"Projects"},{"id":"tasks-db","key":"tasks","name":"Tasks"}]}"""
private const val MEMBERS = """{"members":[
    {"userId":"me-1","displayName":"Jana","email":"jana@example.com","role":"editor","state":"active"},
    {"userId":"u2","displayName":null,"email":"eva@example.com","role":"viewer","state":"active"},
    {"userId":"u3","displayName":"Karel","email":"karel@example.com","role":"viewer","state":"left"}]}"""
private const val SESSION = """{"user":{"id":"me-1","email":"jana@example.com","locale":"en","role":"member"}}"""
private const val EMPTY_PAGE = """{"items":[],"nextCursor":null}"""

/** The routes of a space its members, settings and tasks use; the bodies of the queries are recorded. */
private class MembersServer {
    @Volatile var members = MEMBERS
    val queries = CopyOnWriteArrayList<Pair<String, String>>()
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing {
            get("/api/auth/session") { call.respondText(SESSION, ContentType.Application.Json) }
            get("/api/spaces") {
                val space = """{"id":"$MEMBERS_SPACE","role":"editor","timezone":"UTC","name":"S","locale":"en"}"""
                call.respondText("""{"spaces":[$space]}""", ContentType.Application.Json)
            }
            get("/api/spaces/{space}/members") { call.respondText(members, ContentType.Application.Json) }
            get("/api/spaces/{space}/api/databases") {
                call.respondText(MEMBERS_DATABASES, ContentType.Application.Json)
            }
            get("/api/spaces/{space}/api/calendar/feed-link") {
                call.respondText("""{"active":false}""", ContentType.Application.Json)
            }
            get("/api/spaces/{space}/api/calendar/write-through") {
                call.respondText("""{"writeThrough":false}""", ContentType.Application.Json)
            }
            post("/api/spaces/{space}/api/databases/{id}/query") {
                queries += call.request.path() to call.receiveText().filterNot { it.isWhitespace() }
                call.respondText(EMPTY_PAGE, ContentType.Application.Json)
            }
        }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
}

/** The members of a space and the list of its tasks assigned to the signed-in member, over a real server. */
@OptIn(ExperimentalCoroutinesApi::class)
class SpaceMembersLiveSDKTest {
    private val server = MembersServer()
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }
    private val dataDirectory = Files.createTempDirectory("alldots-space-members-live").toFile()
    private val relaunched = File("${dataDirectory.path}-relaunched")
    private val closers = mutableListOf<() -> Unit>()

    @BeforeTest fun installMain() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @AfterTest fun tearDown() {
        closers.forEach { it() }
        Dispatchers.resetMain()
        server.stop()
        dataDirectory.deleteRecursively()
        relaunched.deleteRecursively()
    }

    private suspend fun signedIn(directory: File = dataDirectory): HomeSDK {
        val sdk = HomeSDK(sessionStorage = storage, dataDirectory = directory.path)
        val session = sdk.sessionViewModel()
        closers += session::close
        withTimeout(MEMBERS_WAIT_MILLIS) { session.state.first { it.phase == SessionPhase.SIGNED_IN } }
        return sdk
    }

    @Test fun `the member picker lists the members read from the members route of the space`() = runBlocking<Unit> {
        val picker = signedIn().space(MEMBERS_SPACE).memberPickerViewModel(listOf("u3"))
        closers += picker::close

        val shown = withTimeout(MEMBERS_WAIT_MILLIS) { picker.state.first { it.phase == MemberPickerPhase.CONTENT } }

        assertEquals(
            listOf(
                MemberPickerRow(MemberView("u2", "eva@example.com", former = false), chosen = false),
                MemberPickerRow(MemberView("me-1", "Jana", former = false), chosen = false),
                MemberPickerRow(MemberView("u3", "Karel", former = true), chosen = true),
            ),
            shown.rows,
        )
        picker.onAction(MemberPickerAction.Toggle("u3"))
        assertEquals(listOf("me-1", "u2"), picker.state.value.rows.map { it.member.userId }.sorted())
    }

    private suspend fun HomeSDK.namesInSettings(): List<String> {
        val settings = spaces.spaceSettingsViewModel(MEMBERS_SPACE)
        closers += settings::close
        return withTimeout(MEMBERS_WAIT_MILLIS) {
            settings.state.first { it.phase == SpaceSettingsPhase.CONTENT }.members.map { it.name }
        }
    }

    @Test fun `the settings show the members the server has now over a fresh and a stale kept list`() =
        runBlocking<Unit> {
            val sdk = signedIn()
            val picker = sdk.space(MEMBERS_SPACE).memberPickerViewModel(emptyList())
            closers += picker::close
            withTimeout(MEMBERS_WAIT_MILLIS) { picker.state.first { it.phase == MemberPickerPhase.CONTENT } }
            // The layer is one per directory and process, so a relaunch is another process over a copy of what is kept:
            // it holds the first list, which no process has read since.
            dataDirectory.copyRecursively(relaunched)
            server.members = MEMBERS.replace("\"left\"", "\"active\"")

            assertEquals(listOf("Jana", "eva@example.com", "Karel"), sdk.namesInSettings())
            assertEquals(listOf("Jana", "eva@example.com", "Karel"), signedIn(relaunched).namesInSettings())
        }

    @Test fun `the tasks assigned to me are asked for with the signed-in member through the space route`() =
        runBlocking<Unit> {
            val sdk = signedIn()
            val start = TasksStart(tab = TasksTab.ASSIGNED_TO_ME)
            val tasks = sdk.space(MEMBERS_SPACE).tasksViewModel({ "2026-12-19" }, start)
            closers += tasks::close

            withTimeout(MEMBERS_WAIT_MILLIS) { tasks.state.first { it.phase == TasksPhase.CONTENT } }

            val (path, body) = server.queries.last { it.first.endsWith("/databases/tasks-db/query") }
            assertEquals("/api/spaces/$MEMBERS_SPACE/api/databases/tasks-db/query", path)
            assertTrue(
                """{"type":"in","property":"assignees","value":["$ME"]}]},"include"""" in body,
                body,
            )
        }
}
