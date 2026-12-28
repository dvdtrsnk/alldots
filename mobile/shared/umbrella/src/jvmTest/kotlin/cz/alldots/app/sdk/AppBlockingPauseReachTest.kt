package cz.alldots.app.sdk

import com.sun.net.httpserver.HttpServer
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.data.ApiClient
import cz.alldots.app.data.AuthenticatedApi
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import java.net.InetAddress
import java.net.InetSocketAddress
import kotlin.test.Test
import kotlin.test.assertEquals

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
