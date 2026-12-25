package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.NoteEditorSource
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.path
import io.ktor.server.response.respondText
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.net.ServerSocket
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals

private const val ITEM = "10000000-0000-4000-8000-000000000001"
private const val SPACE = "cccccccc-3333-4333-8333-cccccccccccc"
private const val MOVED_BODY =
    """{"error":{"code":"item_moved","details":{"itemId":"$ITEM","spaceId":"$SPACE"}}}"""

/** A read the server answers as moved reaches the flow the apps follow. */
@OptIn(ExperimentalCoroutinesApi::class)
class MovedItemsLiveSDKTest {
    private val port = ServerSocket(0).use { it.localPort }
    private val server = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing {
            route("{...}") {
                handle {
                    val moved = call.request.path().startsWith("/api/items/$ITEM")
                    val status = if (moved) HttpStatusCode.Gone else HttpStatusCode.OK
                    call.respondText(if (moved) MOVED_BODY else "{}", ContentType.Application.Json, status)
                }
            }
        }
    }.start(wait = false)

    @BeforeTest fun installMain() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @AfterTest fun tearDown() {
        Dispatchers.resetMain()
        server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
    }

    @Test fun `a read answered that the item moved reaches the moved items of the window`() = runBlocking<Unit> {
        val sdk = HomeSDK(
            sessionStorage = InMemorySessionStorage().apply {
                save(StoredSession("http://127.0.0.1:$port", "tok"))
            },
        )
        val moved = Channel<MovedItemEvent>(Channel.UNLIMITED)
        val following = launch(Dispatchers.Unconfined, CoroutineStart.UNDISPATCHED) {
            sdk.sync.movedItems.collect { moved.send(it) }
        }

        val editor = sdk.noteEditor.noteEditorViewModel(NoteEditorSource.Page(ITEM, false))

        val event = withTimeout(10_000) { moved.receive() }
        assertEquals(MovedItemEvent(ITEM, from = null, to = SPACE, everything = false), event)
        following.cancel()
        editor.close()
    }
}
