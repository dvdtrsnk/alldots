package cz.alldots.app.sdk

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.presentation.ItemAction
import cz.alldots.app.presentation.ItemDetailsAction
import cz.alldots.app.presentation.ItemDetailsViewModel
import cz.alldots.app.presentation.ItemPhase
import cz.alldots.app.presentation.ItemViewModel
import cz.alldots.app.presentation.RefusedValueRow
import cz.alldots.app.presentation.ScreenViewModel
import cz.alldots.app.presentation.SyncStatusAction
import cz.alldots.app.presentation.SyncStatusViewModel
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.request.receiveText
import io.ktor.server.response.respondText
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import java.net.ServerSocket
import java.nio.file.Files
import java.util.concurrent.ConcurrentHashMap
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val SHARED_SPACE = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa"
private const val SHARED_TASK = "t1"
private const val SHARED_WAIT_MILLIS = 12_000L
private const val SHARED_SCHEMA = """{"tenant":{"timezone":"UTC","today":"2026-12-10"},"databases":[
    {"databaseId":"db-task","key":"tasks","name":"Tasks","properties":[
      {"id":"p1","key":"name","type":"title","name":"Name","owner":"user","filterable":false,"config":{}},
      {"id":"p2","key":"description","type":"text","name":"D","owner":"user","filterable":false,"config":{}},
      {"id":"p3","key":"place","type":"text","name":"P","owner":"user","filterable":false,"config":{}}]}]}"""

private val SHARED_TEXT = Regex(""""(\w+)":"([^"]*)"""")

/** The server of one task of a space, which refuses a write that names a version the task no longer has. */
private class OneTaskServer {
    /** The properties of the task, all of them texts but its repetition. */
    val values = ConcurrentHashMap(
        mapOf("name" to "Plan", "description" to "Old", "status" to "notDone", "date" to "2026-12-10"),
    )

    @Volatile var preset: String? = null

    @Volatile var version = 1

    /** The next read of the task is answered only after this ran, as a slow connection does. */
    @Volatile var beforeRead: suspend () -> Unit = {}
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing { route("{...}") { handle { call.answer() } } }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)

    fun text(key: String): String? = values[key]

    fun edit(key: String, value: String) {
        values[key] = value
        version += 1
    }

    fun repeats(next: String) {
        preset = next
        version += 1
    }

    private fun item(): String {
        val repetition = preset?.let {
            ""","recurrence":{"preset":"$it","mode":"fixed","rule":{"unit":"$it","interval":1}}"""
        }.orEmpty()
        val texts = values.entries.joinToString(",") { (key, value) -> """"$key":"$value"""" }
        return """{"id":"$SHARED_TASK","databaseId":"db-task","version":"$version",""" +
            """"properties":{$texts$repetition},"relations":{},"links":{}}"""
    }

    private suspend fun ApplicationCall.answer() {
        when (val path = request.path().removePrefix("/api/spaces/$SHARED_SPACE")) {
            "/api/spaces" -> json(
                """{"spaces":[{"id":"$SHARED_SPACE","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
                    """"project":{"id":"root","name":"Root"}}]}""",
            )
            "/api/schema" -> json(SHARED_SCHEMA)
            "/api/items/$SHARED_TASK" -> if (request.httpMethod == HttpMethod.Get) read() else write(path)
            else -> write(path)
        }
    }

    private suspend fun ApplicationCall.read() {
        val wait = beforeRead
        beforeRead = {}
        wait()
        json(item())
    }

    private suspend fun ApplicationCall.write(path: String) {
        val method = request.httpMethod
        val sent = SHARED_TEXT.findAll(receiveText()).associate { it.groupValues[1] to it.groupValues[2] }
        val named = sent["ifVersion"]
        when {
            named != null && named != "$version" ->
                json("""{"error":{"code":"version_conflict","message":"No"}}""", HttpStatusCode.Conflict)
            method == HttpMethod.Patch && path == "/api/items/$SHARED_TASK" -> {
                values += sent - "ifVersion"
                version += 1
                json(item())
            }
            method == HttpMethod.Post && path == "/api/items/$SHARED_TASK/links/place/unlink" -> {
                version += 1
                json(item())
            }
            method == HttpMethod.Put && path == "/api/tasks/$SHARED_TASK/recurrence" -> {
                repeats(sent.getValue("preset"))
                json(item())
            }
            else -> json("""{"error":{"code":"internal","message":"No"}}""", HttpStatusCode.InternalServerError)
        }
    }

    private suspend fun ApplicationCall.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respondText(body, ContentType.Application.Json, status)
}

/** Closes this screen and waits for its cancelled work, which still needs the main dispatcher the test then takes away. */
internal fun ScreenViewModel<*, *, *>.closeAndJoin() {
    val work = viewModelScope.coroutineContext.job
    close()
    runBlocking { withTimeout(SHARED_WAIT_MILLIS) { work.join() } }
}

/**
 * What the screens of a space of a real [HomeSDK], with its queue and its kept answers, do with a change of a task that
 * another member changed meanwhile, and what the person is told.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SpaceConflictLiveSDKTest {
    private val server = OneTaskServer()
    private val directory = Files.createTempDirectory("space-conflict").toFile()
    private val sdk = HomeSDK(
        sessionStorage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) },
        dataDirectory = directory.path,
    )
    private val closers = mutableListOf<() -> Unit>()
    private lateinit var status: SyncStatusViewModel

    @BeforeTest fun open() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
        status = sdk.sync.statusViewModel().also { screen -> closers += { screen.closeAndJoin() } }
    }

    @AfterTest fun tearDown() {
        closers.forEach { it() }
        Dispatchers.resetMain()
        server.stop()
        directory.deleteRecursively()
    }

    private suspend fun until(what: String, condition: () -> Boolean) {
        val met = withTimeoutOrNull(SHARED_WAIT_MILLIS) { while (!condition()) delay(10) } != null
        assertTrue(met, "never: $what; ${server.values} v${server.version} ${status.state.value}")
    }

    private val refused get() = status.state.value.refused.size
    private val waits get() = !status.state.value.known || status.state.value.waiting > 0

    /** Waits until the server holds [value] for [key] and took everything the person changed. */
    private suspend fun written(key: String, value: String) =
        until("$key is $value") { server.text(key) == value && !waits }

    /** Waits until one change is listed as refused and none waits. */
    private suspend fun listed() = until("a change is listed") { refused == 1 && !waits }

    /** Takes back the last change, once its screen took the answer and stored the step. */
    private suspend fun undoLast() {
        withTimeout(SHARED_WAIT_MILLIS) { sdk.undo.recorded.first() }
        sdk.undo.undo()
    }

    private suspend fun sheet(): ItemDetailsViewModel =
        sdk.space(SHARED_SPACE).itemDetailsViewModel(ItemKind.TASK, SHARED_TASK).also { sheet ->
            closers += { sheet.closeAndJoin() }
            until("the sheet shows the task") { sheet.state.value.title == "Plan" }
        }

    private suspend fun page(): ItemViewModel =
        sdk.space(SHARED_SPACE).collections.itemViewModel(SHARED_TASK, "tasks").also { page ->
            closers += { page.closeAndJoin() }
            until("the page shows the task") { page.state.value.phase == ItemPhase.CONTENT }
        }

    @Test fun `a title changed in the sheet does not replace the one another member wrote`() = runBlocking<Unit> {
        val sheet = sheet()
        server.edit("name", "Eva's")

        sheet.onAction(ItemDetailsAction.SetTitle("Mine"))
        listed()

        assertEquals("Eva's", server.text("name"))
        assertEquals(listOf(RefusedValueRow("Name", "Mine", "Eva's")), status.state.value.refused.single().values)

        status.onAction(SyncStatusAction.Retry(status.state.value.refused.single().id))
        written("name", "Mine")
        assertEquals(0, refused)
    }

    @Test fun `a title changed in the sheet is written when another property was changed`() =
        runBlocking<Unit> {
            val sheet = sheet()
            server.edit("description", "Eva's")

            sheet.onAction(ItemDetailsAction.SetTitle("Mine"))
            written("name", "Mine")

            assertEquals("Eva's" to 0, server.text("description") to refused)
        }

    @Test fun `a repetition chosen in the sheet does not replace the one another member set`() =
        runBlocking<Unit> {
            val sheet = sheet()
            server.repeats("weekly")

            sheet.onAction(ItemDetailsAction.SetRepeat(TaskRepeat.DAILY))
            until("the sheet says so") { sheet.state.value.notice != null }
            listed()

            assertEquals("weekly", server.preset)
        }

    @Test fun `the undo of a title in the sheet keeps the one another member wrote since`() = runBlocking<Unit> {
        val sheet = sheet()
        sheet.onAction(ItemDetailsAction.SetTitle("Mine"))
        written("name", "Mine")
        server.edit("name", "Eva's")

        undoLast()
        listed()

        assertEquals("Eva's", server.text("name"))
    }

    @Test fun `the undo of a title in the sheet is written when another property was changed since`() =
        runBlocking<Unit> {
            val sheet = sheet()
            sheet.onAction(ItemDetailsAction.SetTitle("Mine"))
            written("name", "Mine")
            server.edit("description", "Eva's")

            undoLast()
            written("name", "Plan")

            assertEquals("Eva's" to 0, server.text("description") to refused)
        }

    @Test fun `the undo on the page of an item keeps the title another member wrote since`() =
        runBlocking<Unit> {
            val page = page()
            page.onAction(ItemAction.Edit.Rename("Mine"))
            written("name", "Mine")
            server.edit("name", "Eva's")

            undoLast()
            listed()

            assertEquals("Eva's", server.text("name"))
        }

    /**
     * An edit of the description made on the page behind the unlinking of a value, a write the device does not show by
     * itself: the edit waits until the server answered the read after it, and [meanwhile] happens before that.
     */
    private suspend fun waitingEdit(meanwhile: () -> Unit) {
        val page = page()
        val made = CompletableDeferred<Unit>()
        server.beforeRead = {
            made.await()
            meanwhile()
        }
        page.onAction(ItemAction.Edit.Unlink("place"))
        page.onAction(ItemAction.Edit.SetText("description", "My text"))
        made.complete(Unit)
    }

    @Test fun `an edit that waited on the page does not replace what another member wrote meanwhile`() =
        runBlocking<Unit> {
            waitingEdit { server.edit("description", "Eva's") }
            listed()

            assertEquals("Eva's", server.text("description"))
        }

    @Test fun `an edit that waited on the page is written when another property was changed`() =
        runBlocking<Unit> {
            waitingEdit { server.edit("place", "Eva's") }
            written("description", "My text")

            assertEquals("Eva's" to 0, server.text("place") to refused)
        }

    @Test fun `two edits of the same text on the page are both the person's own`() = runBlocking<Unit> {
        val page = page()
        page.onAction(ItemAction.Edit.SetText("description", "One"))
        page.onAction(ItemAction.Edit.SetText("description", "Two"))
        written("description", "Two")

        assertEquals(0, refused)
    }
}
