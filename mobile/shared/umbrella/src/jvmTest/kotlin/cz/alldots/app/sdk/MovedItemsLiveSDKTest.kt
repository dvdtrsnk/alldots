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
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.net.ServerSocket
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals

private const val ITEM = "10000000-0000-4000-8000-000000000001"
private const val SPACE = "cccccccc-3333-4333-8333-cccccccccccc"
private const val SECOND_ITEM = "10000000-0000-4000-8000-000000000002"
private const val SECOND_SPACE = "dddddddd-4444-4444-8444-dddddddddddd"
private const val LINKED_ITEM = "10000000-0000-4000-8000-000000000004"
private const val LINKED_PAGE =
    """{"title":"Beds","blocks":[],"breadcrumbs":[{"itemId":"p1","title":"Home","databaseKey":"projects"},
        {"itemId":"$LINKED_ITEM","title":"Beds","databaseKey":"pages"}]}"""
private const val LISTED_PROJECT = """{"id":"10000000-0000-4000-8000-000000000003","name":"Home"}"""
private const val LISTED =
    """{"spaces":[{"id":"$SPACE","role":"editor","timezone":"UTC","name":"Home","locale":"en",""" +
        """"project":$LISTED_PROJECT}]}"""

private fun movedBody(item: String, space: String) =
    """{"error":{"code":"item_moved","details":{"itemId":"$item","spaceId":"$space"}}}"""

/** A read the server answers as moved reaches the flow the apps follow. */
@OptIn(ExperimentalCoroutinesApi::class)
class MovedItemsLiveSDKTest {
    private val port = ServerSocket(0).use { it.localPort }
    private val dataDirectory = Files.createTempDirectory("alldots-moved-items-live").toFile()
    private val spaces = AtomicReference(LISTED)
    private val server = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing {
            route("{...}") {
                handle {
                    val path = call.request.path()
                    val (status, body) = when {
                        path.startsWith("/api/items/$ITEM") -> HttpStatusCode.Gone to movedBody(ITEM, SPACE)
                        path.startsWith("/api/items/$SECOND_ITEM") ->
                            HttpStatusCode.Gone to movedBody(SECOND_ITEM, SECOND_SPACE)
                        path == "/api/items/$LINKED_ITEM/page" -> HttpStatusCode.Gone to movedBody(LINKED_ITEM, SPACE)
                        path == "/api/spaces/$SPACE/api/items/$LINKED_ITEM/page" -> HttpStatusCode.OK to LINKED_PAGE
                        path == "/api/spaces" -> HttpStatusCode.OK to spaces.get()
                        // The project of a space that is not listed any more is gone for good.
                        path.startsWith("/api/spaces/$SPACE/api/items/") -> HttpStatusCode.NotFound to "{}"
                        else -> HttpStatusCode.OK to "{}"
                    }
                    call.respondText(body, ContentType.Application.Json, status)
                }
            }
        }
    }.start(wait = false)

    @BeforeTest fun installMain() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @AfterTest fun tearDown() {
        Dispatchers.resetMain()
        server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
        dataDirectory.deleteRecursively()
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
        editor.closeAndJoin()
    }

    @Test fun `the way to a linked subpage is read in the project that holds it`() = runBlocking<Unit> {
        val sdk = HomeSDK(
            sessionStorage = InMemorySessionStorage().apply {
                save(StoredSession("http://127.0.0.1:$port", "tok"))
            },
        )

        val path = withTimeout(10_000) { sdk.noteEditor.pagePath(LINKED_ITEM) }

        assertEquals(listOf("p1", LINKED_ITEM), path?.map { it.itemId })
    }

    @Test fun `the name of a lost project is known when the loss is told`() = runBlocking<Unit> {
        val sdk = HomeSDK(
            sessionStorage = InMemorySessionStorage().apply {
                save(StoredSession("http://127.0.0.1:$port", "tok"))
            },
            dataDirectory = dataDirectory.path,
        )
        val gone = Channel<Pair<String, String?>>(Channel.UNLIMITED)
        val following = launch(Dispatchers.Unconfined, CoroutineStart.UNDISPATCHED) {
            sdk.sync.goneSpaces.collect { gone.send(it to sdk.sync.goneProjectName(it)) }
        }

        // The first item that moved has the list read, which names the project of its space.
        val first = sdk.noteEditor.noteEditorViewModel(NoteEditorSource.Page(ITEM, false))
        val kept = { dataDirectory.walk().any { it.name == "spaces.json" && "Home" in it.readText() } }
        withTimeout(10_000) { while (!kept()) delay(20) }
        spaces.set("""{"spaces":[]}""")
        val second = sdk.noteEditor.noteEditorViewModel(NoteEditorSource.Page(SECOND_ITEM, false))

        assertEquals(SPACE to "Home", withTimeout(10_000) { gone.receive() })
        following.cancel()
        first.closeAndJoin()
        second.closeAndJoin()
    }
}
