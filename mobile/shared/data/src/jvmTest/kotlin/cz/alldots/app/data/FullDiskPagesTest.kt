package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** Holds a text it took without an answer, and takes the next save against its version. */
private class TakenPage : QueueSender {
    var text = "Plan milk"

    override fun account(): String = accountKey(QUEUE_SESSION)

    override fun session() = QUEUE_SESSION

    override suspend fun upload(account: String, path: String, body: RawBody): ApiResponse = error("No upload")

    override suspend fun send(account: String, request: ApiRequest): ApiResponse = when {
        request.method == HttpMethod.Get -> ApiResponse.Success(200, text, "\"2\"")
        "If-Match" to "\"2\"" !in request.extraHeaders -> failure(409, FailureKind.REJECTED)
        else -> ApiResponse.Success(200, "{}", "\"3\"").also { text = request.body.orEmpty() }
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class FullDiskPagesTest : QueueReplayFixture() {
    @Test fun `a page whose file cannot be replaced any more is merged and saved all the same`() = runTest {
        val server = TakenPage()
        val layer = layer()
        layer.writes.attach(server)
        val typed = KeptPage("p1", "Plan", "\"1\"", "Plan milk and eggs", unanswered = "Plan milk")
        layer.store.pages.keep(account, typed)
        val pages = File("${layer.store.root}/$account/pages")
        assertTrue(pages.setWritable(false))
        try {
            layer.pages.writeWaiting()
        } finally {
            pages.setWritable(true)
        }

        assertEquals("Plan milk and eggs", server.text)
    }

    @Test fun `a text that reached no file is not told as kept when the item moves during its save`() = runTest {
        val answers = mapOf(
            "no answer" to UNANSWERED,
            "a refused version" to ApiResponse.Failure(FailureKind.REJECTED, 409, null, MovedTo(SPACE_A)),
        )
        val both = listOf(false, true)
        val rows = answers.keys.flatMap { name -> both.flatMap { copy -> both.map { Triple(name, copy, it) } } }
        val expected = RepositoryResult.Failure(FailureKind.UNAVAILABLE) to "Plan milk"

        val results = rows.associateWith { (name, hasCopyThere, isUnanswered) ->
            writtenOnAFullDisk(answers.getValue(name), hasCopyThere, isUnanswered)
        }

        assertEquals(rows.associateWith { expected }, results)
    }

    /** What the writer of a longer text is told, and the text the device holds then, with its page moving meanwhile. */
    private suspend fun TestScope.writtenOnAFullDisk(
        answer: ApiResponse,
        hasCopyThere: Boolean,
        isUnanswered: Boolean,
    ): Pair<RepositoryResult<PageWrite>, String?> {
        val layer = layer()
        layer.writes.attach(MovingPage(layer, answer))
        // What starts with the sender has nothing to send yet.
        runCurrent()
        if (hasCopyThere) layer.store.pages.keep(account, KeptPage("p1", "Plan", "\"0\"", null, SPACE_A))
        val typed = KeptPage("p1", "Plan", "\"1\"", "Plan milk", unanswered = "Plan milk".takeIf { isUnanswered })
        layer.store.pages.keep(account, typed)
        val pages = File("${layer.store.root}/$account/pages")
        assertTrue(pages.setWritable(false))
        val written = try {
            layer.pages.write("p1", "Plan milk and eggs", "\"1\"", "Plan milk", null)
        } finally {
            pages.setWritable(true)
        }
        val held = layer.store.pages.gathered(account, "p1", null).page?.local
        layer.store.clear()
        return written to held
    }

    @Test fun `a text that a full disk keeps from moving waits where it is`() = runTest {
        val results = listOf(false, true).associateWith { isUnanswered ->
            val layer = layer()
            val pages = File("${layer.store.root}/$account/pages")
            val moved = ApiResponse.Failure(FailureKind.REJECTED, 409, null, MovedTo(SPACE_A))
            val server = MovingPage(layer, moved) { pages.setWritable(false) }
            layer.writes.attach(server)
            runCurrent()
            layer.store.pages.keep(account, KeptPage("p1", "Plan", "\"0\"", null, SPACE_A))
            val typed = KeptPage("p1", "Plan", "\"1\"", "Plan milk", unanswered = "Plan milk".takeIf { isUnanswered })
            layer.store.pages.keep(account, typed)
            val written = try {
                layer.pages.write("p1", "Plan milk and eggs", "\"1\"", "Plan milk", null)
            } finally {
                pages.setWritable(true)
            }
            val held = layer.store.pages.gathered(account, "p1", null).page?.local
            layer.store.clear()
            Triple(written, server.spaces.toList(), held)
        }

        val kept: RepositoryResult<PageWrite> = RepositoryResult.Content(PageWrite.Kept)
        val expected = Triple(kept, listOf<String?>(null), "Plan milk and eggs")
        assertEquals(mapOf(false to expected, true to expected), results)
    }
}

/** The item p1 moves to a space, which the device learns while the first request of its page is under way. */
private class MovingPage(
    private val layer: OfflineLayer,
    private val answer: ApiResponse,
    private val beforeTheMove: () -> Unit = {},
) : QueueSender {
    /** The tenant each request went to. */
    val spaces = mutableListOf<String?>()

    override fun account(): String = accountKey(QUEUE_SESSION)

    override fun session() = QUEUE_SESSION

    override suspend fun upload(account: String, path: String, body: RawBody): ApiResponse = error("No upload")

    override suspend fun send(account: String, request: ApiRequest): ApiResponse {
        spaces += request.space
        beforeTheMove()
        if (layer.store.moves.moved("p1", null, SPACE_A)) layer.itemMoved(account, "p1", null, SPACE_A)
        return if (request.method == HttpMethod.Get) ApiResponse.Success(200, "Plan", "\"1\"") else answer
    }
}
