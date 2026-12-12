package cz.alldots.app.sdk

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.AppModuleSwitch
import cz.alldots.app.presentation.AppModulesSettingsAction
import cz.alldots.app.presentation.AppModulesSettingsEffect
import cz.alldots.app.presentation.AppModulesSettingsPhase
import cz.alldots.app.presentation.AppModulesSettingsViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.net.InetAddress
import java.net.InetSocketAddress
import java.util.Collections
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals

private const val WAIT_MILLIS = 10_000L
private const val MODULES = """{"modules":[{"key":"books","enabled":false},{"key":"movies","enabled":true},
    {"key":"recipes","enabled":false}]}"""

/**
 * The answer of a `PATCH`, and what every `GET` answers after it: the recipes were switched on by another device in the
 * meantime.
 */
private const val AFTER_PATCH = """{"modules":[{"key":"books","enabled":true},{"key":"movies","enabled":true},
    {"key":"recipes","enabled":true}]}"""

/** One request the test server received: its method, its path, its `Authorization` header and its body. */
private data class ModulesRequest(val method: String, val path: String, val authorization: String?, val body: String)

/** `GET` and `PATCH /api/app-modules` on the loopback interface; [patchStatus] is what a `PATCH` answers. */
private class AppModulesServer {
    @Volatile var patchStatus = 200
    @Volatile private var held = MODULES
    val received: MutableList<ModulesRequest> = Collections.synchronizedList(mutableListOf())
    private val server = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0).apply {
        createContext("/") { exchange -> answer(exchange) }
        start()
    }
    val url = "http://127.0.0.1:${server.address.port}"

    private fun answer(exchange: HttpExchange) {
        val body = exchange.requestBody.readBytes().decodeToString()
        received += ModulesRequest(
            exchange.requestMethod,
            exchange.requestURI.path,
            exchange.requestHeaders.getFirst("Authorization"),
            body,
        )
        val (code, text) = when {
            exchange.requestURI.path != "/api/app-modules" -> 404 to """{"error":{"code":"notFound"}}"""
            exchange.requestMethod == "GET" -> 200 to held
            patchStatus == 200 -> 200 to AFTER_PATCH.also { held = it }
            else -> patchStatus to """{"error":{"code":"validation_failed"}}"""
        }
        val bytes = text.encodeToByteArray()
        exchange.responseHeaders.add("Content-Type", "application/json")
        exchange.sendResponseHeaders(code, bytes.size.toLong())
        exchange.responseBody.use { it.write(bytes) }
    }

    fun stop() = server.stop(0)
}

/** The app modules settings of the SDK over a real server on the loopback interface. */
@OptIn(ExperimentalCoroutinesApi::class)
class AppModulesSettingsSDKTest {
    private val server = AppModulesServer()
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }
    private val sdk = HomeSDK(sessionStorage = storage)

    @BeforeTest fun installMain() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @AfterTest fun tearDown() {
        Dispatchers.resetMain()
        server.stop()
    }

    private suspend fun AppModulesSettingsViewModel.loaded() = withTimeout(WAIT_MILLIS) {
        state.first { it.phase != AppModulesSettingsPhase.LOADING }
    }

    private fun switches(books: Boolean, movies: Boolean, recipes: Boolean) = listOf(
        AppModuleSwitch(AppModuleKey.BOOKS, books),
        AppModuleSwitch(AppModuleKey.MOVIES, movies),
        AppModuleSwitch(AppModuleKey.RECIPES, recipes),
    )

    @Test fun `the switches are read, a switch is patched and the list is read again after the write`() =
        runBlocking<Unit> {
            val vm = sdk.account.appModulesSettingsViewModel()
            assertEquals(switches(books = false, movies = true, recipes = false), vm.loaded().modules)

            vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.BOOKS, enabled = true))
            assertEquals(true, vm.state.value.modules.first().enabled, "the switch shows its new value at once")
            withTimeout(WAIT_MILLIS) {
                vm.state.first { it.modules == switches(books = true, movies = true, recipes = true) }
            }

            val patch = server.received.single { it.method == "PATCH" }
            assertEquals("/api/app-modules", patch.path)
            assertEquals("Bearer tok", patch.authorization)
            assertEquals("""{"modules":{"books":true}}""", patch.body)
            vm.close()
        }

    @Test fun `a refused switch is taken back and the failure effect says why`() = runBlocking<Unit> {
        server.patchStatus = 400
        val vm = sdk.account.appModulesSettingsViewModel()
        vm.loaded()

        vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.BOOKS, enabled = true))
        val effect = withTimeout(WAIT_MILLIS) { vm.effects.first() }

        assertEquals(AppModulesSettingsEffect.Failed(FailureKind.REJECTED), effect)
        assertEquals(switches(books = false, movies = true, recipes = false), vm.state.value.modules)
        assertEquals("""{"modules":{"books":true}}""", server.received.single { it.method == "PATCH" }.body)
        vm.close()
    }
}
