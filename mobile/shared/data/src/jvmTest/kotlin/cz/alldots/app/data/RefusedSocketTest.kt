package cz.alldots.app.data

import cz.alldots.app.core.AppPlatform
import cz.alldots.app.core.DeviceInfo
import cz.alldots.app.core.SessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.SessionStatus
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.websocket.CloseReason
import io.ktor.websocket.close
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

private val DEVICE =
    DeviceInfo(AppPlatform.IOS, "11111111-1111-4111-8111-111111111111", "Test iPad", "ipad", "27.0", "1.0")
private const val CHANGED_ITEM = "/api/items/10000000-0000-4000-8000-000000000001"

/** What the refusal of a sync socket ends, over real sockets, once the session it was opened with is replaced. */
internal class RefusedSocketTest : SyncSocketHarness() {
    private var cleared = 0
    private val store = OfflineStore(newTestDirectory())
    private val layer = OfflineLayer(store, scope)

    private fun window() = HttpAuthRepository(
        ApiClient(),
        object : SessionStorage by storage {},
        DEVICE,
        sessionEnded = {
            cleared += 1
            layer.clear()
        },
        offline = layer,
        scope = scope,
    )

    private fun session(token: String) = StoredSession("http://127.0.0.1:${server.port}", token)

    private suspend fun HttpAuthRepository.signsIn(token: String) {
        signIn("http://127.0.0.1:${server.port}", "$token@b.cz", "secret")
        assertEquals(number(token), signIn())
    }

    private suspend fun number(token: String) =
        StoredSessionStep.run { StoredSessionStep.numberOf(session(token)) }

    private fun HttpAuthRepository.signIn(): Int? = (status.value as? SessionStatus.SignedIn)?.session?.signIn

    /** Opens the socket of [window], runs [meanwhile] while it is up, and revokes its session. */
    private suspend fun revokedAfter(window: HttpAuthRepository, meanwhile: suspend () -> Unit) {
        val end = scope.async { window.api.openSocket("/api/sync") { socket -> for (ignored in socket.incoming) Unit } }
        val opened = connection()
        meanwhile()
        opened.close(CloseReason(AuthenticatedApi.SESSION_REVOKED_CLOSE_CODE, "session revoked"))
        assertNull(withTimeout(WAIT_MILLIS) { end.await() }, "the refused socket must not connect again")
    }

    @Test fun `a socket of a session that was replaced leaves the next one and its changes`() = runBlocking<Unit> {
        for (next in listOf("bob", "ada-again")) {
            server.start()
            val window = window()
            window.signsIn("ada")
            cleared = 0
            revokedAfter(window) {
                window.signOut()
                window.signsIn(next)
                server.writesDown = true
                window.api.send(HttpMethod.Patch, CHANGED_ITEM, body = """{"properties":{"name":"New"}}""")
            }

            assertEquals(session(next), storage.load(), next)
            assertEquals(number(next), window.signIn(), next)
            assertEquals(1, cleared, next)
            assertEquals(1, layer.status.first().waiting, next)
            server.writesDown = false
            layer.writes.replaySoon()
            withTimeout(WAIT_MILLIS) { layer.status.first { it.waiting == 0 } }
            assertEquals(1, server.written.count { CHANGED_ITEM in it }, next)
            server.written.clear()
            window.signOut()
            server.stop()
        }
    }

    @Test fun `a window whose socket is refused after another window signed out is signed out`() = runBlocking<Unit> {
        server.start()
        val (first, second) = listOf(window(), window())
        first.signsIn("ada")
        second.restore()
        revokedAfter(first) {
            second.signOut()
            assertEquals(number("ada"), first.signIn())
        }
        withTimeout(WAIT_MILLIS) { first.status.first { it == SessionStatus.SignedOut } }
        assertEquals(1, cleared)
    }

    @Test fun `a refused handshake is checked with the session of the socket`() = runBlocking<Unit> {
        server.handshakeStatus = HttpStatusCode.Unauthorized
        server.start()
        val (first, second) = listOf(window(), window())
        first.signsIn("ada")
        server.sessionStatuses["ada"] = HttpStatusCode.Unauthorized
        server.beforeRefusal = {
            second.signOut()
            second.signsIn("bob")
        }

        SyncSocket(first.api, changes, scope, { 50L }, 200L, layer).start()

        withTimeout(WAIT_MILLIS) { first.status.first { first.signIn() == number("bob") } }
        assertEquals(session("bob"), storage.load())
        assertEquals(1, cleared)
    }
}
