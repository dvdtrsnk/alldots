package cz.alldots.app.data

import cz.alldots.app.core.AppPlatform
import cz.alldots.app.core.DeviceInfo
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.SessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.OfflineStatus
import cz.alldots.app.domain.SessionStatus
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val SERVER = "https://s.example"
private const val OWN_ITEM = "/api/items/10000000-0000-4000-8000-000000000001"
private const val NEXT_ITEM = "/api/items/20000000-0000-4000-8000-000000000002"
private const val CHANGE = """{"properties":{"name":"New"},"ifVersion":"1"}"""
private val DEVICE =
    DeviceInfo(AppPlatform.IOS, "11111111-1111-4111-8111-111111111111", "Test iPad", "ipad", "27.0", "1.0")

/** What a `401` ends on a device whose stored session changed while the refused request was on its way. */
@OptIn(ExperimentalCoroutinesApi::class)
class RefusedSessionTest : QueueReplayFixture() {
    private val stored = InMemorySessionStorage()

    /** What reached the server, as `token: METHOD path`. */
    private val sent = mutableListOf<String>()

    /** The tokens the server cannot be reached with. */
    private val unreachable = mutableSetOf<String>()

    /** What the requests with the token `ada` wait for, those about the session itself excepted. */
    private val refusals = CompletableDeferred<Unit>()
    private var cleared = 0
    private var beforeClearing: suspend () -> Unit = {}
    private var onLogout: suspend () -> Unit = {}

    /** The e-mail of a login is its token too; the token before the last dash is the person. */
    private fun user(token: String): String {
        val person = token.substringBefore('-')
        return """{"id":"$person","email":"$person@example.com","locale":"en","role":"member"}"""
    }

    private fun TestScope.engine(): MockEngine {
        val config = MockEngineConfig()
        config.dispatcher = StandardTestDispatcher(testScheduler)
        config.addHandler { request ->
            val token = request.headers[HttpHeaders.Authorization]?.removePrefix("Bearer ").orEmpty()
            val path = request.url.encodedPath
            sent += "$token: ${request.method.value} $path"
            if (token in unreachable) throw IllegalStateException("offline")
            if (path == "/api/auth/logout") onLogout()
            val late = token == "ada" && path != "/api/auth/session" && path != "/api/auth/logout"
            if (late) refusals.await()
            val body = when {
                path == "/api/auth/login" -> logins.removeFirst().let { """{"token":"$it","user":${user(it)}}""" }
                path == "/api/auth/session" -> """{"user":${user(token)}}"""
                else -> "{}"
            }
            respond(
                body,
                if (late) HttpStatusCode.Unauthorized else HttpStatusCode.OK,
                headersOf(HttpHeaders.ContentType, "application/json"),
            )
        }
        return MockEngine(config)
    }

    /** The tokens the next logins get. */
    private val logins = ArrayDeque<String>()

    /** A window with a storage object of its own over the one stored session, wired as `HomeSDK` wires it. */
    private fun TestScope.window(layer: OfflineLayer) = HttpAuthRepository(
        ApiClient(engine()),
        object : SessionStorage by stored {},
        DEVICE,
        sessionEnded = {
            beforeClearing()
            cleared += 1
            layer.clear()
        },
        offline = layer,
        scope = backgroundScope,
    )

    private suspend fun HttpAuthRepository.signsIn(token: String) {
        logins += token
        signIn(SERVER, "$token@example.com", "secret")
    }

    private fun HttpAuthRepository.signIn(): Int? =
        (status.value as? SessionStatus.SignedIn)?.session?.signIn

    private suspend fun number(token: String) =
        StoredSessionStep.run { StoredSessionStep.numberOf(StoredSession(SERVER, token)) }

    /** [window] changes an item without a connection. */
    private suspend fun changesOffline(window: HttpAuthRepository, token: String) {
        unreachable += token
        window.api.send(HttpMethod.Patch, NEXT_ITEM, body = CHANGE)
    }

    private suspend fun TestScope.assertChangeIsKeptAndSentLater(layer: OfflineLayer, token: String, case: String) {
        assertEquals(1, layer.status.first().waiting, case)
        sent.clear()
        unreachable.clear()
        layer.observed(success())
        layer.writes.replaySoon()
        runCurrent()
        assertEquals(listOf("$token: PATCH $NEXT_ITEM"), sent.filter { "PATCH" in it }, case)
        assertEquals(OfflineStatus(offline = false, waiting = 0, failed = 0), layer.status.first(), case)
    }

    /** Every way a request of a window goes out, by name. */
    private val requests = mapOf<String, suspend (AuthenticatedApi, OfflineLayer) -> Unit>(
        "a request" to { api, _ -> api.send(HttpMethod.Get, "/api/x") },
        "a kept read" to { api, _ -> api.readKept("/api/overview") },
        "a read from the server" to { api, _ -> api.readFromServer("/api/x") },
        "an exchange" to { api, _ -> api.exchange(ApiRequest(HttpMethod.Get, "/api/x")) },
        "an upload" to { api, _ -> api.upload("/api/blobs", RawBody("image/png", byteArrayOf(1)), emptyList()) },
        "a download" to { api, _ -> api.download("/api/blobs/b1") },
        "a change that waited" to { api, layer ->
            layer.observed(UNANSWERED)
            api.send(HttpMethod.Patch, OWN_ITEM, body = CHANGE)
            layer.observed(success())
            layer.writes.replaySoon()
        },
    )

    @Test fun `a late 401 leaves the next session and what it has not sent yet as they are`() {
        for ((name, request) in requests) for (next in listOf("bob", "ada-again")) {
            RefusedSessionTest().lateRefusal("$name, then $next", next, request)
        }
    }

    private fun lateRefusal(case: String, next: String, request: suspend (AuthenticatedApi, OfflineLayer) -> Unit) =
        runTest {
            val layer = layer()
            val window = window(layer)
            window.signsIn("ada")
            backgroundScope.launch { request(window.api, layer) }
            runCurrent()
            assertTrue(sent.last().startsWith("ada: "), case)
            window.signOut()
            window.signsIn(next)
            changesOffline(window, next)

            refusals.complete(Unit)
            runCurrent()

            assertEquals(StoredSession(SERVER, next), stored.load(), case)
            assertEquals(number(next), window.signIn(), case)
            assertEquals(1, cleared, case)
            assertChangeIsKeptAndSentLater(layer, next, case)
        }

    @Test fun `401s of the stored session sign the device out and clear it once`() = runTest {
        val layer = layer()
        val window = window(layer)
        window.signsIn("ada")
        repeat(2) { backgroundScope.launch { window.api.send(HttpMethod.Get, "/api/x") } }
        runCurrent()

        refusals.complete(Unit)
        runCurrent()

        assertNull(stored.load())
        assertEquals(SessionStatus.SignedOut, window.status.value)
        assertEquals(1, cleared)
    }

    @Test fun `a window refused for a session another window replaced shows the stored one`() {
        for (cancelled in listOf(false, true)) RefusedSessionTest().replacedElsewhere(cancelled)
    }

    private fun replacedElsewhere(cancelled: Boolean) = runTest {
        val case = "cancelled: $cancelled"
        val layer = layer()
        val (first, second) = listOf(window(layer), window(layer))
        first.signsIn("ada")
        second.restore()
        val call = backgroundScope.launch { first.api.send(HttpMethod.Get, "/api/x") }
        runCurrent()
        second.signOut()
        second.signsIn("bob")
        changesOffline(second, "bob")
        assertEquals(number("ada"), first.signIn(), case)
        val signedOut = backgroundScope.launch {
            first.status.first { it == SessionStatus.SignedOut }
            if (cancelled) call.cancel()
        }

        refusals.complete(Unit)
        runCurrent()

        assertTrue(signedOut.isCompleted, "$case: the window shows signed out first")
        assertTrue(call.isCompleted, case)
        assertEquals(number("bob"), first.signIn(), case)
        assertEquals(number("bob"), second.signIn(), case)
        assertEquals(StoredSession(SERVER, "bob"), stored.load(), case)
        assertEquals(1, cleared, case)
        assertChangeIsKeptAndSentLater(layer, "bob", case)
    }

    @Test fun `every window tells a sign-in by one number, and a later one has a higher number`() = runTest {
        val layer = layer()
        val (first, second) = listOf(window(layer), window(layer))
        first.signsIn("cleo-1")
        second.restore()
        val number = assertNotNull(first.signIn())
        assertEquals(number, second.signIn())

        second.signOut()
        second.signsIn("cleo-2")

        assertTrue(assertNotNull(second.signIn()) > number, "the same person signed in again")
    }

    @Test fun `a sign-in waits for the end of the session before and keeps what it stores`() = runTest {
        val layer = layer()
        val (first, second) = listOf(window(layer), window(layer))
        first.signsIn("ada")
        val clearing = CompletableDeferred<Unit>()
        beforeClearing = { clearing.await() }
        backgroundScope.launch { first.signOut() }
        runCurrent()
        val signingIn = backgroundScope.launch { second.signsIn("bob") }
        runCurrent()
        assertFalse(signingIn.isCompleted)
        assertNull(stored.load())

        clearing.complete(Unit)
        runCurrent()

        assertTrue(signingIn.isCompleted)
        assertEquals(StoredSession(SERVER, "bob"), stored.load())
        unreachable += "bob"
        val restarted = window(layer)
        restarted.restore()
        val kept = assertIs<SessionStatus.SignedIn>(restarted.status.value).session
        assertEquals("bob@example.com", kept.user.email)
        changesOffline(second, "bob")
        assertChangeIsKeptAndSentLater(layer, "bob", "after the sign-in")
    }

    @Test fun `a sign-in does not wait for the logout request of the session before`() = runTest {
        val layer = layer()
        val window = window(layer)
        window.signsIn("ada")
        val logout = CompletableDeferred<Unit>()
        onLogout = { logout.await() }
        val signingOut = backgroundScope.launch { window.signOut() }
        runCurrent()

        window.signsIn("bob")

        assertFalse(signingOut.isCompleted)
        assertEquals(number("bob"), window.signIn())
        logout.complete(Unit)
    }
}
