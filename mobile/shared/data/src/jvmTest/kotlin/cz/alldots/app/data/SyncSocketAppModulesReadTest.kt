package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import io.ktor.http.HttpStatusCode
import io.ktor.websocket.Frame
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull

private val BOOKS_AND_MOVIES = setOf(AppModuleKey.BOOKS, AppModuleKey.MOVIES)
private const val FAILING = """{"error":"internal"}"""

/**
 * What the screens that hide the entry points of an app module follow when the read of the list of the app modules
 * fails after a connect or a frame: the list they had, until the socket has read it again.
 */
internal class SyncSocketAppModulesReadTest : SyncSocketHarness() {

    private suspend fun OfflineWindow.enabledNow() = api.enabledAppModules.first()

    private suspend fun OfflineWindow.waitForTheEnabled(modules: Set<AppModuleKey>) =
        withTimeout(WAIT_MILLIS) { api.enabledAppModules.first { it == modules } }

    private suspend fun waitForReadsOfTheList(count: Int) {
        val reads = server.appModulesReads.get()
        withTimeout(WAIT_MILLIS) { while (server.appModulesReads.get() < reads + count) delay(10L) }
    }

    @Test fun `a frame whose read of the app modules failed is read again until the screens follow the server`() =
        runBlocking<Unit> {
            val window = offlineWindow()
            server.start()
            signIn()
            window.socket.start()
            val session = connection()
            everyTopicRaised()
            assertEquals(BOOKS_AND_MOVIES, window.enabledNow())

            server.switchBooks(false)
            server.appModulesReply = HttpStatusCode.InternalServerError to FAILING
            session.send(Frame.Text(APP_MODULES_FRAME))
            everyTopicRaised()
            // The server goes on failing: the list is read again and the screens keep following the list they had.
            waitForReadsOfTheList(3)
            assertEquals(BOOKS_AND_MOVIES, window.enabledNow())

            server.appModulesReply = null
            window.waitForTheEnabled(setOf(AppModuleKey.MOVIES))
            // The windows are told as for a frame, and nothing is read once the list is.
            everyTopicRaised()
            assertFalse(window.api.loadedAppModules.needsRead())
            val readAt = server.appModulesReads.get()
            assertNull(withTimeoutOrNull(QUIET_MILLIS) { server.connections.receive() })
            assertEquals(readAt, server.appModulesReads.get())
            window.socket.stop()
        }

    @Test fun `a connect whose read of the app modules failed is read again although a list is loaded`() =
        runBlocking<Unit> {
            val window = offlineWindow()
            server.start()
            signIn()
            window.socket.start()
            connection()
            everyTopicRaised()
            assertEquals(BOOKS_AND_MOVIES, window.enabledNow())

            whileTheSocketIsDown {
                server.switchBooks(false)
                server.appModulesReply = HttpStatusCode.InternalServerError to FAILING
            }
            waitForReadsOfTheList(3)
            assertEquals(BOOKS_AND_MOVIES, window.enabledNow())
            assertEquals(0, window.api.appModuleSwitches())

            server.appModulesReply = null
            window.waitForTheEnabled(setOf(AppModuleKey.MOVIES))
            everyTopicRaised()
            assertEquals(1, window.api.appModuleSwitches())
            window.socket.stop()
        }
}
