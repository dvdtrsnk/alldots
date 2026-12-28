package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.MemberPickerAction
import cz.alldots.app.presentation.MemberPickerPhase
import cz.alldots.app.presentation.MemberPickerRow
import cz.alldots.app.presentation.MemberView
import cz.alldots.app.presentation.SessionPhase
import io.ktor.http.ContentType
import io.ktor.server.application.call
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.response.respondText
import io.ktor.server.routing.get
import io.ktor.server.routing.routing
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.net.ServerSocket
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals

private const val MEMBERS_WAIT_MILLIS = 10_000L
private const val MEMBERS_SPACE = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb"
private const val ME = "me-1"
private const val MEMBERS = """{"members":[
    {"userId":"me-1","displayName":"Jana","email":"jana@example.com","role":"editor","state":"active"},
    {"userId":"u2","displayName":null,"email":"eva@example.com","role":"viewer","state":"active"},
    {"userId":"u3","displayName":"Karel","email":"karel@example.com","role":"viewer","state":"left"}]}"""
private const val SESSION = """{"user":{"id":"me-1","email":"jana@example.com","locale":"en","role":"member"}}"""

/** The routes of a space that its member picker uses. */
private class MembersServer {
    @Volatile var members = MEMBERS
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing {
            get("/api/auth/session") { call.respondText(SESSION, ContentType.Application.Json) }
            get("/api/spaces") {
                val space = """{"id":"$MEMBERS_SPACE","role":"editor","timezone":"UTC","locale":"en",""" +
                    """"project":{"id":"root","name":"Root"}}"""
                call.respondText("""{"spaces":[$space]}""", ContentType.Application.Json)
            }
            get("/api/spaces/{space}/members") { call.respondText(members, ContentType.Application.Json) }
        }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
}

/** The members of a space, over a real server. */
@OptIn(ExperimentalCoroutinesApi::class)
class SpaceMembersLiveSDKTest {
    private val server = MembersServer()
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }
    private val closers = mutableListOf<() -> Unit>()

    @BeforeTest fun installMain() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @AfterTest fun tearDown() {
        closers.forEach { it() }
        Dispatchers.resetMain()
        server.stop()
    }

    private suspend fun signedIn(): HomeSDK {
        val sdk = HomeSDK(sessionStorage = storage)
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
}
