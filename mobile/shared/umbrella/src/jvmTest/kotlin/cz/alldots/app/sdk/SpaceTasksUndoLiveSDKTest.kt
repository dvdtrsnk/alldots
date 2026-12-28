package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.TasksAction
import cz.alldots.app.presentation.TasksPhase
import cz.alldots.app.presentation.TasksStart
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
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.net.ServerSocket
import java.nio.file.Files
import java.util.concurrent.ConcurrentHashMap
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals

private const val LIST_SPACE = "cccccccc-3333-4333-8333-cccccccccccc"
private const val LIST_WAIT_MILLIS = 12_000L
private const val LIST_DATABASES = """{"databases":[
    {"id":"db-project","key":"projects","name":"Projects"},{"id":"db-task","key":"tasks","name":"Tasks"}]}"""
private val LIST_NAME = Regex(""""name":"([^"]*)"""")
private val LIST_VERSION = Regex(""""ifVersion":"(\d+)"""")

/** The server of three tasks of a shared project, which refuses a write that names a version its task no longer has. */
private class TaskListServer {
    /** The title and the version of each task. */
    val tasks = ConcurrentHashMap((1..3).associate { "t$it" to ("Plan $it" to 1) })
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing { route("{...}") { handle { call.answer() } } }
    }.start(wait = false)

    val titles get() = tasks.toSortedMap().values.map { it.first }

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)

    fun rename(id: String, title: String) {
        tasks.compute(id) { _, task -> title to (task?.second ?: 0) + 1 }
    }

    private fun item(id: String): String {
        val (title, version) = tasks.getValue(id)
        return """{"id":"$id","databaseId":"db-task","version":"$version","properties":{"name":"$title",""" +
            """"status":"notDone","date":"2026-12-10"},"relations":{},"links":{}}"""
    }

    private suspend fun ApplicationCall.answer() {
        val body = if (request.httpMethod == HttpMethod.Get) "" else receiveText()
        val inSpace = request.path().startsWith("/api/spaces/$LIST_SPACE/")
        val path = request.path().removePrefix("/api/spaces/$LIST_SPACE")
        val id = path.removePrefix("/api/items/").takeIf(tasks::containsKey)
        when {
            path == "/api/spaces" -> json(
                """{"spaces":[{"id":"$LIST_SPACE","role":"editor","timezone":"UTC","locale":"en",""" +
                    """"project":{"id":"root","name":"Root"}}]}""",
            )
            path == "/api/shared-projects/places" -> json("""{"places":[]}""")
            path == "/api/databases" -> json(LIST_DATABASES)
            !inSpace && path.endsWith("/query") -> json("""{"items":[],"nextCursor":null}""")
            path == "/api/databases/db-task/query" ->
                json("""{"items":[${tasks.keys.sorted().joinToString(",", transform = ::item)}],"nextCursor":null}""")
            path.endsWith("/query") -> json("""{"items":[],"nextCursor":null}""")
            id != null && request.httpMethod == HttpMethod.Get -> json(item(id))
            id != null && request.httpMethod == HttpMethod.Patch -> {
                val named = LIST_VERSION.find(body)?.groupValues?.get(1)
                if (named != "${tasks.getValue(id).second}") {
                    json("""{"error":{"code":"version_conflict","message":"No"}}""", HttpStatusCode.Conflict)
                } else {
                    LIST_NAME.find(body)?.let { rename(id, it.groupValues[1]) }
                    json(item(id))
                }
            }
            else -> json("""{"error":{"code":"not_found","message":"No"}}""", HttpStatusCode.NotFound)
        }
    }

    private suspend fun ApplicationCall.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respondText(body, ContentType.Application.Json, status)
}

/** What the undo of one gesture does to several tasks of a shared project, over a real server and the real queue. */
@OptIn(ExperimentalCoroutinesApi::class)
class SpaceTasksUndoLiveSDKTest {
    private val server = TaskListServer()
    private val directory = Files.createTempDirectory("space-tasks-undo").toFile()
    private val closers = mutableListOf<() -> Unit>()

    @BeforeTest fun installMain() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @AfterTest fun tearDown() {
        closers.forEach { it() }
        Dispatchers.resetMain()
        server.stop()
        directory.deleteRecursively()
    }

    private suspend fun until(condition: () -> Boolean) =
        withTimeout(LIST_WAIT_MILLIS) { while (!condition()) delay(10) }

    @Test fun `the undo of three tasks takes back the two that no other member changed since`() =
        runBlocking<Unit> {
            val sdk = HomeSDK(
                sessionStorage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) },
                dataDirectory = directory.path,
            )
            val status = sdk.sync.statusViewModel().also { closers += { it.closeAndJoin() } }
            val list = sdk.tasksViewModel({ "2026-12-10" }, TasksStart())
            closers += { list.closeAndJoin() }
            withTimeout(LIST_WAIT_MILLIS) { list.state.first { it.phase == TasksPhase.CONTENT } }

            list.onAction(TasksAction.Batch((1..3).map { TasksAction.Rename("t$it", "Mine $it") }))
            until { server.titles == listOf("Mine 1", "Mine 2", "Mine 3") }
            until { status.state.value.known && status.state.value.waiting == 0 }
            // The list stores the step once it takes the answer of its last write, which the server has before.
            withTimeout(LIST_WAIT_MILLIS) { sdk.undo.recorded.first() }
            server.rename("t2", "Eva's")
            sdk.undo.undo()
            until { server.titles.count { it.startsWith("Plan") } == 2 && status.state.value.refused.isNotEmpty() }
            until { status.state.value.waiting == 0 }

            assertEquals(listOf("Plan 1", "Eva's", "Plan 3"), server.titles)
            assertEquals(1, status.state.value.refused.size)
        }
}
