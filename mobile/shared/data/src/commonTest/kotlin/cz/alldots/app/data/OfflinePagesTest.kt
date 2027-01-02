package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.TestTimeSource

private val PAGE_SESSION = StoredSession("https://s.example", "tok")
private val NO_PAGE_ANSWER = ApiResponse.Failure(FailureKind.UNAVAILABLE, null)
private const val PLAN = "# Plan\n\nFirst idea"
private const val DAY_PATH = "/api/journal/periods/day/2026-11-23"

/**
 * A server of note pages: each page has Markdown and a version; a `PUT` against another version answers `409`.
 * [down] makes every request go unanswered, [scripted] answers the request of that number (1 for the first) instead,
 * [gone] answers `404` for those items, and [refusing] answers that failure to every `PUT`. A read waits for [gate]
 * while one is set. An ensured diary page is the item `server-day`.
 */
private class PageServer : QueueSender {
    val pages = mutableMapOf<String, String>()
    private val versions = mutableMapOf<String, Int>()

    /** What happens once a `PUT` was written and before its answer arrives. */
    var afterPut: suspend () -> Unit = {}

    /** Answers the next `PUT` that was written in place of its success: the answer that was lost. */
    var losing: ApiResponse.Failure? = null
    val sent = mutableListOf<String>()
    val scripted = mutableMapOf<Int, ApiResponse>()
    val gone = mutableSetOf<String>()
    var down = false
    var refusing: ApiResponse.Failure? = null
    var alwaysStale = false
    var gate: CompletableDeferred<Unit>? = null

    /** A save of a page and the creation of a diary page wait for this while one is set. */
    var putGate: CompletableDeferred<Unit>? = null

    /** Every request that is not about a page's text or a diary page waits for this while one is set. */
    var queueGate: CompletableDeferred<Unit>? = null

    fun put(itemId: String, markdown: String) {
        pages[itemId] = markdown
        versions[itemId] = (versions[itemId] ?: 0) + 1
    }

    fun etag(itemId: String) = "\"v${versions[itemId] ?: 0}\""

    /** The session signed in; every request is recorded with it in [sentBy]. */
    var signedIn: StoredSession? = PAGE_SESSION
    val sentBy = mutableListOf<StoredSession?>()

    override fun account(): String? = signedIn?.let(::accountKey)

    override fun session(): StoredSession? = signedIn

    override suspend fun upload(account: String, path: String, body: RawBody): ApiResponse =
        error("No note page uploads")

    override suspend fun send(account: String, request: ApiRequest): ApiResponse {
        if (account != account()) return ApiResponse.Failure(FailureKind.UNAUTHORIZED, null)
        val itemId = request.path.removePrefix("/api/items/").removeSuffix("/page.md")
        sent += "${request.method.value} $itemId"
        sentBy += signedIn
        val script = scripted[sent.size]
        val refused = refusing
        if (request.method == HttpMethod.Get) gate?.await()
        if (request.method == HttpMethod.Put) putGate?.await()
        return if (request.path.endsWith("/page.md")) page(request, itemId, script, refused) else other(request, script)
    }

    private suspend fun other(request: ApiRequest, script: ApiResponse?): ApiResponse {
        val isDiary = request.path.endsWith("/doc")
        if (!isDiary) queueGate?.await()
        val done = if (isDiary) """{"itemId":"server-day"}""" else "{}"
        return if (down) NO_PAGE_ANSWER else script ?: ApiResponse.Success(200, done)
    }

    private suspend fun page(
        request: ApiRequest,
        itemId: String,
        script: ApiResponse?,
        refused: ApiResponse.Failure?,
    ): ApiResponse =
        when {
            down -> NO_PAGE_ANSWER
            script != null -> script
            itemId in gone -> ApiResponse.Failure(FailureKind.NOT_FOUND, 404)
            request.method == HttpMethod.Get -> ApiResponse.Success(200, pages[itemId].orEmpty(), etag(itemId))
            refused != null -> refused
            alwaysStale || request.extraHeaders.single { it.first == "If-Match" }.second != etag(itemId) ->
                ApiResponse.Failure(FailureKind.REJECTED, 409)
            else -> {
                put(itemId, request.body.orEmpty())
                val saved = ApiResponse.Success(200, "{}", etag(itemId)).also { afterPut() }
                losing?.also { losing = null } ?: saved
            }
        }
}

@Suppress("LargeClass") // The rows of the kept pages share its server and helpers.
@OptIn(ExperimentalCoroutinesApi::class)
class OfflinePagesTest {
    private val directory = newTestDirectory()
    private val server = PageServer().apply { put("p1", PLAN) }
    private var lastId = 0

    private fun TestScope.layer() = OfflineLayer(
        OfflineStore(directory, StandardTestDispatcher(testScheduler)),
        backgroundScope,
        TestTimeSource(),
        QueueClock(now = { "2026-11-23T10:00:00Z" }, random = { 0.0 }, today = { "2026-11-23" }),
        newId = { "made-${++lastId}" },
    ).also { it.writes.attach(server) }

    private fun <T> RepositoryResult<T>.content(): T = assertIs<RepositoryResult.Content<T>>(this).value

    private fun RepositoryResult<*>.failure(): FailureKind = assertIs<RepositoryResult.Failure>(this).kind

    private fun TestScope.told(layer: OfflineLayer): List<String> {
        val told = mutableListOf<String>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler), start = CoroutineStart.UNDISPATCHED) {
            layer.pages.changed.collect { told += it }
        }
        return told
    }

    @Test fun `a page read once is read again from the device while nothing changed`() = runTest {
        val layer = layer()
        assertEquals(PageDocument(PLAN, "\"v1\""), layer.pages.read("p1", null).content())
        assertEquals(PageDocument(PLAN, "\"v1\""), layer.pages.read("p1", null).content())
        assertEquals(listOf("GET p1"), server.sent)
    }

    @Test fun `after a change signal the page is read again and becomes the base`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.put("p1", "# Plan\n\nChanged elsewhere")
        layer.frameArrived()
        assertEquals("# Plan\n\nChanged elsewhere", layer.pages.read("p1", null).content().markdown)
        assertEquals(listOf("GET p1", "GET p1"), server.sent)
    }

    @Test fun `a frame that names a page reads that page again and leaves every other one`() = runTest {
        val layer = layer()
        server.put("p2", "Other")
        layer.pages.read("p1", null)
        layer.pages.read("p2", null)
        server.put("p1", "# Plan\n\nChanged elsewhere")

        layer.frameArrived(SyncFrame.PageChanged("p1").keptChange())

        assertEquals("# Plan\n\nChanged elsewhere", layer.pages.read("p1", null).content().markdown)
        assertEquals("Other", layer.pages.read("p2", null).content().markdown)
        assertEquals(listOf("GET p1", "GET p2", "GET p1"), server.sent)
    }

    @Test fun `without a connection a kept page is read from the device`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        layer.frameArrived()
        server.down = true
        layer.observed(NO_PAGE_ANSWER)
        assertEquals(PLAN, layer.pages.read("p1", null).content().markdown)
        assertEquals(listOf("GET p1"), server.sent)
    }

    @Test fun `a page read from the server that went out before the answers were cleared is answered but not kept`() =
        runTest {
            val layer = layer()
            val gate = CompletableDeferred<Unit>().also { server.gate = it }
            val read = async { layer.pages.read("p1", null) }
            runCurrent()

            layer.store.clearAnswers()
            gate.complete(Unit)

            assertEquals(PLAN, read.await().content().markdown)
            server.down = true
            layer.observed(NO_PAGE_ANSWER)
            assertEquals(FailureKind.UNAVAILABLE, layer.pages.read("p1", null).failure())
        }

    @Test fun `a page read after the answers were cleared is kept again`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        layer.store.clearAnswers()
        server.down = true
        layer.observed(NO_PAGE_ANSWER)
        assertEquals(FailureKind.UNAVAILABLE, layer.pages.read("p1", null).failure())

        server.down = false
        layer.frameArrived()
        assertEquals(PLAN, layer.pages.read("p1", null).content().markdown)
        server.down = true
        layer.observed(NO_PAGE_ANSWER)
        assertEquals(PLAN, layer.pages.read("p1", null).content().markdown)
    }

    @Test fun `a page with text that waits for the server stays when the answers are cleared`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.down = true
        layer.observed(NO_PAGE_ANSWER)
        layer.pages.write("p1", "# Plan\n\nWritten offline", "\"v1\"", PLAN, null)

        layer.store.clearAnswers()

        assertEquals("# Plan\n\nWritten offline", layer.pages.localText("p1", null))
        assertEquals("# Plan\n\nWritten offline", layer.pages.read("p1", null).content().markdown)
    }

    @Test fun `a frame after a request without an answer reads the changed page from the server`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        layer.observed(NO_PAGE_ANSWER)
        server.put("p1", "# Plan\n\nChanged elsewhere")
        layer.frameArrived()
        assertEquals("# Plan\n\nChanged elsewhere", layer.pages.read("p1", null).content().markdown)
        assertEquals(listOf("GET p1", "GET p1"), server.sent)
    }

    @Test fun `a kept page the server cannot answer for is read from the device`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        layer.frameArrived()
        server.scripted[2] = ApiResponse.Failure(FailureKind.UNAVAILABLE, 503)
        assertEquals(PageDocument(PLAN, "\"v1\""), layer.pages.read("p1", null).content())
        assertEquals(listOf("GET p1", "GET p1"), server.sent)
    }

    @Test fun `without a connection a page never read fails as unavailable`() = runTest {
        val layer = layer()
        server.down = true
        assertEquals(FailureKind.UNAVAILABLE, layer.pages.read("p1", null).failure())
    }

    @Test fun `a page the server no longer has is not found and nothing is kept of it`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.gone += "p1"
        layer.frameArrived()
        assertEquals(FailureKind.NOT_FOUND, layer.pages.read("p1", null).failure())
        server.down = true
        layer.observed(NO_PAGE_ANSWER)
        assertEquals(FailureKind.UNAVAILABLE, layer.pages.read("p1", null).failure())
    }

    @Test fun `a page answered without a version is invalid data`() = runTest {
        val layer = layer()
        server.scripted[1] = ApiResponse.Success(200, PLAN)
        assertEquals(FailureKind.INVALID_DATA, layer.pages.read("p1", null).failure())
    }

    @Test fun `a read the server refuses fails as it refused`() = runTest {
        val layer = layer()
        server.scripted[1] = ApiResponse.Failure(FailureKind.REJECTED, 403)
        assertEquals(FailureKind.REJECTED, layer.pages.read("p1", null).failure())
    }

    @Test fun `without a session nothing is read or written`() = runTest {
        val layer = OfflineLayer(OfflineStore(directory, StandardTestDispatcher(testScheduler)), backgroundScope)
        assertEquals(FailureKind.UNAUTHORIZED, layer.pages.read("p1", null).failure())
        assertEquals(FailureKind.UNAUTHORIZED, layer.pages.write("p1", "x", "\"v1\"", PLAN, null).failure())
    }

    @Test fun `a write against the version read is saved and becomes the base`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        val written = layer.pages.write("p1", "# Plan\n\nBetter idea", "\"v1\"", PLAN, null).content()
        assertEquals(PageWrite.Saved("\"v2\""), written)
        assertEquals("# Plan\n\nBetter idea", server.pages["p1"])
        assertNull(layer.pages.localText("p1", null))
        assertEquals(PageDocument("# Plan\n\nBetter idea", "\"v2\""), layer.pages.read("p1", null).content())
    }

    @Test fun `a saved page stays fresh while every other kept answer turns stale`() = runTest {
        val layer = layer()
        val period = ApiRequest(HttpMethod.Get, DAY_PATH)
        var periodReads = 0
        val transmit: suspend (ApiRequest) -> ApiResponse = {
            periodReads += 1
            ApiResponse.Success(200, "{}")
        }
        layer.read(PAGE_SESSION, period, transmit)
        layer.read(PAGE_SESSION, period, transmit)
        assertEquals(1, periodReads)
        layer.pages.read("p1", null)
        layer.pages.write("p1", "# Plan\n\nSaved", "\"v1\"", PLAN, null)
        layer.pages.read("p1", null)
        layer.read(PAGE_SESSION, period, transmit)
        assertEquals(listOf("GET p1", "PUT p1"), server.sent)
        assertEquals(2, periodReads)
    }

    @Test fun `a page changed elsewhere before the answer of its write arrived is read again`() = runTest {
        val layer = layer()
        val page = layer.pages.read("p1", null).content()
        server.afterPut = {
            server.put("p1", "Mine and theirs")
            layer.frameArrived(SyncFrame.PageChanged("p1").keptChange())
        }
        layer.pages.write("p1", "Mine", page.etag, page.markdown, null)
        assertEquals("Mine and theirs", layer.pages.read("p1", null).content().markdown)
        assertEquals(listOf("GET p1", "PUT p1", "GET p1"), server.sent)
    }

    @Test fun `a write saved without a version keeps the version it was written against`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.scripted[2] = ApiResponse.Success(200, "{}")
        assertEquals(PageWrite.Saved("\"v1\""), layer.pages.write("p1", "# Plan", "\"v1\"", PLAN, null).content())
    }

    @Test fun `a write of a page changed elsewhere is merged three ways and written again`() = runTest {
        val layer = layer()
        val told = told(layer)
        layer.pages.read("p1", null)
        server.put("p1", "$PLAN\n\nFrom the Mac")
        val written = assertIs<PageWrite.Merged>(
            layer.pages.write("p1", "# Plan for today\n\nFirst idea", "\"v1\"", PLAN, null).content(),
        )
        assertEquals("# Plan for today\n\nFirst idea\n\nFrom the Mac", written.markdown)
        assertEquals(written.markdown, server.pages["p1"])
        assertEquals(server.etag("p1"), written.etag)
        assertEquals(listOf("GET p1", "PUT p1", "GET p1", "PUT p1"), server.sent)
        assertEquals(listOf("p1"), told)
    }

    @Test fun `a write merged and still stale three times answers a conflict`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.alwaysStale = true
        assertEquals(PageWrite.Conflict, layer.pages.write("p1", "# Mine", "\"v1\"", PLAN, null).content())
        assertEquals(1 + 4 + 3, server.sent.size)
    }

    @Test fun `a write edited from a text the device no longer holds is merged with the device's text first`() =
        runTest {
            val layer = layer()
            layer.pages.read("p1", null)
            val first = layer.pages.write("p1", "$PLAN\n\nFrom window one", "\"v1\"", PLAN, null).content()
            assertEquals(PageWrite.Saved("\"v2\""), first)
            val second = layer.pages.write("p1", "# Plan for today\n\nFirst idea", "\"v1\"", PLAN, null).content()
            val merged = "# Plan for today\n\nFirst idea\n\nFrom window one"
            assertEquals(PageWrite.Merged("\"v3\"", merged), second)
            assertEquals(merged, server.pages["p1"])
            assertEquals(listOf("GET p1", "PUT p1", "PUT p1"), server.sent)
        }

    @Test fun `without a connection a write merged with another window's text answers the merge`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.down = true
        val first = layer.pages.write("p1", "$PLAN\n\nFrom window one", "\"v1\"", PLAN, null).content()
        assertEquals(PageWrite.Kept, first)
        val second = layer.pages.write("p1", "# Plan for today\n\nFirst idea", "\"v1\"", PLAN, null).content()
        val merged = "# Plan for today\n\nFirst idea\n\nFrom window one"
        assertEquals(PageWrite.Merged("\"v1\"", merged), second)
        assertEquals(merged, layer.pages.localText("p1", null))
    }

    @Test fun `a write merged before the connection dropped keeps the merge and answers it`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.put("p1", "$PLAN\n\nFrom the Mac")
        server.scripted[4] = NO_PAGE_ANSWER
        val written = layer.pages.write("p1", "# Plan for today\n\nFirst idea", "\"v1\"", PLAN, null).content()
        val merged = "# Plan for today\n\nFirst idea\n\nFrom the Mac"
        assertEquals(PageWrite.Merged("\"v2\"", merged), written)
        assertEquals(merged, layer.pages.localText("p1", null))
        assertEquals("$PLAN\n\nFrom the Mac", server.pages["p1"])
    }

    @Test fun `a write whose merge read gets no answer is kept as written`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.put("p1", "$PLAN\n\nFrom the Mac")
        server.scripted[3] = NO_PAGE_ANSWER
        assertEquals(PageWrite.Kept, layer.pages.write("p1", "# Mine", "\"v1\"", PLAN, null).content())
        assertEquals("# Mine", layer.pages.localText("p1", null))
    }

    @Test fun `a write whose merge read finds the item gone forgets the page`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.put("p1", "$PLAN\n\nFrom the Mac")
        server.scripted[3] = ApiResponse.Failure(FailureKind.NOT_FOUND, 404)
        assertEquals(FailureKind.NOT_FOUND, layer.pages.write("p1", "# Mine", "\"v1\"", PLAN, null).failure())
        assertNull(layer.pages.localText("p1", null))
        assertEquals(listOf<String?>("# Mine"), layer.status.first().refused.map { it.text })
    }

    @Test fun `a write whose merge read is refused answers why and keeps the text`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.put("p1", "$PLAN\n\nFrom the Mac")
        server.scripted[3] = ApiResponse.Failure(FailureKind.REJECTED, 403)
        val written = layer.pages.write("p1", "# Mine", "\"v1\"", PLAN, null).content()
        assertEquals(PageWrite.Refused(FailureKind.REJECTED), written)
        assertEquals("# Mine", layer.pages.localText("p1", null))
    }

    @Test fun `a write without a connection is kept on the device`() = runTest {
        val layer = layer()
        val told = told(layer)
        layer.pages.read("p1", null)
        server.down = true
        assertEquals(PageWrite.Kept, layer.pages.write("p1", "# Offline", "\"v1\"", PLAN, null).content())
        assertEquals("# Offline", layer.pages.localText("p1", null))
        layer.observed(NO_PAGE_ANSWER)
        val read = layer.pages.read("p1", null).content()
        assertEquals(PageDocument("# Offline", "\"v1\"", onServer = PLAN), read)
        assertTrue(told.isEmpty())
    }

    @Test fun `a write answered with a server error is kept on the device`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.refusing = ApiResponse.Failure(FailureKind.UNAVAILABLE, 503)
        assertEquals(PageWrite.Kept, layer.pages.write("p1", "# Later", "\"v1\"", PLAN, null).content())
        assertEquals("# Later", layer.pages.localText("p1", null))
    }

    /** Makes the directory of the pages a regular file, so that nothing can be written under it. */
    private fun blockPages(layer: OfflineLayer) {
        val pages = "${layer.store.root}/${accountKey(PAGE_SESSION)}/pages"
        deleteCachePath(pages)
        assertTrue(writeCacheFile(pages, "not a directory"))
    }

    @Test fun `a write the device cannot keep is not answered as kept when the server is out of reach`() = runTest {
        val layer = layer()
        blockPages(layer)
        server.down = true
        assertEquals(FailureKind.UNAVAILABLE, layer.pages.write("p1", "# Offline", "", "", null).failure())
        assertNull(layer.pages.localText("p1", null))
    }

    @Test fun `a write of an item the device made that cannot be kept is not answered as kept`() = runTest {
        val layer = layer()
        server.down = true
        layer.observed(NO_PAGE_ANSWER)
        val made = layer.write(PAGE_SESSION, QueuedRoute.PERIOD_PAGE, ApiRequest(HttpMethod.Put, "$DAY_PATH/doc")) {
            NO_PAGE_ANSWER
        }
        val itemId = assertIs<ApiResponse.Success>(made).body.substringAfter("\"itemId\":\"").substringBefore('"')
        blockPages(layer)
        assertEquals(FailureKind.UNAVAILABLE, layer.pages.write(itemId, "Diary offline", "", "", null).failure())
    }

    @Test fun `a write the device cannot keep is still saved when the server takes it`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        blockPages(layer)
        assertTrue(layer.pages.write("p1", "# Saved", "\"v1\"", PLAN, null).content() is PageWrite.Saved)
        assertEquals("# Saved", server.pages["p1"])
    }

    @Test fun `a refused write says why and its text stays on the device`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.refusing = ApiResponse.Failure(FailureKind.REJECTED, 400)
        val written = layer.pages.write("p1", "# x", "\"v1\"", PLAN, null).content()
        assertEquals(PageWrite.Refused(FailureKind.REJECTED), written)
        assertEquals("# x", layer.pages.localText("p1", null))
        layer.frameArrived()
        assertEquals("# x", layer.pages.read("p1", null).content().markdown)
    }

    @Test fun `a refused write the device cannot keep is a failure`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        blockPages(layer)
        server.refusing = ApiResponse.Failure(FailureKind.REJECTED, 400)
        assertEquals(FailureKind.REJECTED, layer.pages.write("p1", "# x", "\"v1\"", PLAN, null).failure())
    }

    @Test fun `a write edited from a refused text replaces it`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.refusing = ApiResponse.Failure(FailureKind.REJECTED, 403)
        layer.pages.write("p1", "$PLAN one", "\"v1\"", PLAN, null).content()
        server.refusing = null
        layer.pages.write("p1", "$PLAN one two", "\"v1\"", "$PLAN one", null).content()
        assertEquals("$PLAN one two", server.pages["p1"])
    }

    @Test fun `a write of an item the server no longer has lists the text and forgets the page`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.gone += "p1"
        assertEquals(FailureKind.NOT_FOUND, layer.pages.write("p1", "# Lost", "\"v1\"", PLAN, null).failure())
        assertNull(layer.pages.localText("p1", null))
        assertEquals(listOf<String?>("# Lost"), layer.status.first().refused.map { it.text })
    }

    @Test fun `a read while a local text waits writes it first`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.down = true
        layer.pages.write("p1", "# Plan\n\nWritten offline", "\"v1\"", PLAN, null)
        server.down = false
        layer.wrote()
        assertEquals("# Plan\n\nWritten offline", layer.pages.read("p1", null).content().markdown)
        assertEquals("# Plan\n\nWritten offline", server.pages["p1"])
        assertNull(layer.pages.localText("p1", null))
    }

    @Test fun `a read whose waiting text finds the item gone is not found`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.down = true
        layer.pages.write("p1", "# Plan\n\nWritten offline", "\"v1\"", PLAN, null)
        server.down = false
        server.gone += "p1"
        layer.wrote()
        assertEquals(FailureKind.NOT_FOUND, layer.pages.read("p1", null).failure())
        assertNull(layer.pages.localText("p1", null))
        assertEquals(1, layer.status.first().refused.count { "Written offline" in it.text.orEmpty() })
    }

    @Test fun `a kept page survives a restart`() = runTest {
        val first = layer()
        first.pages.read("p1", null)
        server.down = true
        first.pages.write("p1", "# Kept", "\"v1\"", PLAN, null)
        assertEquals("# Kept", layer().pages.localText("p1", null))
    }

    @Test fun `waiting pages are written when the connection is back and merges are told`() = runTest {
        val layer = layer()
        val told = told(layer)
        layer.pages.read("p1", null)
        server.down = true
        layer.pages.write("p1", "$PLAN\n\nWritten offline", "\"v1\"", PLAN, null)
        server.down = false
        server.put("p1", "# Plan for today\n\nFirst idea")
        layer.pages.writeWaiting()
        assertEquals("# Plan for today\n\nFirst idea\n\nWritten offline", server.pages["p1"])
        assertNull(layer.pages.localText("p1", null))
        assertEquals(listOf("p1"), told)
    }

    @Test fun `writing what waits tells whether a text still waits and one the server refused does not`() = runTest {
        val layer = layer()
        assertEquals(false, layer.pages.writeWaiting())
        layer.pages.read("p1", null)
        server.down = true
        layer.pages.write("p1", "# Offline", "\"v1\"", PLAN, null)
        assertEquals(true, layer.pages.writeWaiting())

        server.down = false
        server.refusing = ApiResponse.Failure(FailureKind.UNAVAILABLE, 503)
        assertEquals(true, layer.pages.writeWaiting())
        server.refusing = ApiResponse.Failure(FailureKind.REJECTED, 400)
        assertEquals(false, layer.pages.writeWaiting())

        server.refusing = null
        assertEquals(false, layer.pages.writeWaiting())
        assertEquals("# Offline", server.pages["p1"])
    }

    @Test fun `an end of a sharing is not sent while a note text of a space cannot be written`() = runTest {
        val layer = layer()
        server.down = true
        layer.pages.write("p2", "# Ours", "\"v1\"", "", SPACE_A)
        val storage = InMemorySessionStorage().apply { save(PAGE_SESSION) }
        val requests = mutableListOf<String>()
        val engine = MockEngine { request ->
            requests += request.url.encodedPath
            respond("{}", HttpStatusCode.OK)
        }
        val api = AuthenticatedApi(ApiClient(engine), storage, offline = layer) {}
        layer.writes.attach(server)

        val ended = HttpProjectSharingRepository(api).end("p1", false)

        assertEquals(FailureKind.UNAVAILABLE, ended.failure())
        assertEquals(emptyList<String>(), requests)
        assertEquals("# Ours", layer.pages.localText("p2", SPACE_A))
    }

    @Test fun `the preview of a sharing and a state asked after the changes wait for the queue`() = runTest {
        val layer = layer()
        server.down = true
        layer.pages.write("p1", "# Mine", "\"v1\"", PLAN, null)
        val storage = InMemorySessionStorage().apply { save(PAGE_SESSION) }
        val requests = mutableListOf<String>()
        val engine = MockEngine { request ->
            requests += request.url.encodedPath
            respond("{}", HttpStatusCode.OK)
        }
        val api = AuthenticatedApi(ApiClient(engine), storage, offline = layer) {}
        layer.writes.attach(server)
        val sharing = HttpProjectSharingRepository(api)

        assertEquals(FailureKind.UNAVAILABLE, sharing.preview("p1").failure())
        assertEquals(FailureKind.UNAVAILABLE, sharing.sharing("p1", afterChanges = true).failure())
        assertEquals(emptyList<String>(), requests)
        sharing.sharing("p1")
        assertEquals(listOf("/api/projects/p1/sharing"), requests)
    }

    @Test fun `the texts of the personal tenant are written without those of a space`() = runTest {
        val layer = layer()
        server.down = true
        layer.pages.write("p1", "# Mine", "\"v1\"", PLAN, null)
        layer.pages.write("p2", "# Ours", "\"v1\"", "", SPACE_A)
        server.down = false
        server.put("p2", "")
        server.sent.clear()

        assertEquals(false, layer.pages.writeWaiting(personalOnly = true))

        assertEquals(listOf("GET p1", "PUT p1"), server.sent)
        assertEquals("# Ours", layer.pages.localText("p2", SPACE_A))
        assertEquals(false, layer.pages.writeWaiting())
        assertEquals("# Ours", server.pages["p2"])
    }

    @Test fun `a window still showing a page written in the background has its next change merged with it`() =
        runTest {
            val layer = layer()
            layer.pages.read("p1", null)
            server.down = true
            val offline = "$PLAN\n\nWritten offline"
            layer.pages.write("p1", offline, "\"v1\"", PLAN, null)
            server.down = false
            server.put("p1", "# Plan for today\n\nFirst idea")
            layer.pages.writeWaiting()
            val written = layer.pages.write("p1", "$offline, then more", "\"v1\"", offline, null).content()
            val merged = "# Plan for today\n\nFirst idea\n\nWritten offline, then more"
            assertEquals(PageWrite.Merged(server.etag("p1"), merged), written)
            assertEquals(merged, server.pages["p1"])
        }

    @Test fun `a page without a base reads the server first and merges with an empty base`() = runTest {
        val layer = layer()
        server.put("p2", "Written on the Mac")
        val written =
            assertIs<PageWrite.Merged>(layer.pages.write("p2", "Written on the phone", "", "", null).content())
        assertEquals("Written on the phone\n\nWritten on the Mac", written.markdown)
        assertEquals(listOf("GET p2", "PUT p2"), server.sent)
    }

    @Test fun `a page without a base over an empty page is saved as written`() = runTest {
        val layer = layer()
        assertEquals(PageWrite.Saved("\"v1\""), layer.pages.write("p3", "Fresh", "", "", null).content())
        assertEquals("Fresh", server.pages["p3"])
    }

    @Test fun `a page read elsewhere is written against its version and merged against the text it was read with`() =
        runTest {
            val layer = layer()
            server.put("p1", "$PLAN\n\nFrom the Mac")
            val written = layer.pages.write("p1", "# Plan for today\n\nFirst idea", "\"v1\"", PLAN, null).content()
            assertEquals(PageWrite.Merged("\"v3\"", "# Plan for today\n\nFirst idea\n\nFrom the Mac"), written)
            assertEquals(listOf("PUT p1", "GET p1", "PUT p1"), server.sent)
        }

    @Test fun `a page of an item the device made waits for the server's id and is merged under it`() = runTest {
        val layer = layer()
        val told = told(layer)
        server.down = true
        layer.observed(NO_PAGE_ANSWER)
        val made = layer.write(PAGE_SESSION, QueuedRoute.PERIOD_PAGE, ApiRequest(HttpMethod.Put, "$DAY_PATH/doc")) {
            NO_PAGE_ANSWER
        }
        val itemId = assertIs<ApiResponse.Success>(made).body.substringAfter("\"itemId\":\"").substringBefore('"')
        assertEquals(itemId, layer.pages.periodItemId(DAY_PATH))
        assertEquals(PageDocument("", ""), layer.pages.read(itemId, null).content())
        assertEquals(PageWrite.Kept, layer.pages.write(itemId, "Diary offline", "", "", null).content())
        runCurrent()
        layer.pages.writeWaiting()
        layer.wrote()
        assertEquals(PageDocument("Diary offline", "", onServer = ""), layer.pages.read(itemId, null).content())
        assertTrue(server.sent.none { it == "PUT $itemId" || it == "GET $itemId" })

        server.down = false
        server.put("server-day", "From the Mac")
        layer.connected()
        runCurrent()
        assertEquals("Diary offline\n\nFrom the Mac", server.pages["server-day"])
        assertNull(layer.pages.periodItemId(DAY_PATH))
        assertEquals("Diary offline\n\nFrom the Mac", layer.pages.read(itemId, null).content().markdown)
        assertEquals(listOf(itemId, "server-day"), told)
    }

    /** Signing in again gives a new session, also to the same person on the same device. */
    @Test fun `a write that waited while the session changed reaches neither the pages nor the server of the next`() =
        runTest {
            val layer = layer()
            val gate = CompletableDeferred<Unit>().also { server.gate = it }
            val read = async { layer.pages.read("p1", null) }
            runCurrent()
            val write = async { layer.pages.write("p1", "Mine", "\"v1\"", PLAN, null) }
            runCurrent()

            val next = StoredSession("https://s.example", "tok-2")
            server.signedIn = null
            layer.store.clear()
            server.signedIn = next
            gate.complete(Unit)
            read.await()

            assertEquals(FailureKind.UNAUTHORIZED, write.await().failure())
            assertEquals(listOf("GET p1"), server.sent)
            assertTrue(layer.store.pages.waiting(accountKey(next)).isEmpty())
            assertEquals(PLAN, layer.pages.read("p1", null).content().markdown)
        }

    @Test fun `a write that waited is made when its session is still signed in`() = runTest {
        val layer = layer()
        val gate = CompletableDeferred<Unit>().also { server.gate = it }
        val read = async { layer.pages.read("p1", null) }
        runCurrent()
        val write = async { layer.pages.write("p1", "Mine", "\"v1\"", PLAN, null) }
        gate.complete(Unit)
        read.await()
        assertEquals(PageWrite.Saved("\"v2\""), write.await().content())
        assertEquals("Mine", server.pages["p1"])
    }

    @Test fun `a write under way sends nothing more once the session changed`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.put("p1", "$PLAN\n\nTheirs")
        val gate = CompletableDeferred<Unit>().also { server.putGate = it }
        val write = async { layer.pages.write("p1", "# Mine", "\"v1\"", PLAN, null) }
        runCurrent()

        val next = StoredSession("https://s.example", "tok-2")
        server.signedIn = null
        layer.store.clear()
        server.signedIn = next
        gate.complete(Unit)

        assertIs<RepositoryResult.Failure>(write.await())
        assertEquals(listOf("GET p1", "PUT p1"), server.sent)
        assertEquals(listOf<StoredSession?>(PAGE_SESSION, PAGE_SESSION), server.sentBy)
        assertTrue(layer.store.pages.waiting(accountKey(next)).isEmpty())
        assertEquals("$PLAN\n\nTheirs", server.pages["p1"])
    }

    /** The page is read, [text] is saved and the answer to that save is [lost]. */
    private suspend fun savedWithoutAnswer(
        layer: OfflineLayer,
        text: String,
        lost: ApiResponse.Failure = NO_PAGE_ANSWER,
    ) {
        layer.pages.read("p1", null).content()
        server.losing = lost
        layer.pages.write("p1", text, "\"v1\"", PLAN, null).content()
    }

    private suspend fun kept(layer: OfflineLayer) = layer.store.pages.page(account, "p1", null)

    /** The server and the device hold [text], nothing waits and no save is without an answer. */
    private suspend fun assertSaved(layer: OfflineLayer, text: String, row: String = "") {
        assertEquals(text, server.pages["p1"], row)
        val page = checkNotNull(kept(layer)) { row }
        assertEquals(text, page.text, row)
        assertNull(page.local, row)
        assertNull(page.unanswered, row)
    }

    /** What the person goes on with after "First idea milk" was stored and its answer lost. */
    private enum class GoesOn(val text: String) {
        BEHIND_IT("$PLAN milk and eggs"),
        IN_ITS_MIDDLE("$PLAN mi and lk"),
        TAKES_IT_BACK(PLAN),
        A_PARAGRAPH("$PLAN milk\n\nMore"),
    }

    @Test fun `a stored text whose answer was lost is there once when the person goes on`() = runTest {
        for (next in GoesOn.entries) {
            for (lost in listOf(NO_PAGE_ANSWER, ApiResponse.Failure(FailureKind.UNAVAILABLE, 503))) {
                with(OfflinePagesTest()) {
                    val layer = layer()
                    savedWithoutAnswer(layer, "$PLAN milk", lost)

                    val written = layer.pages.write("p1", next.text, "\"v1\"", "$PLAN milk", null).content()

                    assertEquals(PageWrite.Merged("\"v3\"", next.text), written, "$next $lost")
                    assertSaved(layer, next.text, "$next $lost")
                    // The save after the read names the old version, and its refusal leads to the merge.
                    val saves = List(3) { listOf("GET p1", "PUT p1") }.flatten()
                    assertEquals(saves, server.sent, "$next $lost")
                }
            }
        }
    }

    @Test fun `a stored text whose answer was lost is there once after more was typed without a connection`() =
        runTest {
            val layer = layer()
            savedWithoutAnswer(layer, "$PLAN milk")
            server.down = true
            layer.pages.write("p1", "$PLAN milk and", "\"v1\"", "$PLAN milk", null).content()
            layer.pages.write("p1", "$PLAN milk and eggs", "\"v1\"", "$PLAN milk and", null).content()
            assertEquals("$PLAN milk", kept(layer)?.unanswered)
            server.down = false

            assertEquals(false, layer.pages.writeWaiting())

            assertSaved(layer, "$PLAN milk and eggs")
        }

    @Test fun `a text stored as the app ended before the answer is there once in the next app`() = runTest {
        val first = layer()
        first.pages.read("p1", null)
        server.afterPut = { awaitCancellation() }
        val write = launch { first.pages.write("p1", "$PLAN milk", "\"v1\"", PLAN, null) }
        runCurrent()
        assertEquals("$PLAN milk", server.pages["p1"])
        write.cancel()
        server.afterPut = {}

        val next = layer()
        next.pages.write("p1", "$PLAN milk and eggs", "\"v1\"", "$PLAN milk", null).content()

        assertSaved(next, "$PLAN milk and eggs")
    }

    /** The page file as v0.2.2 reads it: one with any other field is damaged to it, and deleted with its text. */
    @Serializable
    private data class OlderPageFile(
        val version: Int,
        val account: String,
        val itemId: String,
        val base: String? = null,
        val etag: String? = null,
        val local: String? = null,
        val space: String? = null,
        val order: Long = 0,
    )

    @Test fun `an older app reads the page whose save was not answered with its text`() = runTest {
        val layer = layer()
        savedWithoutAnswer(layer, "$PLAN milk")
        assertEquals("$PLAN milk", kept(layer)?.unanswered)

        val file = Json.decodeFromString(OlderPageFile.serializer(), readCacheFile(pagePath(layer)).orEmpty())

        assertEquals(OlderPageFile(1, account, "p1", PLAN, "\"v1\"", "$PLAN milk", order = 1), file)
    }

    @Test fun `a page file with a field the app does not know keeps its text`() = runTest {
        val layer = layer()
        savedWithoutAnswer(layer, "$PLAN milk")
        val text = readCacheFile(pagePath(layer)).orEmpty()
        assertTrue(writeCacheFile(pagePath(layer), text.removeSuffix("}") + ""","later":1}"""))

        assertEquals("$PLAN milk", kept(layer())?.local)
    }

    @Test fun `an unanswered text counts only beside the version and the local text it was sent with`() = runTest {
        val page = KeptPage("p1", PLAN, "\"v1\"", "$PLAN milk", unanswered = "$PLAN milk")
        val answered = page.copy(unanswered = null)
        for (left in listOf(answered.copy(etag = "\"v2\""), answered.copy(local = null))) {
            // Without a layer, which would send the page in the background.
            val store = OfflineStore(newTestDirectory(), StandardTestDispatcher(testScheduler))
            val path = "${store.root}/$account/unanswered/${keptFileName(null, "p1")}"
            store.pages.keep(account, page)
            assertEquals("$PLAN milk", store.pages.page(account, "p1", null)?.unanswered)
            val remembered = readCacheFile(path).orEmpty()
            store.pages.keep(account, left)
            assertNull(readCacheFile(path))

            // The app ended between the two files, or an older app wrote the page.
            assertTrue(writeCacheFile(path, remembered))

            assertNull(store.pages.page(account, "p1", null)?.unanswered, "$left")
        }
    }

    @Test fun `no unanswered text stays when its page goes`() = runTest {
        val page = KeptPage("p1", PLAN, "\"v1\"", "$PLAN milk", FIRST_SPACE, unanswered = "$PLAN milk")
        val removals = listOf<OfflineStore.() -> Unit>(
            { pages.delete(account, "p1", FIRST_SPACE) },
            { pages.forgetSpace(account, FIRST_SPACE) },
            {
                // An older app deleted the page alone.
                deleteCachePath("$root/$account/pages/${keptFileName(FIRST_SPACE, "p1")}")
                pages.forgetSpace(account, FIRST_SPACE)
            },
        )
        for (remove in removals) {
            val store = OfflineStore(newTestDirectory(), StandardTestDispatcher(testScheduler))
            store.pages.keep(account, page)
            val directory = "${store.root}/$account/unanswered"
            assertEquals(1, listCacheDirectory(directory).size)
            store.using(account, keeping = true) { store.remove() }
            assertEquals(emptyList(), listCacheDirectory(directory))
        }
    }

    @Test fun `an unanswered text that cannot be written leaves none of an earlier save`() = runTest {
        val store = OfflineStore(newTestDirectory(), StandardTestDispatcher(testScheduler))
        val page = KeptPage("p1", PLAN, "\"v1\"", "$PLAN milk", unanswered = "$PLAN milk")
        val newer = page.copy(unanswered = "$PLAN milk and eggs")
        for ((hasRoom, expected) in listOf(true to newer.unanswered, false to null)) {
            KeptUnanswered(store).write(account, "p1", page)
            val files = KeptUnanswered(store) { path, text -> hasRoom && writeCacheFile(path, text) }
            files.write(account, "p1", newer)
            assertEquals(expected, files.textOf(account, "p1", newer))
        }
    }

    private fun pagePath(layer: OfflineLayer) =
        "${layer.store.root}/$account/pages/${keptFileName(null, "p1")}"

    @Test fun `a stored text and what another device wrote after it are both there once`() = runTest {
        val rows = mapOf(
            "$PLAN milk\n\nTheirs" to "$PLAN milk and eggs\n\nTheirs",
            "# Plan\n\nTheir First idea milk" to "# Plan\n\nTheir First idea milk and eggs",
        )
        for ((theirs, both) in rows) {
            with(OfflinePagesTest()) {
                val layer = layer()
                server.afterPut = {
                    server.afterPut = {}
                    server.put("p1", theirs)
                }
                savedWithoutAnswer(layer, "$PLAN milk")

                layer.pages.write("p1", "$PLAN milk and eggs", "\"v1\"", "$PLAN milk", null).content()

                assertSaved(layer, both, theirs)
            }
        }
    }

    @Test fun `a stored text another device wrote into loses nothing of either`() = runTest {
        val layer = layer()
        savedWithoutAnswer(layer, "$PLAN milk")
        server.put("p1", "$PLAN mi THEIRS lk")

        layer.pages.write("p1", "$PLAN milk and eggs", "\"v1\"", "$PLAN milk", null).content()

        val page = server.pages["p1"].orEmpty()
        for (text in listOf("First idea", "mi THEIRS lk", "milk and eggs")) assertTrue(text in page, page)
        assertSaved(layer, page)
    }

    @Test fun `after a save that never reached the server the next one goes out against the old version`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.scripted[2] = NO_PAGE_ANSWER
        assertEquals(PageWrite.Kept, layer.pages.write("p1", "$PLAN milk", "\"v1\"", PLAN, null).content())

        val written = layer.pages.write("p1", "$PLAN milk and eggs", "\"v1\"", "$PLAN milk", null).content()

        assertEquals(PageWrite.Saved("\"v2\""), written)
        assertSaved(layer, "$PLAN milk and eggs")
        assertEquals(listOf("GET p1", "PUT p1", "GET p1", "PUT p1"), server.sent)
    }

    @Test fun `a text that was not stored and one of another device are both there`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.scripted[2] = NO_PAGE_ANSWER
        layer.pages.write("p1", "$PLAN\n\nMine", "\"v1\"", PLAN, null).content()
        server.put("p1", "$PLAN\n\nTheirs")

        layer.pages.write("p1", "$PLAN\n\nMine and more", "\"v1\"", "$PLAN\n\nMine", null).content()

        assertSaved(layer, "$PLAN\n\nMine and more\n\nTheirs")
    }

    @Test fun `a refused text and one of another device at the same place of a line are merged whole`() = runTest {
        val layer = layer()
        layer.pages.read("p1", null)
        server.put("p1", "$PLAN silk")

        layer.pages.write("p1", "$PLAN milk", "\"v1\"", PLAN, null).content()

        assertSaved(layer, "$PLAN milk silk")
    }

    /** The client repeats a request whose connection broke, and the refusal answers the repetition. */
    @Test fun `a stored text whose repetition was refused is there once`() = runTest {
        val refused = ApiResponse.Failure(FailureKind.REJECTED, 409)
        for (isReadLost in listOf(false, true)) {
            with(OfflinePagesTest()) {
                val layer = layer()
                if (isReadLost) server.scripted[3] = NO_PAGE_ANSWER
                savedWithoutAnswer(layer, "$PLAN milk", refused)
                assertEquals("$PLAN milk", server.pages["p1"], "$isReadLost")
                assertEquals("$PLAN milk".takeIf { isReadLost }, kept(layer)?.unanswered, "$isReadLost")
                val page = checkNotNull(kept(layer)).document()

                layer.pages.write("p1", "$PLAN milk and eggs", page.etag, page.markdown, null).content()

                assertSaved(layer, "$PLAN milk and eggs", "$isReadLost")
            }
        }
    }

    @Test fun `a save that is taken ends the reads before the next ones`() = runTest {
        val layer = layer()
        savedWithoutAnswer(layer, "$PLAN milk")
        layer.pages.write("p1", "$PLAN milk and", "\"v1\"", "$PLAN milk", null).content()
        assertSaved(layer, "$PLAN milk and")
        server.sent.clear()

        layer.pages.write("p1", "$PLAN milk and eggs", server.etag("p1"), "$PLAN milk and", null).content()

        assertEquals(listOf("PUT p1"), server.sent)
        assertSaved(layer, "$PLAN milk and eggs")
    }

    @Test fun `a refused read before a save keeps both texts and the next save reads again`() = runTest {
        val layer = layer()
        savedWithoutAnswer(layer, "$PLAN milk")
        server.scripted[3] = ApiResponse.Failure(FailureKind.REJECTED, 403)

        val written = layer.pages.write("p1", "$PLAN milk and", "\"v1\"", "$PLAN milk", null).content()

        assertEquals(PageWrite.Refused(FailureKind.REJECTED), written)
        assertEquals("$PLAN milk and", kept(layer)?.local)
        assertEquals("$PLAN milk", kept(layer)?.unanswered)
        server.sent.clear()
        server.scripted.clear()
        layer.pages.write("p1", "$PLAN milk and eggs", "\"v1\"", "$PLAN milk and", null).content()
        // The refusal is an answer, so the waiting texts may be written in the background before this save.
        assertEquals(listOf("GET p1", "PUT p1"), server.sent.distinct())
        assertSaved(layer, "$PLAN milk and eggs")
    }

    @Test fun `a read before a save that finds the item gone lists the text once and forgets the page`() = runTest {
        val layer = layer()
        savedWithoutAnswer(layer, "# Mine")
        server.gone += "p1"

        val written = layer.pages.write("p1", "# Mine and more", "\"v1\"", "# Mine", null)

        assertEquals(FailureKind.NOT_FOUND, written.failure())
        assertNull(kept(layer))
        assertEquals(listOf<String?>("# Mine and more"), layer.status.first().refused.map { it.text })
    }

    @Test fun `the read before a save is none of the rounds of a stale page`() = runTest {
        val layer = layer()
        savedWithoutAnswer(layer, "$PLAN milk")
        server.sent.clear()
        server.alwaysStale = true

        val written = layer.pages.write("p1", "$PLAN milk and", "\"v1\"", "$PLAN milk", null).content()

        assertEquals(PageWrite.Conflict, written)
        assertEquals(listOf("GET p1", "PUT p1") + List(3) { listOf("GET p1", "PUT p1") }.flatten(), server.sent)
        server.alwaysStale = false
        layer.pages.writeWaiting()
        assertSaved(layer, "$PLAN milk and")
    }

    @Test fun `a text refused for a viewer leaves nothing that is remembered as sent`() = runTest {
        val layer = layer()
        server.put("p1", PLAN)
        val opened = layer.pages.read("p1", SPACE_A).content()
        server.losing = NO_PAGE_ANSWER
        layer.pages.write("p1", "$PLAN milk", opened.etag, PLAN, SPACE_A).content()
        server.refusing = ApiResponse.Failure(FailureKind.REJECTED, 403, """{"error":{"code":"space_read_only"}}""")

        layer.pages.write("p1", "$PLAN milk and", opened.etag, "$PLAN milk", SPACE_A).failure()

        val page = checkNotNull(layer.store.pages.page(account, "p1", SPACE_A))
        assertNull(page.local)
        assertNull(page.unanswered)
    }

    private val account = accountKey(PAGE_SESSION)

    private fun lines(vararg lines: String) = lines.joinToString("\n\n")

    /** Without a connection: makes the page of the day and answers the id made for it. */
    private suspend fun madeOffline(layer: OfflineLayer): String {
        server.down = true
        layer.observed(NO_PAGE_ANSWER)
        val doc = ApiRequest(HttpMethod.Put, "$DAY_PATH/doc")
        val made = layer.write(PAGE_SESSION, QueuedRoute.PERIOD_PAGE, doc) { NO_PAGE_ANSWER }
        return assertIs<ApiResponse.Success>(made).body.substringAfter("\"itemId\":\"").substringBefore('"')
    }

    /** Queues a change after what was made, and lets the attempts to send it end. */
    private suspend fun TestScope.queueAnotherChange(layer: OfflineLayer) {
        val change = ApiRequest(HttpMethod.Put, "/api/tasks/t1/host-events/e1")
        layer.write(PAGE_SESSION, checkNotNull(QueuedRoute.of(change.method, change.path)), change) { NO_PAGE_ANSWER }
        runCurrent()
    }

    /** The connection is back: the creations are answered, the change after them waits for the gate. */
    private suspend fun TestScope.creationAnswered(layer: OfflineLayer): CompletableDeferred<Unit> {
        val gate = CompletableDeferred<Unit>().also { server.queueGate = it }
        server.down = false
        layer.connected()
        runCurrent()
        assertTrue(layer.store.queue.state(account)?.ids.orEmpty().isNotEmpty(), "the creation is answered")
        return gate
    }

    private suspend fun TestScope.queueEnds(layer: OfflineLayer, gate: CompletableDeferred<Unit>) {
        server.queueGate = null
        gate.complete(Unit)
        runCurrent()
        assertTrue(layer.store.queue.state(account)?.writes.orEmpty().isEmpty(), "the queue has ended")
    }

    /** Nothing waits, nothing is kept under an id of [made], and each of them reads [page] as the server's id does. */
    private suspend fun assertOnePage(layer: OfflineLayer, page: String, made: List<String>, row: String) {
        assertEquals(page, server.pages["server-day"]?.trim(), row)
        assertTrue(layer.store.pages.waiting(account).isEmpty(), "$row: a text waits")
        for (id in made) assertNull(layer.store.pages.page(account, id, null), "$row: kept under $id")
        for (id in made + "server-day") {
            assertEquals(page, layer.pages.read(id, null).content().markdown.trim(), "$row: read by $id")
        }
    }

    /** The copy kept under the server's id before the device knows that id; the made one holds "One / Two / Three". */
    private enum class ServersCopy(val base: String?, val local: String? = null) {
        ABSENT(null),
        BLANK(""),
        THEIRS("Theirs"),
        UNSENT("Theirs", "Theirs\n\nMine"),
    }

    private enum class Next { READ_SERVERS, READ_MADE, WRITE_MADE, WRITE_SERVERS, QUEUE_ENDS }

    private suspend fun TestScope.meets(copy: ServersCopy, next: Next) {
        val row = "$copy $next"
        val layer = layer()
        val offline = lines("One", "Two", "Three")
        server.put("server-day", copy.base.orEmpty())
        val etag = server.etag("server-day")
        val made = madeOffline(layer)
        queueAnotherChange(layer)
        layer.pages.write(made, offline, "", "", null).content()
        if (copy.base != null) {
            layer.store.pages.keep(account, KeptPage("server-day", copy.base, etag, copy.local))
        }
        val gate = creationAnswered(layer)

        val shown = copy.local ?: copy.base.orEmpty()
        val typed = if (shown.isEmpty()) "Typed" else "$shown and typed"
        when (next) {
            Next.READ_SERVERS -> layer.pages.read("server-day", null).content()
            Next.READ_MADE -> layer.pages.read(made, null).content()
            Next.WRITE_MADE -> layer.pages.write(made, "$offline and more", "", offline, null).content()
            Next.WRITE_SERVERS -> layer.pages.write("server-day", typed, etag, shown, null).content()
            Next.QUEUE_ENDS -> Unit
        }
        queueEnds(layer, gate)

        assertOnePage(layer, expected(copy, next, offline, shown, typed), listOf(made), row)
    }

    /** The page of one row: the lines of the made id's copy and those of the server's id, each as left last. */
    private fun expected(copy: ServersCopy, next: Next, offline: String, shown: String, typed: String): String {
        val page = when (next) {
            Next.WRITE_MADE -> listOf("$offline and more", shown)
            // On a page that was blank for both, the text that is written goes before the one that is there.
            Next.WRITE_SERVERS -> if (copy == ServersCopy.BLANK) listOf(typed, offline) else listOf(offline, typed)
            Next.READ_SERVERS, Next.READ_MADE, Next.QUEUE_ENDS -> listOf(offline, shown)
        }
        return page.filter { it.isNotEmpty() }.joinToString("\n\n")
    }

    @Test fun `a page made on the device is one with the copy under the server's id whatever comes next`() = runTest {
        val wrong = mutableListOf<String>()
        for (copy in ServersCopy.entries) {
            for (next in Next.entries) {
                try {
                    with(OfflinePagesTest()) { meets(copy, next) }
                } catch (failed: AssertionError) {
                    wrong += "$copy $next: ${failed.message}"
                }
            }
        }
        assertTrue(wrong.isEmpty(), "${wrong.size} rows:\n${wrong.joinToString("\n")}")
    }

    @Test fun `two pages the device made for one day are one with the texts of both`() = runTest {
        for (next in listOf(Next.READ_SERVERS, Next.READ_MADE, Next.WRITE_MADE, Next.QUEUE_ENDS)) {
            with(OfflinePagesTest()) {
                val layer = layer()
                val first = madeOffline(layer)
                val second = madeOffline(layer)
                assertTrue(first != second)
                queueAnotherChange(layer)
                layer.pages.write(first, "First window", "", "", null).content()
                layer.pages.write(second, "Second window", "", "", null).content()
                val gate = creationAnswered(layer)

                when (next) {
                    Next.READ_SERVERS -> layer.pages.read("server-day", null).content()
                    Next.READ_MADE -> layer.pages.read(second, null).content()
                    Next.WRITE_MADE ->
                        layer.pages.write(second, "Second window and more", "", "Second window", null).content()
                    Next.WRITE_SERVERS, Next.QUEUE_ENDS -> Unit
                }
                queueEnds(layer, gate)

                val typed = if (next == Next.WRITE_MADE) "Second window and more" else "Second window"
                assertOnePage(layer, lines("First window", typed), listOf(first, second), "$next")
            }
        }
    }

    @Test fun `two copies without a base are merged over a blank page and stay without one`() = runTest {
        val layer = layer()
        val made = madeOffline(layer)
        queueAnotherChange(layer)
        layer.pages.write(made, "Made", "", "", null).content()
        layer.store.pages.keep(account, KeptPage("server-day", null, null, "Kept without a base"))
        server.put("server-day", "Theirs")
        val gate = creationAnswered(layer)

        assertEquals(lines("Kept without a base", "Made"), layer.pages.localText(made, null))
        val met = checkNotNull(layer.store.pages.page(account, "server-day", null))
        assertNull(met.base)
        assertNull(met.etag)
        queueEnds(layer, gate)

        assertOnePage(layer, lines("Kept without a base", "Made", "Theirs"), listOf(made), "")
    }

    @Test fun `a text typed in a second window after a failed save stays when the page made offline is sent first`() =
        runTest {
            val layer = layer()
            val made = madeOffline(layer)
            queueAnotherChange(layer)
            layer.pages.write(made, "Diary offline", "", "", null).content()
            val gate = creationAnswered(layer)
            val opened = layer.pages.read("server-day", null).content()
            server.refusing = ApiResponse.Failure(FailureKind.UNAVAILABLE, 503)
            val typed = listOf(opened.markdown, "Mine").filter { it.isNotEmpty() }.joinToString("\n\n")
            val written = layer.pages.write("server-day", typed, opened.etag, opened.markdown, null)
            assertEquals(PageWrite.Kept, written.content())
            server.refusing = null
            // The files are listed by name, so the page of the made id is the first that is sent.
            assertTrue(keptFileName(null, made) < keptFileName(null, "server-day"))

            queueEnds(layer, gate)

            assertEquals(setOf("Diary offline", "Mine"), server.pages["server-day"].orEmpty().split("\n\n").toSet())
            assertOnePage(layer, lines("Diary offline", "Mine"), listOf(made), "")
        }

    @Test fun `typing goes on in the first window after a second one read the page by the server's id`() = runTest {
        val layer = layer()
        val made = madeOffline(layer)
        queueAnotherChange(layer)
        val offline = lines("One", "Two", "Three")
        layer.pages.write(made, offline, "", "", null).content()
        val gate = creationAnswered(layer)
        assertTrue(keptFileName(null, made) < keptFileName(null, "server-day"))
        layer.pages.read("server-day", null).content()

        layer.pages.write(made, "$offline and more", "", offline, null).content()
        assertEquals("$offline and more", server.pages["server-day"]?.trim())
        queueEnds(layer, gate)

        assertOnePage(layer, "$offline and more", listOf(made), "")
    }

    @Test fun `the unsent text of a page made offline is answered under both ids before the queue ends`() = runTest {
        val layer = layer()
        val made = madeOffline(layer)
        queueAnotherChange(layer)
        layer.pages.write(made, "Diary offline", "", "", null).content()
        layer.store.pages.keep(account, KeptPage("server-day", "", "\"v0\"", null))
        creationAnswered(layer)

        assertEquals("Diary offline", layer.pages.localText("server-day", null))
        assertEquals("Diary offline", layer.pages.localText(made, null))
    }

    @Test fun `a write that names a version meets a kept text without a base as a copy with that version`() = runTest {
        val layer = layer()
        server.put("server-day", lines("Theirs", "Also theirs"))
        val opened = layer.pages.read("server-day", null).content()
        val made = madeOffline(layer)
        queueAnotherChange(layer)
        layer.pages.write(made, "Diary offline", "", "", null).content()
        layer.store.clearAnswers()
        val gate = creationAnswered(layer)

        val typed = "${opened.markdown} and mine"
        layer.pages.write("server-day", typed, opened.etag, opened.markdown, null).content()
        queueEnds(layer, gate)

        assertOnePage(layer, lines("Diary offline", "Theirs", "Also theirs and mine"), listOf(made), "")
    }

    @Test fun `a page whose text cannot be carried is shown and not written until there is room`() = runTest {
        val layer = layer()
        val made = madeOffline(layer)
        queueAnotherChange(layer)
        layer.pages.write(made, "Diary offline", "", "", null).content()
        val gate = creationAnswered(layer)
        val folder = "${layer.store.root}/$account/pages"
        val old = "$folder/${keptFileName(null, made)}"
        val blocked = "$folder/${keptFileName(null, "server-day")}"
        // A directory that is not empty in place of the file: nothing can be written there.
        assertTrue(writeCacheFile("$blocked/inside", ""))

        assertEquals("Diary offline", layer.pages.read("server-day", null).content().markdown)
        assertEquals("Diary offline", layer.pages.localText("server-day", null))
        val written = layer.pages.write(made, "Diary offline and more", "", "Diary offline", null)
        assertEquals(FailureKind.UNAVAILABLE, written.failure())
        assertTrue(layer.pages.writeWaiting())
        assertTrue(readCacheFile(old).orEmpty().contains("Diary offline"))
        assertNull(server.pages["server-day"])

        deleteCachePath(blocked)
        layer.pages.write(made, "Diary offline and more", "", "Diary offline", null).content()
        queueEnds(layer, gate)
        assertOnePage(layer, "Diary offline and more", listOf(made), "")
    }

    /** The answers that leave a save on the device, and what the writer is told then. */
    private enum class Unsaved(val answer: ApiResponse.Failure) {
        UNANSWERED(ApiResponse.Failure(FailureKind.UNAVAILABLE, 503)),
        REFUSED(ApiResponse.Failure(FailureKind.REJECTED, 400)),
    }

    @Test fun `a page made offline that is carried while a save is on its way doubles nothing`() = runTest {
        for (unsaved in Unsaved.entries) {
            with(OfflinePagesTest()) {
                val layer = layer()
                val made = madeOffline(layer)
                queueAnotherChange(layer)
                layer.pages.write(made, "Diary offline", "", "", null).content()
                server.put("server-day", "Theirs")
                layer.store.pages.keep(account, KeptPage("server-day", "Theirs", "\"v1\"", null))
                server.down = false
                val answered = CompletableDeferred<Unit>().also { server.putGate = it }
                server.refusing = unsaved.answer
                val write = async { layer.pages.write("server-day", "Theirs one", "\"v1\"", "Theirs", null) }
                runCurrent()
                server.putGate = null
                val gate = creationAnswered(layer)
                layer.pages.localText(made, null)
                answered.complete(Unit)

                val written = write.await().content()
                val held = lines("Diary offline", "Theirs one")
                val document = if (unsaved == Unsaved.UNANSWERED) {
                    assertEquals(PageWrite.Merged("\"v1\"", held), written)
                    PageDocument(held, "\"v1\"")
                } else {
                    assertEquals(PageWrite.Refused(FailureKind.REJECTED), written)
                    PageDocument("Theirs one", "\"v1\"")
                }
                server.refusing = null
                val next = "${document.markdown} two"
                layer.pages.write("server-day", next, document.etag, document.markdown, null).content()
                queueEnds(layer, gate)
                assertOnePage(layer, lines("Diary offline", "Theirs one two"), listOf(made), "$unsaved")
            }
        }
    }

    @Test fun `a text written over a page that took in another text since it was read is not kept over it`() = runTest {
        val store = layer().store
        store.pages.keep(account, KeptPage("p1", "base", "e1", null, SPACE_A))
        store.pages.keep(account, KeptPage("p1", "base", "e1", "base\n\nbrought"))
        val read = checkNotNull(store.pages.page(account, "p1", SPACE_A))
        store.move(account, "p1", null, SPACE_A)

        val place = PagePlace(null, "p1", null, SPACE_A, read)
        assertNull(store.pages.keepWritten(account, read.copy(local = "typed"), "typed", place))

        assertEquals("base\n\nbrought", store.pages.page(account, "p1", SPACE_A)?.local)
    }

    @Test fun `a text written under an id the device made is not kept there once the server's id is known`() = runTest {
        val store = layer().store
        val create = ApiRequest(HttpMethod.Post, "/api/databases/d1/items", body = """{"properties":{"name":"T"}}""")
        val write = QueuedWrite.of("w1", create, "made", "2026-11-23T10:00:00Z")
        store.queue.append(account, write)
        store.pages.keep(account, KeptPage("made", null, null, "one"))
        val read = store.pages.gathered(account, "made", null)
        store.queue.complete(account, write, "p1")

        val page = checkNotNull(read.page)
        assertNull(store.pages.keepWritten(account, page.copy(local = "one two"), "one two", read))

        assertEquals("one", store.pages.gathered(account, "made", null).page?.local)
        assertNull(store.pages.page(account, "made", null))
    }

    @Test fun `a sent text the file could not take is merged and not replaced by the older one there`() = runTest {
        val store = layer().store
        store.pages.keep(account, KeptPage("p1", null, null, "Made"))
        val page = KeptPage("p1", "Theirs", "e1", "Made\n\nTheirs and mine")
        val sent = SentText(page.text, held = "Made", over = null)

        val rebased = store.pages.rebase(account, page, sent, PageDocument("Theirs\n\nLater", "e2"))

        assertEquals("Made\n\nTheirs and mine\n\nLater", rebased?.second?.text?.trim())
    }

    @Test fun `page files the app wrote before are read as one page with both unsent texts`() = runTest {
        val before = layer()
        val made = madeOffline(before)
        queueAnotherChange(before)
        fun file(itemId: String, base: String, etag: String, local: String) =
            """{"version":1,"account":"$account","itemId":"$itemId","base":$base,"etag":$etag,"local":"$local",""" +
                """"space":null,"order":1}"""
        val folder = "${before.store.root}/$account/pages"
        val files = mapOf(
            made to file(made, "null", "null", "Diary offline"),
            "server-day" to file("server-day", "\"Theirs\"", "\"\\\"v1\\\"\"", "Theirs\\n\\nMine"),
        )
        for ((itemId, text) in files) assertTrue(writeCacheFile("$folder/${keptFileName(null, itemId)}", text))
        server.put("server-day", "Theirs")

        val layer = layer()
        val gate = creationAnswered(layer)
        assertEquals(lines("Diary offline", "Theirs", "Mine"), layer.pages.localText(made, null))
        queueEnds(layer, gate)

        assertOnePage(layer, lines("Diary offline", "Theirs", "Mine"), listOf(made), "")
    }
}
