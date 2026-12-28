package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpStatusCode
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
import kotlin.test.assertTrue

private const val TRANSCRIPTS_ON = """{"modules":[{"key":"books","enabled":false},{"key":"transcripts","enabled":true},
    {"key":"unknownYet","enabled":true}]}"""
private const val TRANSCRIPTS_OFF = """{"modules":[{"key":"books","enabled":true},{"key":"transcripts","enabled":false},
    {"key":"unknownYet","enabled":true}]}"""

/** The app modules a window reports as switched on, which is what the screens of an app module show by. */
@OptIn(ExperimentalCoroutinesApi::class)
class EnabledAppModulesTest {
    private val directory = newTestDirectory()
    private var listed = TRANSCRIPTS_ON
    private var status = HttpStatusCode.OK

    private fun TestScope.layer() =
        OfflineLayer(OfflineStore(directory, StandardTestDispatcher(testScheduler)), backgroundScope)

    private fun TestScope.api(offline: OfflineLayer? = layer(), token: String = "tok"): AuthenticatedApi {
        val engine = MockEngine { respond(listed, status) }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", token)) }
        return AuthenticatedApi(ApiClient(engine), storage, offline = offline) {}
    }

    private suspend fun AuthenticatedApi.on() = enabledAppModules.first()

    @Test fun `no app module counts as on before a list is loaded`() = runTest {
        assertEquals(emptySet(), api().on())
    }

    @Test fun `the list a read loaded names the app modules that are on and a later read follows it`() = runTest {
        val api = api()
        api.loadedAppModules.refresh()
        assertEquals(setOf(AppModuleKey.TRANSCRIPTS), api.on())

        listed = TRANSCRIPTS_OFF
        api.loadedAppModules.refresh()
        assertEquals(setOf(AppModuleKey.BOOKS), api.on())

        listed = TRANSCRIPTS_ON
        api.loadedAppModules.refresh()
        assertEquals(setOf(AppModuleKey.TRANSCRIPTS), api.on())
    }

    @Test fun `Finance is on by its own entry whichever app modules are on and a list without it leaves it out`() =
        runTest {
            val api = api()
            listOf(
                listOf("transcripts" to true, "finance" to false) to setOf(AppModuleKey.TRANSCRIPTS),
                listOf("transcripts" to false, "finance" to true) to setOf(AppModuleKey.FINANCE),
                listOf("transcripts" to true, "finance" to true) to
                    setOf(AppModuleKey.TRANSCRIPTS, AppModuleKey.FINANCE),
                listOf("transcripts" to true) to setOf(AppModuleKey.TRANSCRIPTS),
            ).forEach { (modules, on) ->
                listed = modules.joinToString(prefix = """{"modules":[""", postfix = "]}") { (key, enabled) ->
                    """{"key":"$key","enabled":$enabled}"""
                }
                api.loadedAppModules.refresh()
                assertEquals(on, api.on(), listed)
            }
        }

    @Test fun `a list that is read again unchanged reports nothing new`() = runTest {
        val api = api()
        val reported = mutableListOf<Set<AppModuleKey>>()
        backgroundScope.launch { api.enabledAppModules.collect { reported += it } }
        api.loadedAppModules.refresh()
        runCurrent()
        api.loadedAppModules.refresh()
        api.loadedAppModules.refresh()
        runCurrent()
        assertEquals(listOf(emptySet(), setOf(AppModuleKey.TRANSCRIPTS)), reported)
    }

    @Test fun `the frame of a switch reports the list read after it`() = runTest {
        val api = api()
        api.loadedAppModules.refresh()
        listed = TRANSCRIPTS_OFF

        api.loadedAppModules.switchedByFrame()

        assertEquals(setOf(AppModuleKey.BOOKS), api.on())
    }

    @Test fun `a read that fails keeps reporting the list that was loaded and is to be read again`() = runTest {
        val api = api()
        api.loadedAppModules.refresh()
        assertFalse(api.loadedAppModules.needsRead())

        listed = TRANSCRIPTS_OFF
        status = HttpStatusCode.InternalServerError
        api.loadedAppModules.refresh()
        assertEquals(setOf(AppModuleKey.TRANSCRIPTS), api.on())
        assertTrue(api.loadedAppModules.needsRead())

        status = HttpStatusCode.OK
        api.loadedAppModules.refresh()
        assertEquals(setOf(AppModuleKey.BOOKS), api.on())
        assertFalse(api.loadedAppModules.needsRead())
    }

    @Test fun `a frame whose read failed leaves the list to be read again until a read succeeds`() = runTest {
        val api = api()
        api.loadedAppModules.refresh()
        listed = TRANSCRIPTS_OFF
        status = HttpStatusCode.InternalServerError

        api.loadedAppModules.switchedByFrame()
        assertEquals(setOf(AppModuleKey.TRANSCRIPTS), api.on())
        assertTrue(api.loadedAppModules.needsRead())

        status = HttpStatusCode.OK
        api.loadedAppModules.refresh()
        assertEquals(setOf(AppModuleKey.BOOKS), api.on())
        assertFalse(api.loadedAppModules.needsRead())
    }

    @Test fun `a window that has read no list needs one whether or not it has an offline layer`() = runTest {
        for (offline in listOf(layer(), null)) {
            status = HttpStatusCode.InternalServerError
            val api = api(offline)
            api.loadedAppModules.refresh()
            assertTrue(api.loadedAppModules.needsRead(), "offline layer: ${offline != null}")
            assertEquals(emptySet(), api.on())

            status = HttpStatusCode.OK
            api.loadedAppModules.refresh()
            assertFalse(api.loadedAppModules.needsRead(), "offline layer: ${offline != null}")
            assertEquals(setOf(AppModuleKey.TRANSCRIPTS), api.on())
        }
    }

    @Test fun `a list of another account is not the one reported`() = runTest {
        val shared = layer()
        val first = api(shared)
        val other = api(shared, token = "other")
        first.loadedAppModules.refresh()

        assertEquals(setOf(AppModuleKey.TRANSCRIPTS), first.on())
        assertEquals(emptySet(), other.on())
    }
}
