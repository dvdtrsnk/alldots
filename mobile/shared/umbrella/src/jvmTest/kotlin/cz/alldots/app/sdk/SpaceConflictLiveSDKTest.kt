package cz.alldots.app.sdk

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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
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
        val method = request.httpMethod
        val body = if (method == HttpMethod.Get) "" else receiveText()
        val sent = SHARED_TEXT.findAll(body).associate { it.groupValues[1] to it.groupValues[2] }
        val named = sent["ifVersion"]
        val path = request.path().removePrefix("/api/spaces/$SHARED_SPACE")
        val writes = method != HttpMethod.Get && path.endsWith("/recurrence") || method == HttpMethod.Patch
        when {
            path == "/api/spaces" -> json(
                """{"spaces":[{"id":"$SHARED_SPACE","role":"editor","timezone":"UTC","name":"S","locale":"en"}]}""",
            )
            path == "/api/schema" -> json(SHARED_SCHEMA)
            writes && named != null && named != "$version" ->
                json("""{"error":{"code":"version_conflict","message":"No"}}""", HttpStatusCode.Conflict)
            method == HttpMethod.Get && path == "/api/items/$SHARED_TASK" -> {
                val wait = beforeRead
                beforeRead = {}
                wait()
                json(item())
            }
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
        status = sdk.sync.statusViewModel().also { closers += it::close }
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

    private suspend fun sent() {
        delay(300)
        until("nothing waits") { status.state.value.known && status.state.value.waiting == 0 }
    }

    private suspend fun sheet(): ItemDetailsViewModel =
        sdk.space(SHARED_SPACE).itemDetailsViewModel(ItemKind.TASK, SHARED_TASK).also { sheet ->
            closers += sheet::close
            until("the sheet shows the task") { sheet.state.value.title == "Plan" }
        }

    private suspend fun page(): ItemViewModel =
        sdk.space(SHARED_SPACE).collections.itemViewModel(SHARED_TASK, "tasks").also { page ->
            closers += page::close
            until("the page shows the task") { page.state.value.phase == ItemPhase.CONTENT }
        }

    private val refused get() = status.state.value.refused.size

    @Test fun `a title changed in the sheet does not replace the one another member wrote`() = runBlocking<Unit> {
        val sheet = sheet()
        server.edit("name", "Eva's")

        sheet.onAction(ItemDetailsAction.SetTitle("Mine"))
        sent()

        assertEquals("Eva's" to 1, server.text("name") to refused)
        assertEquals(listOf(RefusedValueRow("Name", "Mine", "Eva's")), status.state.value.refused.single().values)

        status.onAction(SyncStatusAction.Retry(status.state.value.refused.single().id))
        until("mine is written after all") { server.text("name") == "Mine" }
        sent()
        assertEquals(0, refused)
    }

    @Test fun `a title changed in the sheet is written when another property was changed`() =
        runBlocking<Unit> {
            val sheet = sheet()
            server.edit("description", "Eva's")

            sheet.onAction(ItemDetailsAction.SetTitle("Mine"))
            sent()

            assertEquals(listOf("Mine", "Eva's"), listOf(server.text("name"), server.text("description")))
            assertEquals(0, refused)
        }

    @Test fun `a repetition chosen in the sheet does not replace the one another member set`() =
        runBlocking<Unit> {
            val sheet = sheet()
            server.repeats("weekly")

            sheet.onAction(ItemDetailsAction.SetRepeat(TaskRepeat.DAILY))
            sent()
            until("the sheet says so") { sheet.state.value.notice != null }

            assertEquals("weekly", server.preset)
        }

    @Test fun `the undo of a title in the sheet keeps the one another member wrote since`() = runBlocking<Unit> {
        val sheet = sheet()
        sheet.onAction(ItemDetailsAction.SetTitle("Mine"))
        until("mine is written") { server.text("name") == "Mine" }
        sent()
        server.edit("name", "Eva's")

        sdk.undo.undo()
        sent()

        assertEquals("Eva's" to 1, server.text("name") to refused)
    }

    @Test fun `the undo of a title in the sheet is written when another property was changed since`() =
        runBlocking<Unit> {
            val sheet = sheet()
            sheet.onAction(ItemDetailsAction.SetTitle("Mine"))
            until("mine is written") { server.text("name") == "Mine" }
            sent()
            server.edit("description", "Eva's")

            sdk.undo.undo()
            until("the undo is written") { server.text("name") == "Plan" }
            sent()

            assertEquals("Eva's" to 0, server.text("description") to refused)
        }

    @Test fun `the undo on the page of an item keeps the title another member wrote since`() =
        runBlocking<Unit> {
            val page = page()
            page.onAction(ItemAction.Edit.Rename("Mine"))
            until("mine is written") { server.text("name") == "Mine" }
            sent()
            server.edit("name", "Eva's")

            sdk.undo.undo()
            sent()

            assertEquals("Eva's" to 1, server.text("name") to refused)
        }

    /**
     * An edit of the description made on the page behind the unlinking of a value, a write the device does not show by
     * itself: the edit waits until the server answered the read after it, and [meanwhile] happens before that.
     */
    private suspend fun waitingEdit(meanwhile: () -> Unit) {
        val page = page()
        server.beforeRead = {
            delay(300)
            meanwhile()
        }
        page.onAction(ItemAction.Edit.Unlink("place"))
        page.onAction(ItemAction.Edit.SetText("description", "My text"))
        until("the page is settled") { !page.state.value.saving }
        sent()
    }

    @Test fun `an edit that waited on the page does not replace what another member wrote meanwhile`() =
        runBlocking<Unit> {
            waitingEdit { server.edit("description", "Eva's") }

            assertEquals("Eva's" to 1, server.text("description") to refused)
        }

    @Test fun `an edit that waited on the page is written when another property was changed`() =
        runBlocking<Unit> {
            waitingEdit { server.edit("place", "Eva's") }

            assertEquals("My text" to 0, server.text("description") to refused)
        }

    @Test fun `two edits of the same text on the page are both the person's own`() = runBlocking<Unit> {
        val page = page()
        page.onAction(ItemAction.Edit.SetText("description", "One"))
        page.onAction(ItemAction.Edit.SetText("description", "Two"))
        until("the second is written") { server.text("description") == "Two" }
        sent()

        assertEquals(0, refused)
    }
}
