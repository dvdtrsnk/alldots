package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotSame
import kotlin.test.assertSame
import kotlin.time.TestTimeSource

private val SESSION = StoredSession("https://s.example", "tok")
private val JSON = headersOf(HttpHeaders.ContentType, "application/json")
private const val PERSONAL_BODY = """{"values":{"notifications":true}}"""

@OptIn(ExperimentalCoroutinesApi::class)
class SpaceAccessTest {
    private val directory = newTestDirectory()
    private var roles = mapOf(SPACE_A to "editor", SPACE_B to "viewer")
    private var listAnswer = HttpStatusCode.OK
    private var refusal: String? = "space_read_only"

    private fun TestScope.api(offline: Boolean = false): AuthenticatedApi {
        val engine = MockEngine { request ->
            val path = request.url.encodedPath
            when {
                path == "/api/spaces" && listAnswer == HttpStatusCode.OK -> respond(list(), HttpStatusCode.OK, JSON)
                path == "/api/spaces" -> respond("", listAnswer)
                request.method == HttpMethod.Put && path.endsWith("/personal") ->
                    respond("""{"error":{"code":"$refusal"}}""", HttpStatusCode.Forbidden, JSON)
                else -> respond("{}", HttpStatusCode.OK, JSON)
            }
        }
        val storage = InMemorySessionStorage().apply { save(SESSION) }
        val layer = OfflineLayer(
            OfflineStore(directory, StandardTestDispatcher(testScheduler)),
            backgroundScope,
            TestTimeSource(),
            QueueClock(now = { QUEUED_AT }, random = { 0.0 }, today = { "2026-12-19" }),
        ).takeIf { offline }
        return AuthenticatedApi(ApiClient(engine), storage, offline = layer) {}
    }

    private fun list() = """{"spaces":[${
        roles.entries.joinToString(",") { (id, role) ->
            """{"id":"$id","role":"$role","timezone":"UTC","name":"S","locale":"en"}"""
        }
    }]}"""

    @Test fun `a space's access is the one object of that space`() = runTest {
        val api = api()

        assertSame(api.spaceAccess(SPACE_A), api.inSpace(SPACE_A).spaceAccess(SPACE_A))
        assertNotSame(api.spaceAccess(SPACE_A), api.spaceAccess(SPACE_B))
    }

    @Test fun `a viewer can only read while an editor and an owner can write as the spaces list says`() = runTest {
        val cases = listOf("viewer" to true, "editor" to false, "owner" to false)
        cases.forEach { (role, readOnly) ->
            roles = mapOf(SPACE_A to role)
            val access = api().spaceAccess(SPACE_A)

            access.refresh()

            assertEquals(readOnly, access.readOnly.value, role)
        }
    }

    @Test fun `a role read again replaces the one known and a list that cannot be read keeps it`() = runTest {
        val api = api()
        val access = api.spaceAccess(SPACE_B)
        access.refresh()
        assertEquals(true, access.readOnly.value)

        listAnswer = HttpStatusCode.ServiceUnavailable
        access.refresh()
        assertEquals(true, access.readOnly.value)

        listAnswer = HttpStatusCode.OK
        roles = mapOf(SPACE_B to "editor")
        access.refresh()
        assertEquals(false, access.readOnly.value)

        roles = emptyMap()
        access.refresh()
        assertEquals(false, access.readOnly.value)
    }

    @Test fun `a write the server refuses as read-only ends the right to write in that space only`() = runTest {
        val api = api()
        val inSpace = api.inSpace(SPACE_A)
        assertEquals(false, api.spaceAccess(SPACE_A).readOnly.value)

        inSpace.send(HttpMethod.Put, "/api/items/i1/personal", body = PERSONAL_BODY)

        assertEquals(true, api.spaceAccess(SPACE_A).readOnly.value)
        assertEquals(false, api.spaceAccess(SPACE_B).readOnly.value)
    }

    @Test fun `a write refused for the calendar binding is counted and leaves the space writable`() = runTest {
        val api = api()
        val access = api.spaceAccess(SPACE_A)
        assertEquals(0, access.bindingRefusals.value)

        refusal = "calendar_binding_read_only"
        api.inSpace(SPACE_A).send(HttpMethod.Put, "/api/items/i1/personal", body = PERSONAL_BODY)

        assertEquals(1, access.bindingRefusals.value)
        assertEquals(false, access.readOnly.value)
        assertEquals(0, api.spaceAccess(SPACE_B).bindingRefusals.value)

        refusal = "space_read_only"
        api.inSpace(SPACE_A).send(HttpMethod.Put, "/api/items/i1/personal", body = PERSONAL_BODY)
        assertEquals(1, access.bindingRefusals.value)
        assertEquals(true, access.readOnly.value)
    }

    @Test fun `a refusal with another code and the read-only code on a personal request end nothing`() = runTest {
        val api = api()

        refusal = "forbidden"
        api.inSpace(SPACE_A).send(HttpMethod.Put, "/api/items/i1/personal", body = PERSONAL_BODY)
        assertEquals(false, api.spaceAccess(SPACE_A).readOnly.value)

        refusal = "space_read_only"
        api.send(HttpMethod.Put, "/api/items/i1/personal", body = PERSONAL_BODY)
        assertEquals(false, api.spaceAccess(SPACE_A).readOnly.value)
        assertEquals(false, api.spaceAccess(SPACE_B).readOnly.value)
    }

    @Test fun `a queued write that the server refuses as read-only when it is replayed ends the right to write`() =
        runTest {
            val api = api(offline = true)
            val access = api.spaceAccess(SPACE_A)

            val layer = checkNotNull(api.offline)
            layer.observed(UNANSWERED)

            api.inSpace(SPACE_A).send(HttpMethod.Put, "/api/items/i1/personal", body = PERSONAL_BODY)
            runCurrent()
            assertEquals(false, access.readOnly.value)
            layer.observed(success())

            // The replay sends through the HTTP engine, which answers on a thread of its own, so the test waits for it.
            assertEquals(true, access.readOnly.first { it })
        }

    @Test fun `the access of a space the device lost is a new one that can write again`() = runTest {
        roles = mapOf(SPACE_A to "viewer")
        val api = api()
        assertEquals(setOf(SPACE_A), api.spaces.refresh())
        val before = api.spaceAccess(SPACE_A)
        before.refresh()
        assertEquals(true, before.readOnly.value)

        roles = emptyMap()
        assertEquals(emptySet(), api.spaces.refresh())

        val after = api.spaceAccess(SPACE_A)
        assertNotSame(before, after)
        assertEquals(false, after.readOnly.value)
    }

    @Test fun `a refusal that arrives after the space was lost leaves no read-only access behind`() = runTest {
        roles = mapOf(SPACE_A to "editor")
        val api = api()
        assertEquals(setOf(SPACE_A), api.spaces.refresh())
        api.spaceAccess(SPACE_A)
        roles = emptyMap()
        assertEquals(emptySet(), api.spaces.refresh())

        api.inSpace(SPACE_A).send(HttpMethod.Put, "/api/items/i1/personal", body = PERSONAL_BODY)

        assertEquals(false, api.spaceAccess(SPACE_A).readOnly.value)
    }
}
