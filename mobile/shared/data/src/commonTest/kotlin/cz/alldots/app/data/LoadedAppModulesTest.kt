package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private const val BOOKS_ON = """{"modules":[{"key":"books","enabled":true},{"key":"movies","enabled":true},
    {"key":"recipes","enabled":false}]}"""
private const val BOOKS_OFF = """{"modules":[{"key":"books","enabled":false},{"key":"movies","enabled":true},
    {"key":"recipes","enabled":false}]}"""
private const val OVERVIEW = "/api/overview"
private const val APP_MODULES = "/api/app-modules"

/** What the server answers a read of the app modules that fails, as a status and a body. */
private val FAILING_READS = listOf(
    "a server error" to (HttpStatusCode.InternalServerError to """{"error":"internal"}"""),
    "a route the server does not know" to (HttpStatusCode.NotFound to """{"error":"not_found"}"""),
    "a body that is no list" to (HttpStatusCode.OK to "not json"),
    "a list without its modules" to (HttpStatusCode.OK to """{"switches":[]}"""),
)

@OptIn(ExperimentalCoroutinesApi::class)
class LoadedAppModulesTest {
    private val directory = newTestDirectory()
    private var listed = BOOKS_ON
    private var listAnswer: Pair<HttpStatusCode, String>? = null
    private var reachable = true
    private var patched = BOOKS_OFF
    private val requests = mutableListOf<String>()
    private var rejected = 0

    private fun TestScope.api(offline: OfflineLayer? = layer()): AuthenticatedApi {
        val engine = MockEngine { request ->
            if (!reachable) error("no network")
            val route = "${request.method.value} ${request.url.encodedPath}"
            requests += route
            when (route) {
                "GET $APP_MODULES" -> {
                    val (status, body) = listAnswer ?: (HttpStatusCode.OK to listed)
                    respond(body, status)
                }
                "PATCH $APP_MODULES" -> {
                    listed = patched
                    respond(patched, HttpStatusCode.OK)
                }
                else -> respond("""{"n":${requests.size}}""", HttpStatusCode.OK)
            }
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        return AuthenticatedApi(ApiClient(engine), storage, offline = offline) { rejected += 1 }
    }

    private fun TestScope.layer() =
        OfflineLayer(OfflineStore(directory, StandardTestDispatcher(testScheduler)), backgroundScope)

    private fun count(route: String) = requests.count { it == route }

    /** Whether the overview is still answered from the device when the server cannot be reached. */
    private suspend fun AuthenticatedApi.overviewIsKept(): Boolean {
        val before = reachable
        reachable = false
        val answer = send(HttpMethod.Get, OVERVIEW)
        reachable = before
        return answer is ApiResponse.Success
    }

    @Test fun `the first read of a window only loads the app modules`() = runTest {
        val api = api()
        api.send(HttpMethod.Get, OVERVIEW)

        api.loadedAppModules.refresh()

        assertEquals(0, api.appModuleSwitches())
        assertTrue(api.overviewIsKept())
    }

    @Test fun `a list that differs from the loaded one is applied as a switch`() = runTest {
        val api = api()
        api.loadedAppModules.refresh()
        api.send(HttpMethod.Get, OVERVIEW)
        listed = BOOKS_OFF

        api.loadedAppModules.refresh()

        assertEquals(1, api.appModuleSwitches())
        assertFalse(api.overviewIsKept())
    }

    @Test fun `a list equal to the loaded one applies nothing`() = runTest {
        val api = api()
        api.loadedAppModules.refresh()
        api.send(HttpMethod.Get, OVERVIEW)

        api.loadedAppModules.refresh()
        api.loadedAppModules.refresh()

        assertEquals(0, api.appModuleSwitches())
        assertTrue(api.overviewIsKept())
    }

    @Test fun `the list is read from the server and not from the answer the device kept`() = runTest {
        val api = api()
        api.send(HttpMethod.Get, APP_MODULES)
        api.loadedAppModules.refresh()
        listed = BOOKS_OFF

        api.loadedAppModules.refresh()

        assertEquals(1, api.appModuleSwitches())
        // The read the test made, which the device kept, and the two refreshes: each went to the server.
        assertEquals(3, count("GET $APP_MODULES"))
    }

    @Test fun `a read that fails keeps the loaded list and the kept answers, and a later one still sees the switch`() =
        runTest {
            val api = api()
            api.loadedAppModules.refresh()
            api.send(HttpMethod.Get, OVERVIEW)
            listed = BOOKS_OFF

            FAILING_READS.forEach { (reason, answer) ->
                listAnswer = answer
                api.loadedAppModules.refresh()
                assertEquals(0, api.appModuleSwitches(), reason)
                assertTrue(api.overviewIsKept(), reason)
            }
            reachable = false
            api.loadedAppModules.refresh()
            reachable = true
            assertEquals(0, api.appModuleSwitches())
            assertTrue(api.overviewIsKept())

            listAnswer = null
            api.loadedAppModules.refresh()

            assertEquals(1, api.appModuleSwitches())
            assertFalse(api.overviewIsKept())
        }

    @Test fun `a read the server refuses as unauthorized signs the window out and applies nothing`() = runTest {
        val api = api()
        api.loadedAppModules.refresh()
        api.send(HttpMethod.Get, OVERVIEW)
        listed = BOOKS_OFF
        listAnswer = HttpStatusCode.Unauthorized to """{"error":"unauthorized"}"""

        api.loadedAppModules.refresh()

        assertEquals(1, rejected)
        assertEquals(0, api.appModuleSwitches())
        assertTrue(api.overviewIsKept())
    }

    @Test fun `a switch made by this window is the loaded list, so the next read does not apply it again`() = runTest {
        val api = api()
        api.loadedAppModules.refresh()

        api.send(HttpMethod.Patch, APP_MODULES, body = """{"modules":{"books":false}}""")
        assertEquals(1, api.appModuleSwitches())
        api.send(HttpMethod.Get, OVERVIEW)
        api.loadedAppModules.refresh()

        assertEquals(1, api.appModuleSwitches())
        assertTrue(api.overviewIsKept())
    }

    @Test fun `a switch made by this window that the server then changed again is applied`() = runTest {
        val api = api()
        api.send(HttpMethod.Patch, APP_MODULES, body = """{"modules":{"books":false}}""")
        listed = BOOKS_ON

        api.loadedAppModules.refresh()

        assertEquals(2, api.appModuleSwitches())
    }

    @Test fun `a switch that a frame or another window applied since is applied again though the lists are equal`() =
        runTest {
            val shared = layer()
            val here = api(shared)
            val other = api(shared)
            here.loadedAppModules.refresh()
            // The other window learned of a switch and applied it; the server switched back before this one reads.
            other.appModulesSwitched()

            here.loadedAppModules.refresh()

            assertEquals(2, here.appModuleSwitches())
            here.loadedAppModules.refresh()
            assertEquals(2, here.appModuleSwitches())
        }

    @Test fun `an answer of the own switch that cannot be read leaves the loaded list older than the kept answers`() =
        runTest {
            val api = api()
            api.loadedAppModules.refresh()
            patched = "not json"

            api.send(HttpMethod.Patch, APP_MODULES, body = """{"modules":{"books":false}}""")
            listed = BOOKS_ON
            api.loadedAppModules.refresh()

            assertEquals(2, api.appModuleSwitches())
        }

    @Test fun `without an offline layer a list that differs is counted for the window`() = runTest {
        val api = api(offline = null)
        api.loadedAppModules.refresh()
        listed = BOOKS_OFF

        api.loadedAppModules.refresh()
        api.loadedAppModules.refresh()

        assertEquals(1, api.appModuleSwitches())
    }

    @Test fun `without a session nothing is read`() = runTest {
        val api = AuthenticatedApi(ApiClient(MockEngine { error("no request expected") }), InMemorySessionStorage()) {}

        api.loadedAppModules.refresh()

        assertEquals(0, api.appModuleSwitches())
        assertEquals(
            ApiResponse.Failure(FailureKind.UNAUTHORIZED, null),
            api.readFromServer(APP_MODULES),
        )
    }
}
