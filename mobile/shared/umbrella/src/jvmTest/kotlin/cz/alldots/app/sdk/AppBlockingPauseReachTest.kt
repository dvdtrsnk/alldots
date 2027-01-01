package cz.alldots.app.sdk

import com.sun.net.httpserver.HttpServer
import cz.alldots.app.core.AppPlatform
import cz.alldots.app.core.DeviceInfo
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.data.ApiClient
import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.HttpAuthRepository
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import java.net.InetAddress
import java.net.InetSocketAddress
import kotlin.test.Test
import kotlin.test.assertEquals

private val DEVICE = DeviceInfo(AppPlatform.IOS, "00000000-0000-4000-8000-000000000000", "Device", "iphone", "0", "0")

/** Whether the pause before an app is on when the server answers as it does while the phone is offline or refuses. */
class AppBlockingPauseReachTest {

    private fun sdk(server: HttpServer?, port: Int = server?.address?.port ?: 1): AppBlockingSDK {
        val storage = InMemorySessionStorage().apply { save(StoredSession("http://127.0.0.1:$port", "tok")) }
        return AppBlockingSDK(AuthenticatedApi(ApiClient(), storage) {})
    }

    private fun serverAnswering(status: Int, body: String): HttpServer =
        HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0).apply {
            createContext("/") { exchange ->
                val bytes = body.toByteArray()
                exchange.sendResponseHeaders(status, bytes.size.toLong())
                exchange.responseBody.use { it.write(bytes) }
            }
            start()
        }

    private fun answered(status: Int, body: String): Boolean {
        val server = serverAnswering(status, body)
        return try {
            var enabled = false
            runBlocking { enabled = sdk(server).isEnabled() }
            enabled
        } finally {
            server.stop(0)
        }
    }

    @Test fun `a server that cannot be reached leaves the module on, so an offline phone is still paused`() =
        runTest {
            val closed = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0)
            val port = closed.address.port
            closed.stop(0)
            assertEquals(true, sdk(null, port).isEnabled())
        }

    @Test fun `a 401 in the pauses' SDK leaves the session to the next refusal in a window`() = runBlocking {
        val server = serverAnswering(401, "{}")
        try {
            val stored = StoredSession("http://127.0.0.1:${server.address.port}", "tok")
            val storage = InMemorySessionStorage().apply { save(stored) }
            var cleared = 0
            val window = HttpAuthRepository(ApiClient(), storage, DEVICE, sessionEnded = { cleared += 1 })

            assertEquals(false, HomeSDK(storage, endsRefusedSession = false).appBlocking.isEnabled())
            assertEquals(stored, storage.load())
            assertEquals(0, cleared)

            repeat(2) { AppBlockingSDK(window.api).isEnabled() }
            assertEquals(null, storage.load())
            assertEquals(1, cleared)
        } finally {
            server.stop(0)
        }
    }

    @Test fun `the table of what the server answers decides whether the module is on`() {
        val modulesOn = """{"modules":[{"key":"appBlocking","enabled":true}]}"""
        val modulesOff = """{"modules":[{"key":"appBlocking","enabled":false}]}"""
        val cases = listOf(
            Triple("a server error", 500 to "{}", true),
            Triple("a refused session", 401 to "{}", false),
            Triple("the module on", 200 to modulesOn, true),
            Triple("the module off", 200 to modulesOff, false),
        )
        for ((name, answer, expected) in cases) {
            assertEquals(expected, answered(answer.first, answer.second), name)
        }
    }
}
