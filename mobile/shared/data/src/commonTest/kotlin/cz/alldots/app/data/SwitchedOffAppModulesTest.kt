package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpMethod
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

private const val BOOKS_ON = """{"modules":[{"key":"books","enabled":true},{"key":"movies","enabled":true},
    {"key":"recipes","enabled":false}]}"""
private const val BOOKS_OFF = """{"modules":[{"key":"books","enabled":false},{"key":"movies","enabled":true},
    {"key":"recipes","enabled":false}]}"""
private const val APP_MODULES = "/api/app-modules"

/** The app modules a window reports as switched off, which is what the screens of an app module close by. */
@OptIn(ExperimentalCoroutinesApi::class)
class SwitchedOffAppModulesTest {
    private val directory = newTestDirectory()
    private var listed = BOOKS_ON

    private fun TestScope.layer() =
        OfflineLayer(OfflineStore(directory, StandardTestDispatcher(testScheduler)), backgroundScope)

    private fun TestScope.api(offline: OfflineLayer? = layer(), token: String = "tok"): AuthenticatedApi {
        val engine = MockEngine { request ->
            when ("${request.method.value} ${request.url.encodedPath}") {
                "GET $APP_MODULES" -> respond(listed, HttpStatusCode.OK)
                "PATCH $APP_MODULES" -> {
                    listed = BOOKS_OFF
                    respond(listed, HttpStatusCode.OK)
                }
                else -> respond("""{"n":1}""", HttpStatusCode.OK)
            }
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", token)) }
        return AuthenticatedApi(ApiClient(engine), storage, offline = offline) {}
    }

    private suspend fun AuthenticatedApi.off() = switchedOffAppModules.first()

    @Test fun `nothing is switched off before a list is loaded`() = runTest {
        assertEquals(emptySet(), api().off())
    }

    @Test fun `the list a read loaded names the app modules that are off and a later read follows it`() = runTest {
        val api = api()
        api.loadedAppModules.refresh()
        assertEquals(setOf(AppModuleKey.RECIPES), api.off())

        listed = BOOKS_OFF
        api.loadedAppModules.refresh()
        assertEquals(setOf(AppModuleKey.BOOKS, AppModuleKey.RECIPES), api.off())

        listed = BOOKS_ON
        api.loadedAppModules.refresh()
        assertEquals(setOf(AppModuleKey.RECIPES), api.off())
    }

    @Test fun `a list that is read again unchanged reports nothing new`() = runTest {
        val api = api()
        val reported = mutableListOf<Set<AppModuleKey>>()
        backgroundScope.launch { api.switchedOffAppModules.collect { reported += it } }
        api.loadedAppModules.refresh()
        runCurrent()
        api.loadedAppModules.refresh()
        api.loadedAppModules.refresh()
        runCurrent()
        assertEquals(listOf(emptySet(), setOf(AppModuleKey.RECIPES)), reported)
    }

    @Test fun `a switch made by this window is reported before the open screens are told to read again`() = runTest {
        val api = api()
        api.loadedAppModules.refresh()
        val whenTold = mutableListOf<Set<AppModuleKey>>()
        backgroundScope.launch { api.changes.events.collect { whenTold += api.off() } }
        runCurrent()

        api.send(HttpMethod.Patch, APP_MODULES, body = """{"modules":{"books":false}}""")
        runCurrent()

        assertEquals(listOf(setOf(AppModuleKey.BOOKS, AppModuleKey.RECIPES)), whenTold)
    }

    @Test fun `the frame of a switch reports the list read after it`() = runTest {
        val api = api()
        api.loadedAppModules.refresh()
        listed = BOOKS_OFF

        api.loadedAppModules.switchedByFrame()

        assertEquals(setOf(AppModuleKey.BOOKS, AppModuleKey.RECIPES), api.off())
    }

    @Test fun `a list that another window of the process loaded is reported to every window`() = runTest {
        val shared = layer()
        val first = api(shared)
        val second = api(shared)
        first.loadedAppModules.refresh()
        listed = BOOKS_OFF
        second.loadedAppModules.refresh()

        assertEquals(setOf(AppModuleKey.BOOKS, AppModuleKey.RECIPES), first.off())
        assertEquals(setOf(AppModuleKey.BOOKS, AppModuleKey.RECIPES), second.off())
    }

    @Test fun `a list of another account is not the one reported`() = runTest {
        val shared = layer()
        val first = api(shared)
        val other = api(shared, token = "other")
        first.loadedAppModules.refresh()

        assertEquals(setOf(AppModuleKey.RECIPES), first.off())
        assertEquals(emptySet(), other.off())
    }
}
