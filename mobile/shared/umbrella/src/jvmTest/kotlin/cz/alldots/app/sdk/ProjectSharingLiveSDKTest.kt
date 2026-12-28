package cz.alldots.app.sdk

import cz.alldots.app.core.AppPlatform
import cz.alldots.app.core.DeviceInfo
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ProjectInvitee
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.StoredSession
import cz.alldots.app.data.ApiClient
import cz.alldots.app.data.ApiResponse
import cz.alldots.app.data.HttpAuthRepository
import cz.alldots.app.data.OfflineLayer
import cz.alldots.app.presentation.ProjectSharingAction
import cz.alldots.app.presentation.ProjectSharingEffect
import cz.alldots.app.presentation.ProjectSharingPhase
import cz.alldots.app.presentation.ProjectSharingState
import cz.alldots.app.presentation.ProjectSharingViewModel
import cz.alldots.app.presentation.SessionPhase
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.call
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.response.respondText
import io.ktor.server.routing.get
import io.ktor.server.routing.patch
import io.ktor.server.routing.post
import io.ktor.server.routing.routing
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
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
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull

// A read and a start wait for the queue each on its own, so a change that cannot be sent holds the start for a while.
private const val SHARING_WAIT_MILLIS = 60_000L
private const val SPACE = "cccccccc-3333-4333-8333-cccccccccccc"
private const val SIGNED_IN = """{"user":{"id":"me-1","email":"jana@example.com","locale":"en","role":"member"}}"""
private const val SHARE = "POST /api/projects/p1/sharing"
private const val CHANGE = "PATCH /api/items/i1"
private const val PEOPLE = """{"members":[
    {"userId":"me-1","displayName":"Jana","email":"jana@example.com","role":"owner","state":"active"},
    {"userId":"u2","displayName":"Eva","email":"eva@example.com","role":"editor","state":"active"}]}"""
private const val PREVIEW = """{"preview":{"projectId":"p1","blocked":null,"contents":{
    "shared":{"subprojects":0,"tasks":1,"pages":0,"files":0,"fileBytes":0,"events":0,"recordings":0,"transcripts":0,
    "databases":0,"heartbeats":0,"mailThreads":0,"lockedEvents":0,"hasAgentInstructions":false},"copied":{"people":0,"companies":0,"healthRecords":0},
    "staysYours":{"links":[],"trashedItems":0,"hasOlderPageVersions":false,"agentRuns":0,"mcpTools":0},
    "notShared":{"sharedSubprojects":[]},
    "connectedCalendarEvents":0}}}"""

/** The routes of the sharing of one project over a kept state, and one write of an item that can be made to fail. */
private class SharingServer {
    @Volatile var state = "none"
    @Volatile var changeFails = false
    val requests = CopyOnWriteArrayList<String>()
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing {
            get("/api/auth/session") { call.json(SIGNED_IN) }
            patch("/api/items/{id}") {
                if (changeFails) {
                    call.json("""{"error":{"code":"unavailable"}}""", HttpStatusCode.ServiceUnavailable)
                } else {
                    record(call)
                    call.json("{}")
                }
            }
            get("/api/projects/p1/sharing") { call.json(sharing()) }
            get("/api/projects/p1/sharing/preview") { call.json(PREVIEW) }
            post("/api/projects/p1/sharing") {
                record(call)
                state = "preparing"
                call.json(sharing(), HttpStatusCode.Accepted)
            }
            post("/api/projects/p1/sharing/end") {
                record(call)
                state = "ending"
                call.json(sharing(), HttpStatusCode.Accepted)
            }
            get("/api/spaces") {
                val space = """{"id":"$SPACE","role":"owner","timezone":"UTC","name":"S","locale":"en",""" +
                    """"project":{"id":"root","name":"Root"}}"""
                call.json("""{"spaces":[$space]}""")
            }
            get("/api/spaces/{space}/members") { call.json(PEOPLE) }
            get("/api/spaces/{space}/invitations") { call.json("""{"invitations":[]}""") }
            get("/api/spaces/{space}/api/calendar/feed-link") { call.json("""{"active":false,"createdAt":null}""") }
            get("/api/spaces/{space}/api/calendar/write-through") {
                call.json("""{"writeThrough":false,"connectedEvents":0}""")
            }
        }
    }.start(wait = false)

    private fun record(call: ApplicationCall) {
        requests += "${call.request.httpMethod.value} ${call.request.path()}"
    }

    private suspend fun ApplicationCall.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respondText(body, ContentType.Application.Json, status)

    private fun sharing(): String {
        val space = if (state == "shared" || state == "ending") "\"$SPACE\"" else "null"
        return """{"sharing":{"projectId":"p1","rootProjectId":"p1","rootProjectName":"Chalupa","state":"$state",
            "role":"owner","spaceId":$space,"progress":null,"failure":null}}"""
    }

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
}

/** The sharing of a project through the SDK, with the data the device keeps and its queue, over a real server. */
@OptIn(ExperimentalCoroutinesApi::class)
class ProjectSharingLiveSDKTest {
    private val server = SharingServer()
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }
    private val dataDirectory = Files.createTempDirectory("alldots-project-sharing-live").toFile()
    private val closers = mutableListOf<() -> Unit>()

    // One thread, with the real clock: the state of a project being moved is asked for again after a real delay.
    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        closers.forEach { it() }
        server.stop()
        Dispatchers.resetMain()
        dataDirectory.deleteRecursively()
    }

    private suspend fun signedIn(): HomeSDK {
        val sdk = HomeSDK(sessionStorage = storage, dataDirectory = dataDirectory.path)
        val session = sdk.sessionViewModel()
        closers += session::close
        closers += { sdk.sync.stop() }
        withTimeout(SHARING_WAIT_MILLIS) { session.state.first { it.phase == SessionPhase.SIGNED_IN } }
        return sdk
    }

    private fun HomeSDK.opened(): ProjectSharingViewModel =
        sharing.sharingViewModel("p1").also { closers += it::close }

    private suspend fun ProjectSharingViewModel.until(shows: (ProjectSharingState) -> Boolean): ProjectSharingState =
        withTimeout(SHARING_WAIT_MILLIS) { state.first(shows) }

    private suspend fun ProjectSharingViewModel.preview() {
        until { it.phase == ProjectSharingPhase.NONE && !it.working }
        onAction(ProjectSharingAction.Continue(listOf(ProjectInvitee("eva@example.com", SpaceRole.EDITOR))))
        until { it.phase == ProjectSharingPhase.PREVIEW }
    }

    /** A change of the item made while the server does not take it, which the device keeps and sends later. */
    private suspend fun keepAChange() {
        val device = DeviceInfo(AppPlatform.IOS, "00000000-0000-4000-8000-000000000001", "Device", "iphone", "0", "0")
        val window = HttpAuthRepository(
            ApiClient(),
            storage,
            device,
            offline = OfflineLayer.shared(dataDirectory.path),
        )
        server.changeFails = true
        val changed = window.api.send(HttpMethod.Patch, "/api/items/i1", body = """{"properties":{}}""")
        assertIs<ApiResponse.Success>(changed)
    }

    @Test fun `a change that waits reaches the server before the project is shared`() = runBlocking<Unit> {
        val sheet = signedIn().opened()
        sheet.preview()
        keepAChange()

        sheet.onAction(ProjectSharingAction.Confirm)
        val refused = sheet.until { it.writeFailure != null }

        assertEquals(FailureKind.UNAVAILABLE, refused.writeFailure?.kind)
        assertFalse(SHARE in server.requests)

        server.changeFails = false
        sheet.preview()
        sheet.onAction(ProjectSharingAction.Confirm)
        sheet.until { it.phase == ProjectSharingPhase.PREPARING }

        assertEquals(listOf(CHANGE, SHARE), server.requests.toList())
    }

    @Test fun `without a connection the project is not shared`() = runBlocking<Unit> {
        val sheet = signedIn().opened()
        sheet.preview()
        server.stop()

        sheet.onAction(ProjectSharingAction.Confirm)
        val failed = sheet.until { it.writeFailure != null }

        assertEquals(FailureKind.UNAVAILABLE, failed.writeFailure?.kind)
        assertFalse(SHARE in server.requests)
    }

    @Test fun `a sheet closed while preparing shows it again and then the people until the sharing ends`() =
        runBlocking<Unit> {
            val sdk = signedIn()
            val first = sdk.opened()
            first.preview()
            first.onAction(ProjectSharingAction.Confirm)
            first.until { it.phase == ProjectSharingPhase.PREPARING }
            first.close()

            val again = sdk.opened()
            again.until { it.phase == ProjectSharingPhase.PREPARING }
            server.state = "shared"
            val shared = again.until { it.phase == ProjectSharingPhase.SHARED }
            assertEquals(listOf("Jana", "Eva"), shared.people.map { it.name })

            again.onAction(ProjectSharingAction.End(trash = false))
            again.until { it.phase == ProjectSharingPhase.ENDING }
            server.state = "none"

            assertEquals(ProjectSharingEffect.SharingEnded, withTimeout(SHARING_WAIT_MILLIS) { again.effects.first() })
            assertNull(sdk.opened().until { it.phase == ProjectSharingPhase.NONE }.spaceId)
        }
}
