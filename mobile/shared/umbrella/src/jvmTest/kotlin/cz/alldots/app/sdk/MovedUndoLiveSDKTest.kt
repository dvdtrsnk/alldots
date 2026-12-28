package cz.alldots.app.sdk

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.NoteEditorAction
import cz.alldots.app.presentation.NoteEditorPhase
import cz.alldots.app.presentation.NoteEditorRun
import cz.alldots.app.presentation.NoteEditorSource
import cz.alldots.app.presentation.TasksAction
import cz.alldots.app.presentation.TasksPhase
import cz.alldots.app.presentation.TasksStart
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.request.receiveText
import io.ktor.server.response.header
import io.ktor.server.response.respondText
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.net.ServerSocket
import java.nio.file.Files
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals

private const val SPACE = "cccccccc-3333-4333-8333-cccccccccccc"
private const val EDITED = "10000000-0000-4000-8000-000000000001"
private const val DELETED = "10000000-0000-4000-8000-000000000002"
private const val MOVED = "10000000-0000-4000-8000-000000000003"
private const val PAGE = "10000000-0000-4000-8000-000000000004"
private const val PROJECT = "10000000-0000-4000-8000-000000000005"
private const val MADE = "10000000-0000-4000-8000-000000000006"
private const val WAIT_MILLIS = 12_000L
private val SPACE_PATH = Regex("^/api/spaces/$SPACE(/api/.*)$")
private val ITEM = Regex("^/api/(?:items|tasks)/([0-9a-f-]+)(/.*)?$")
private val QUERY = Regex("^/api/databases/db-(tasks|projects|pages)-\\w+/query$")
private val NAME = Regex(""""name":"([^"]*)"""")
private val TARGET = Regex("[0-9a-f]{8}-[0-9a-f-]{27}")
private val SENT_TARGET = Regex(""""targetItemId":"([^"]+)"""")

private class Row(val database: String, var name: String, var project: String? = null, var gone: Boolean = false)

/**
 * A server whose every item is in one tenant at a time, personal or the space, and each tenant has database ids of its
 * own. A read of an item in the other tenant is answered `410`, a write follows the item and says so in the header.
 */
@Suppress("CyclomaticComplexMethod") // A fake server: one branch per route.
private class MovingServer(@Volatile var sharedIn: String?) {
    val rows = ConcurrentHashMap(
        mapOf(
            EDITED to Row("tasks", "Plan"),
            DELETED to Row("tasks", "Old"),
            MOVED to Row("tasks", "Carry"),
            PAGE to Row("pages", "Notes"),
            PROJECT to Row("projects", "Cottage"),
        ),
    )

    @Volatile var page = "Base"

    @Volatile private var pageVersion = 1
    /** The writes the server has no route for. */
    val unknown = CopyOnWriteArrayList<String>()
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing { route("{...}") { handle { call.answer() } } }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)

    private fun suffix(tenant: String?) = if (tenant == null) "own" else "shared"

    private fun json(id: String, tenant: String?): String {
        val row = rows.getValue(id)
        val project = row.project?.let { """"project":[{"id":"$it","name":"Cottage"}]""" }.orEmpty()
        return """{"id":"$id","databaseId":"db-${row.database}-${suffix(tenant)}","version":"1",""" +
            """"properties":{"name":"${row.name}","status":"notDone","date":"2026-12-10"},""" +
            """"relations":{$project},"links":{}}"""
    }

    private fun databases(tenant: String?): String =
        listOf("tasks", "projects", "pages").joinToString(",") { key ->
            """{"databaseId":"db-$key-${suffix(tenant)}","id":"db-$key-${suffix(tenant)}","key":"$key",""" +
                """"name":"$key","properties":[{"id":"p-$key","key":"name","type":"text","name":"Name"}]}"""
        }

    private suspend fun ApplicationCall.answer() {
        val method = request.httpMethod
        val body = if (method == HttpMethod.Get) "" else receiveText()
        val match = SPACE_PATH.matchEntire(request.path())
        val asked = SPACE.takeIf { match != null }
        val path = match?.groupValues?.get(1) ?: request.path()
        val item = ITEM.matchEntire(path)
        val tenant = sharedIn
        if (item != null && method != HttpMethod.Get && asked != tenant) {
            response.header("X-Alldots-Space", tenant ?: "personal")
        }
        val query = QUERY.matchEntire(path)
        val name = NAME.find(body)?.groupValues?.get(1)
        val target = TARGET.find(body)?.value
        when {
            path == "/api/spaces" -> json(
                tenant?.let {
                    """{"spaces":[{"id":"$it","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
                        """"project":{"id":"$PROJECT","name":"Cottage"}}]}"""
                } ?: """{"spaces":[]}""",
            )
            // As a server without the route: the reads a batch would hold then go out alone.
            path == "/api/batch-read" -> missing()
            path == "/api/databases" -> json("""{"databases":[${databases(asked)}]}""")
            path == "/api/schema" ->
                json("""{"tenant":{"timezone":"UTC","today":"2026-12-10"},"databases":[${databases(asked)}]}""")
            query != null -> {
                val listed = rows.filter { asked == tenant && it.value.database == query.groupValues[1] }
                    .filterValues { !it.gone }.keys.sorted().joinToString(",") { json(it, asked) }
                json("""{"items":[$listed],"nextCursor":null}""")
            }
            path == "/api/databases/db-tasks-${suffix(asked)}/items" && name != null -> {
                rows[MADE] = Row("tasks", name)
                json(json(MADE, asked), HttpStatusCode.Created)
            }
            path == "/api/trash/restore" && target != null -> {
                rows.getValue(target).gone = false
                json("""{"results":[{"id":"$target","status":"restored"}]}""")
            }
            item != null -> item(method, asked, item.groupValues[1], item.groupValues[2], body)
            else -> {
                println("MISS $method $path $asked")
                if (method != HttpMethod.Get) unknown += "${method.value} $path $body"
                missing()
            }
        }
    }

    private suspend fun ApplicationCall.item(
        method: HttpMethod,
        asked: String?,
        id: String,
        rest: String,
        body: String,
    ) {
        val row = rows[id]?.takeUnless { it.gone } ?: return missing()
        val tenant = sharedIn
        when {
            method == HttpMethod.Get && asked != tenant -> json(
                """{"error":{"code":"item_moved","details":{"itemId":"$id",""" +
                    """"spaceId":${tenant?.let { "\"$it\"" }}}}}""",
                HttpStatusCode.Gone,
            )
            method == HttpMethod.Get && rest == "/page" -> json("""{"title":"Notes","blocks":[]}""")
            rest == "/page.md" -> {
                if (method == HttpMethod.Put) {
                    page = body
                    pageVersion += 1
                }
                response.header(HttpHeaders.ETag, "\"$pageVersion\"")
                respondText(if (method == HttpMethod.Put) "{}" else page, ContentType.Application.Json)
            }
            method == HttpMethod.Get && rest.isEmpty() -> json(json(id, tenant))
            method == HttpMethod.Patch && rest.isEmpty() -> {
                NAME.find(body)?.let { row.name = it.groupValues[1] }
                if ("\"project\"" in body) row.project = TARGET.find(body.substringAfter("\"project\""))?.value
                json(json(id, tenant))
            }
            method == HttpMethod.Put && rest == "/relations/project" -> {
                row.project = SENT_TARGET.find(body)?.groupValues?.get(1)
                json("{}")
            }
            method == HttpMethod.Delete && rest.isEmpty() -> {
                row.gone = true
                json("{}")
            }
            else -> {
                if (method != HttpMethod.Get) unknown += "${method.value} $id$rest $body"
                missing()
            }
        }
    }

    private suspend fun ApplicationCall.missing() =
        json("""{"error":{"code":"not_found","message":"No"}}""", HttpStatusCode.NotFound)

    private suspend fun ApplicationCall.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respondText(body, ContentType.Application.Json, status)
}

/** Undo and redo of what was done before a project moved, over a real server and the real queue. */
@OptIn(ExperimentalCoroutinesApi::class)
class MovedUndoLiveSDKTest {
    private val directory = Files.createTempDirectory("moved-undo").toFile()
    private val closers = mutableListOf<() -> Unit>()
    private var server: MovingServer? = null

    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        closers.forEach { it() }
        Dispatchers.resetMain()
        server?.stop()
        directory.deleteRecursively()
    }

    private suspend fun until(what: () -> String, condition: () -> Boolean) {
        val met = runCatching { withTimeout(WAIT_MILLIS) { while (!condition()) delay(10) } }
        check(met.isSuccess) { "never: ${what()}" }
    }

    private fun MovingServer.seen(): List<Any?> = listOf(
        rows.getValue(EDITED).name,
        rows.getValue(DELETED).gone,
        rows.getValue(MOVED).project,
        rows[MADE]?.gone ?: true,
        page.trim(),
    )

    @Test fun `what was done is undone and redone after the project was shared`() = undoneAndRedone(from = null)

    @Test fun `what was done is undone and redone after the sharing ended`() = undoneAndRedone(from = SPACE)

    private fun undoneAndRedone(from: String?) = runBlocking<Unit> {
        val server = MovingServer(from).also { server = it }
        val sdk = HomeSDK(
            sessionStorage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) },
            dataDirectory = directory.path,
        )
        val status = sdk.sync.statusViewModel().also { closers += { it.closeAndJoin() } }
        val content = from?.let(sdk::space)
        val list = sdk.tasksViewModel({ "2026-12-10" }, TasksStart())
        closers += { list.closeAndJoin() }
        val editor = (content?.noteEditor ?: sdk.noteEditor)
            .noteEditorViewModel(NoteEditorSource.Page(PAGE, false)).also { closers += { it.closeAndJoin() } }
        until({
            "list ${list.state.value.phase} ${list.state.value.failure} ${server.unknown}"
        }) { list.state.value.phase == TasksPhase.CONTENT }
        until({ "editor ${server.unknown}" }) { editor.state.value.phase == NoteEditorPhase.CONTENT }
        val stored = CopyOnWriteArrayList<Any>()
        val failed = CopyOnWriteArrayList<FailureKind>()
        val collectors = listOf(
            launch(Dispatchers.Unconfined, CoroutineStart.UNDISPATCHED) { sdk.undo.recorded.collect { stored += it } },
            launch(Dispatchers.Unconfined, CoroutineStart.UNDISPATCHED) { sdk.undo.failed.collect { failed += it } },
        )
        val before = server.seen()

        suspend fun step(number: Int, action: () -> Unit) {
            action()
            until({ "step $number stored, ${server.seen()} ${server.unknown} ${status.state.value}" }) {
                stored.size == number && status.state.value.waiting == 0
            }
        }
        step(1) { list.onAction(TasksAction.Rename(EDITED, "Mine")) }
        step(2) { list.onAction(TasksAction.DeleteTask(DELETED)) }
        step(3) { list.onAction(TasksAction.MoveToProject(MOVED, PROJECT)) }
        step(4) {
            val block = editor.state.value.blocks.first().id
            editor.onAction(NoteEditorAction.SetRuns(block, listOf(NoteEditorRun("Base more"))))
            editor.onAction(NoteEditorAction.Flush)
        }
        step(5) { list.onAction(TasksAction.Add("New", "", "2026-12-10", null, null, false, false)) }
        val after = server.seen()
        assertEquals(listOf("Mine", true, PROJECT, false, "Base more"), after)

        server.sharedIn = if (from == null) SPACE else null

        repeat(5) { sdk.undo.undo() }
        until({ "undone: ${server.seen()} $failed ${server.unknown}" }) { server.seen() == before }
        repeat(5) { sdk.undo.redo() }
        // The creation is redone last and reports its refusal once it is over, so nothing still runs at the teardown.
        until({ "redone: ${server.seen()} $failed ${server.unknown}" }) {
            server.seen() == after && failed.isNotEmpty()
        }

        // The redo of a creation restores the row and still reports a refusal, with or without a move: its step holds
        // the id the device made, and the answer of the restore names the server's.
        assertEquals(listOf(FailureKind.REJECTED), failed)
        assertEquals(emptyList(), server.unknown)
        assertEquals(emptyList(), status.state.value.refused)
        collectors.forEach { it.cancel() }
    }
}
