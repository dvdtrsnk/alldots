package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.ChangeKind
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RefusedChange
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val SCOPES = listOf(null, SPACE_A, SPACE_B)
private val ITEM = ApiRequest(HttpMethod.Get, "/api/items/i1")
private val LIST = ApiRequest(HttpMethod.Post, "/api/databases/d1/query", body = "{}")

private fun item(name: String) = """{"id":"i1","databaseId":"d1","properties":{"name":"$name"},"version":"v1"}"""

private fun nameIn(response: ApiResponse): String {
    val body = Json.parseToJsonElement(assertIs<ApiResponse.Success>(response).body).jsonObject
    val named = body["items"]?.jsonArray?.first()?.jsonObject ?: body
    return named.getValue("properties").jsonObject.getValue("name").jsonPrimitive.content
}

private fun members(space: String) = ApiRequest(HttpMethod.Get, "/api/spaces/$space/members")

/** More steps than forgetting a space takes, so an answer arrives before, during and after it. */
private const val ARRIVAL_STEPS = 24

private fun membersOf(name: String) = """{"members":[{"displayName":"$name","email":"$name@s.example"}]}"""

private fun renaming(id: String, name: String, space: String?) =
    ApiRequest(HttpMethod.Patch, "/api/items/$id", body = """{"properties":{"name":"$name"}}""", space = space)

/**
 * A server that holds the page of an item for each tenant and refuses a text written against another version than the
 * one it holds.
 */
private class TenantServer : QueueSender {
    val sent = mutableListOf<ApiRequest>()
    var down = false

    /** What answers a request in place of the page it is for; `null` leaves it to the page. */
    var instead: suspend (ApiRequest) -> ApiResponse? = { null }
    val pages = mutableMapOf<Pair<String?, String>, String>()
    private val versions = mutableMapOf<Pair<String?, String>, Int>()

    fun put(space: String?, itemId: String, markdown: String) {
        pages[space to itemId] = markdown
        versions[space to itemId] = (versions[space to itemId] ?: 0) + 1
    }

    fun etag(space: String?, itemId: String) = "\"${space.orEmpty().take(2)}v${versions[space to itemId] ?: 0}\""

    override fun account(): String = accountKey(QUEUE_SESSION)

    override fun session() = QUEUE_SESSION

    override suspend fun upload(account: String, path: String, body: RawBody): ApiResponse = error("No upload")

    override suspend fun send(account: String, request: ApiRequest): ApiResponse {
        sent += request
        return if (down) UNANSWERED else instead(request) ?: answered(request)
    }

    private fun answered(request: ApiRequest): ApiResponse {
        val itemId = request.path.removePrefix("/api/items/").removeSuffix("/page.md")
        val key = request.space to itemId
        val against = request.extraHeaders.firstOrNull { (name, _) -> name == "If-Match" }?.second
        return when {
            request.method == HttpMethod.Get ->
                ApiResponse.Success(200, pages[key].orEmpty(), etag(request.space, itemId))
            against != etag(request.space, itemId) -> failure(409, FailureKind.REJECTED)
            else -> {
                put(request.space, itemId, request.body.orEmpty())
                ApiResponse.Success(200, "{}", etag(request.space, itemId))
            }
        }
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class SpaceKeptDataTest : QueueReplayFixture() {
    private suspend fun readEach(layer: OfflineLayer, request: ApiRequest, answer: (String?) -> String) =
        SCOPES.associateWith { space ->
            layer.read(QUEUE_SESSION, request.copy(space = space)) { success(answer(space)) }
        }

    @Test fun `the same item path read in the personal tenant and in two spaces keeps three answers`() = runTest {
        val layer = layer()
        val transmitted = mutableListOf<String?>()
        SCOPES.forEach { space ->
            layer.read(QUEUE_SESSION, ITEM.copy(space = space)) {
                transmitted += it.space
                success(item(space ?: "personal"))
            }
        }
        assertEquals(SCOPES, transmitted)

        offline(layer)
        SCOPES.forEach { space ->
            val answer = layer.read(QUEUE_SESSION, ITEM.copy(space = space)) { UNANSWERED }
            assertEquals(space ?: "personal", nameIn(answer))
        }
        assertEquals(SCOPES, transmitted)
    }

    @Test fun `the personal key of a request is the one it always had and a space adds its own`() {
        assertEquals("""["GET","/api/items/i1",[],null]""", ITEM.key())
        assertEquals("""["GET","/api/items/i1",[],null,"$SPACE_A"]""", ITEM.copy(space = SPACE_A).key())
        assertEquals(listOf(null, SPACE_A), listOf(ITEM.key(), ITEM.copy(space = SPACE_A).key()).map(::requestSpaceOf))
    }

    @Test fun `an item opened without a connection is answered only from a copy of its own tenant`() = runTest {
        val layer = layer()
        layer.read(QUEUE_SESSION, LIST.copy(space = SPACE_A)) {
            success("""{"items":[${item("A")}],"nextCursor":null}""")
        }
        offline(layer)

        val own = layer.read(QUEUE_SESSION, ITEM.copy(space = SPACE_A)) { UNANSWERED }
        assertEquals("A", nameIn(own))
        assertIs<ApiResponse.Failure>(layer.read(QUEUE_SESSION, ITEM) { UNANSWERED })
        assertIs<ApiResponse.Failure>(layer.read(QUEUE_SESSION, ITEM.copy(space = SPACE_B)) { UNANSWERED })
    }

    @Test fun `a queued write of a space shows in its kept lists only and is replayed to its path`() = runTest {
        val layer = layer()
        readEach(layer, LIST) { """{"items":[${item("old")}],"nextCursor":null}""" }
        offline(layer)

        layer.write(patch.copy(space = SPACE_A))

        val shown = SCOPES.associateWith { space ->
            nameIn(layer.read(QUEUE_SESSION, LIST.copy(space = space)) { UNANSWERED })
        }
        assertEquals(mapOf(null to "old", SPACE_A to "A", SPACE_B to "old"), shown)

        val sender = FakeSender(account)
        layer.writes.attach(sender)
        runCurrent()
        assertEquals(listOf(SPACE_A to "/api/items/i1"), sender.sent.map { it.space to it.path })
        assertTrue(layer.queued().writes.isEmpty())
    }

    @Test fun `a queued write keeps its space across a restart`() = runTest {
        val layer = layer()
        offline(layer)
        layer.write(patch.copy(space = SPACE_B))

        val restarted = layer()
        assertEquals(listOf(SPACE_B), restarted.queued().writes.map { it.space })
    }

    @Test fun `a page of a space is kept and saved under its space and the personal page of that id stays`() = runTest {
        val server = TenantServer().apply {
            put(null, "p1", "personal")
            put(SPACE_A, "p1", "space A")
        }
        val layer = layer().also { it.writes.attach(server) }

        assertEquals("personal", layer.pages.read("p1", null).content().markdown)
        assertEquals("space A", layer.pages.read("p1", SPACE_A).content().markdown)
        assertEquals(listOf(null to "GET", SPACE_A to "GET"), server.sent.map { it.space to it.method.value })

        val written = layer.pages.write("p1", "space A edited", server.etag(SPACE_A, "p1"), "space A", SPACE_A)
        assertIs<RepositoryResult.Content<*>>(written)
        assertEquals("space A edited", server.pages[SPACE_A to "p1"])
        assertEquals("personal", server.pages[null to "p1"])

        offline(layer)
        assertEquals("personal", layer.pages.read("p1", null).content().markdown)
        assertEquals("space A edited", layer.pages.read("p1", SPACE_A).content().markdown)
        assertNull(layer.store.pages.page(account, "p1", SPACE_B))
    }

    @Test fun `what the device kept of a lost space is deleted and the other tenants keep theirs`() = runTest {
        val server = TenantServer().apply { SCOPES.forEach { put(it, "p1", "page of ${it ?: "personal"}") } }
        val layer = layer().also { it.writes.attach(server) }
        readEach(layer, ITEM) { item(it ?: "personal") }
        SCOPES.forEach { layer.pages.read("p1", it) }
        server.down = true
        offline(layer)
        layer.write(patch.copy(space = SPACE_A))
        layer.write(patch.copy(space = SPACE_B))
        val inFlight = layer.queued().writes.single { it.space == SPACE_A }

        layer.forgetSpaces(account, setOf(SPACE_A))

        val kept = SCOPES.associateWith { space ->
            layer.store.answers.answer(account, ITEM.copy(space = space).key()) != null
        }
        assertEquals(mapOf(null to true, SPACE_A to false, SPACE_B to true), kept)
        val pages = SCOPES.associateWith { space -> layer.store.pages.page(account, "p1", space) != null }
        assertEquals(mapOf(null to true, SPACE_A to false, SPACE_B to true), pages)
        assertEquals(setOf(SPACE_B), layer.keptSpaces(account))

        val queue = layer.queued()
        assertEquals(listOf(SPACE_B), queue.writes.map { it.space })
        assertEquals(listOf(SPACE_A to FailureKind.NOT_FOUND), queue.failures.map { it.write?.space to it.kind })
        assertEquals(1, layer.writes.status.value.failures.size)
        assertNotNull(layer.store.queue.state(account))

        // A replay that was sending the write while its space was lost refuses it once more.
        val refusedAgain = QueuedWriteFailure("PATCH", FailureKind.NOT_FOUND, "2026-12-19T10:00:00Z", write = inFlight)
        assertEquals(1, layer.store.queue.drop(account, inFlight, refusedAgain)?.failures?.size)
    }

    @Test fun `dropping a space returns the ids of the writes it removed from the queue it found`() = runTest {
        val server = TenantServer().apply { down = true }
        val layer = layer().also { it.writes.attach(server) }
        offline(layer)
        layer.write(patch.copy(space = SPACE_A))
        layer.write(patch.copy(space = SPACE_B))
        val queued = layer.queued().writes.single { it.space == SPACE_A }

        val (next, removed) = assertNotNull(layer.store.forgetSpace(account, SPACE_A, FailureKind.NOT_FOUND, "at"))

        assertEquals(listOf(queued.id), removed)
        assertEquals(listOf(SPACE_B), next.writes.map { it.space })
        val (_, none) = assertNotNull(layer.store.forgetSpace(account, SPACE_A, FailureKind.NOT_FOUND, "at"))
        assertEquals(emptyList(), none)
    }

    @Test fun `the members list of a lost space is gone from memory and disk and another space keeps its own`() =
        runTest {
            val layer = layer()
            layer.read(QUEUE_SESSION, members(SPACE_A)) { success(membersOf("anna")) }
            layer.read(QUEUE_SESSION, members(SPACE_B)) { success(membersOf("boris")) }
            assertEquals(setOf(SPACE_A, SPACE_B), layer.keptSpaces(account))

            layer.forgetSpaces(account, setOf(SPACE_A))

            val answers = "${layer.store.root}/$account/answers"
            val files = listCacheDirectory(answers).mapNotNull { readCacheFile("$answers/$it") }
            assertFalse(files.any { "anna" in it }, "a file still holds the members of the lost space")
            listOf(layer, layer()).forEach { each ->
                offline(each)
                assertIs<ApiResponse.Failure>(each.read(QUEUE_SESSION, members(SPACE_A)) { UNANSWERED })
                val kept = each.read(QUEUE_SESSION, members(SPACE_B)) { UNANSWERED }
                assertEquals(membersOf("boris"), assertIs<ApiResponse.Success>(kept).body)
            }
        }

    @Test fun `an answer that arrives while its space is forgotten is gone or the next list read finds the space`() =
        runTest {
            val layer = layer()
            repeat(ARRIVAL_STEPS) { step ->
                layer.read(QUEUE_SESSION, ITEM.copy(space = SPACE_A)) { success(item("theirs")) }
                launch {
                    repeat(step) { yield() }
                    val answer = KeptAnswer(200, membersOf("anna"), null)
                    layer.store.answers.keep(account, members(SPACE_A).key(), answer)
                }
                launch { layer.forgetSpaces(account, setOf(SPACE_A)) }
                runCurrent()

                val kept = layer.store.answers.answer(account, members(SPACE_A).key())
                assertEquals(if (kept == null) emptySet() else setOf(SPACE_A), layer.keptSpaces(account), "$step")
                layer.forgetSpaces(account, setOf(SPACE_A))
            }
        }

    @Test fun `a purge of records keeps every page with a text the server does not hold`() = runTest {
        val layer = layer()
        val record = "00000000-0000-0000-0000-000000000001"
        val subpage = "00000000-0000-0000-0000-000000000002"
        val written = "00000000-0000-0000-0000-000000000003"
        layer.read(QUEUE_SESSION, ITEM.copy(space = SPACE_A)) {
            success("""{"id":"$record","sharedRecord":{"userId":"u1"}}""")
        }
        val links = "[sub](alldots://item/$subpage) [notes](alldots://item/$written)"
        layer.store.pages.keep(account, KeptPage(record, links, "e1", null, SPACE_A))
        layer.store.pages.keep(account, KeptPage(subpage, "values", "e1", null, SPACE_A))
        layer.store.pages.keep(account, KeptPage(written, "base", "e1", "typed offline", SPACE_A))

        layer.dropMail(account, SPACE_A, MailGone.All)

        val kept = listOf(record, subpage, written).map { layer.store.pages.page(account, it, SPACE_A)?.local }
        assertEquals(listOf(null, null, "typed offline"), kept)
        assertNull(layer.store.pages.page(account, record, SPACE_A))
        assertNull(layer.store.pages.page(account, subpage, SPACE_A))
    }

    @Test fun `an answer on its way when something of its space is gone is not kept`() = runTest {
        val layer = layer()
        val conversation = ApiRequest(HttpMethod.Get, "/api/mail/threads/t1", space = SPACE_A)
        val gone = listOf(MailGone.All, MailGone.Named(setOf("t1")))
        gone.forEach { what ->
            val answer = CompletableDeferred<Unit>()
            val read = async {
                layer.read(QUEUE_SESSION, conversation) { success("{\"threadId\":\"t1\"}").also { answer.await() } }
            }
            runCurrent()

            layer.dropMail(account, SPACE_A, what)
            answer.complete(Unit)
            read.await()

            assertNull(layer.store.answers.answer(account, conversation.key()), "$what")
        }
    }

    @Test fun `an answer of a request that went out before its space was lost is not kept`() = runTest {
        val server = TenantServer().apply { put(SPACE_A, "p1", "Plan") }
        val layer = layer().also { it.writes.attach(server) }
        val answer = CompletableDeferred<Unit>()
        server.instead = { null.also { answer.await() } }
        val reads = listOf(members(SPACE_A) to membersOf("anna"), ITEM.copy(space = SPACE_A) to item("theirs"))
            .map { (request, body) ->
                async { layer.read(QUEUE_SESSION, request) { success(body).also { answer.await() } } }
            } + async { layer.pages.read("p1", SPACE_A) }
        runCurrent()

        layer.forgetSpaces(account, setOf(SPACE_A))
        answer.complete(Unit)
        reads.awaitAll()

        assertTrue(layer.keptSpaces(account).isEmpty())
        assertNull(layer.store.answers.answer(account, members(SPACE_A).key()))
        assertNull(layer.store.pages.page(account, "p1", SPACE_A))
        layer.read(QUEUE_SESSION, members(SPACE_A)) { success(membersOf("anna")) }
        assertEquals(setOf(SPACE_A), layer.keptSpaces(account), "a member again")
    }

    @Test fun `no acknowledged write of a lost space stays in the queue file and the others keep their numbers`() =
        runTest {
            val sender = FakeSender(account)
            val layer = layer().also { it.writes.attach(sender) }
            layer.write(renaming("i1", "mine", null))
            layer.write(renaming("i1", "acknowledged before", SPACE_A))
            layer.write(renaming("i1", "theirs", SPACE_B))
            runCurrent()
            assertEquals(listOf(null, SPACE_A, SPACE_B), layer.queued().settled.map { it.write.space })
            val answer = CompletableDeferred<Unit>()
            sender.answer = { success().also { answer.await() } }
            layer.write(renaming("i1", "acknowledged after", SPACE_A))
            layer.write(renaming("i1", "still waiting", SPACE_A))
            runCurrent()

            layer.forgetSpaces(account, setOf(SPACE_A))
            answer.complete(Unit)
            runCurrent()

            val queue = layer().queued()
            assertEquals(listOf(null to 1L, SPACE_B to 3L), queue.settled.map { it.write.space to it.seq })
            assertEquals(4L, queue.acknowledged)
            assertFalse("acknowledged before" in queueFile(layer))
            assertEquals(2, queue.failures.count { it.write?.space == SPACE_A && it.kind == FailureKind.NOT_FOUND })
            assertTrue(queue.writes.isEmpty())
        }

    @Test fun `a saved page of a space waits on the device and the server gets the text last shown`() = runTest {
        val server = TenantServer()
        val layer = layer().also { it.writes.attach(server) }
        val unanswered = listOf(503, 429).map { failure(it, FailureKind.UNAVAILABLE) } + UNANSWERED
        unanswered.forEachIndexed { index, answer ->
            val page = "p$index"
            server.put(SPACE_A, page, "Plan")
            val opened = layer.pages.read(page, SPACE_A).content()
            server.instead = { answer }

            typed(layer, page, opened)

            server.instead = { null }
            layer.pages.writeWaiting()
            assertEquals("Plan b", server.pages[SPACE_A to page], "after $answer")
            assertNull(layer.pages.localText(page, SPACE_A))
        }
    }

    @Test fun `a page of an item that waits in the queue of its space is kept until the item is created`() = runTest {
        val server = TenantServer()
        val layer = layer()
        offline(layer)
        layer.write(create.copy(space = SPACE_A))
        val made = assertNotNull(layer.queued().writes.single().newId)

        typed(layer.also { it.writes.attach(server.apply { down = true }) }, made, PageDocument("", ""))

        server.down = false
        server.instead = { request ->
            success("""{"id":"i9","version":"v1"}""").takeIf { request.method == HttpMethod.Post }
        }
        layer.writes.replaySoon()
        runCurrent()
        assertEquals("Plan b", server.pages[SPACE_A to "i9"])
    }

    /** Types "Plan a", "Plan a b" and "Plan b" into the page [opened], each save against the text shown before it. */
    private suspend fun typed(layer: OfflineLayer, page: String, opened: PageDocument) {
        listOf("Plan a", "Plan a b", "Plan b").fold(opened.markdown) { shown, text ->
            val saved = layer.pages.write(page, text, opened.etag, shown, SPACE_A).content()
            assertEquals(PageWrite.Kept, saved, "$page: $text")
            text
        }
    }

    @Test fun `a page another member writes while a save of it is under way is read again`() = runTest {
        val server = TenantServer().apply { put(SPACE_A, "p1", "Plan") }
        val layer = layer().also { it.writes.attach(server) }
        val page = layer.pages.read("p1", SPACE_A).content()
        val answer = CompletableDeferred<Unit>()
        server.instead = { request ->
            if (request.method == HttpMethod.Put) {
                server.put(SPACE_A, "p1", "Plan mine")
                success("{}").copy(etag = server.etag(SPACE_A, "p1")).also { answer.await() }
            } else {
                null
            }
        }
        val saving = async { layer.pages.write("p1", "Plan mine", page.etag, "Plan", SPACE_A).content() }
        runCurrent()
        server.put(SPACE_A, "p1", "Plan of Eva")
        layer.frameArrived(SyncFrame.PageChanged("p1").keptChange(SPACE_A))
        answer.complete(Unit)

        assertIs<PageWrite.Saved>(saving.await())
        assertEquals("Plan of Eva", layer.pages.read("p1", SPACE_A).content().markdown)
    }

    @Test fun `a change of one tenant makes stale only the pages it names there`() = runTest {
        val server = TenantServer()
        val layer = layer().also { it.writes.attach(server) }
        val pages = listOf(SPACE_A to "p1", SPACE_A to "p2", SPACE_B to "p1", null to "p1")
        val frame = SyncFrame.PageChanged("p1")
        val nothing = keptChangeOf(emptyList())
        val changed = listOf(SyncChangeDto("doc", itemId = "p1"))
        val named = listOf(SPACE_A to "p1")
        val cases = listOf<Triple<String, List<Pair<String?, String>>, suspend () -> Unit>>(
            Triple("a frame of A", named) { layer.frameArrived(frame.keptChange(SPACE_A)) },
            Triple("a catch-up of A", named) { layer.connected(nothing, listOf(keptChangeOf(changed, SPACE_A))) },
            Triple("a reset of A", listOf(SPACE_A to "p1", SPACE_A to "p2")) {
                layer.connected(nothing, listOf(KeptChange.Everything.inSpace(SPACE_A)))
            },
            Triple("a personal frame", listOf(null to "p1")) { layer.frameArrived(frame.keptChange()) },
            Triple("a personal catch-up", listOf(null to "p1")) { layer.connected(keptChangeOf(changed)) },
            Triple("a frame naming nothing", emptyList()) { layer.frameArrived(SyncFrame.SummaryChanged.keptChange()) },
        )
        pages.forEach { (space, page) -> server.put(space, page, "first") }
        pages.forEach { (space, page) -> layer.pages.read(page, space) }

        cases.forEach { (name, stale, change) ->
            pages.forEach { (space, page) -> server.put(space, page, "after $name") }
            val before = pages.associateWith { (space, page) -> layer.store.pages.page(account, page, space)?.base }
            server.sent.clear()

            change()

            pages.forEach { tenantPage ->
                val (space, page) = tenantPage
                val expected = if (tenantPage in stale) "after $name" else before[tenantPage]
                assertEquals(expected, layer.pages.read(page, space).content().markdown, "$name: $page in $space")
            }
            assertEquals(stale, server.sent.map { it.space to it.path.split("/")[3] }, name)
            assertTrue(server.sent.all { it.method == HttpMethod.Get }, name)
        }
    }
}

private val APPROVAL_REQUIRED =
    ApiResponse.Failure(FailureKind.UNAUTHORIZED, 403, """{"error":{"code":"approval_required","message":"no"}}""")

private val READ_ONLY =
    ApiResponse.Failure(FailureKind.UNAUTHORIZED, 403, """{"error":{"code":"space_read_only","message":"no"}}""")

/** A member who edits the page p1 of space A, called Trip, is made a viewer and later an editor again. */
@OptIn(ExperimentalCoroutinesApi::class)
class SpacePageRefusedTest : QueueReplayFixture() {
    private val server = TenantServer().apply { put(SPACE_A, "p1", "Plan") }
    private val trip = """{"id":"p1","databaseId":"d1","properties":{"name":"Trip"},"version":"v1"}"""

    private suspend fun opened(layer: OfflineLayer): PageDocument {
        layer.writes.attach(server)
        layer.read(QUEUE_SESSION, ApiRequest(HttpMethod.Get, "/api/items/p1", space = SPACE_A)) { success(trip) }
        return layer.pages.read("p1", SPACE_A).content()
    }

    private fun answerSaves(answer: ApiResponse?) {
        server.instead = { request -> answer?.takeIf { request.method == HttpMethod.Put } }
    }

    private suspend fun OfflineLayer.save(text: String, page: PageDocument, space: String? = SPACE_A) =
        pages.write("p1", text, page.etag, page.markdown, space)

    private fun saves() = server.sent.filter { it.method == HttpMethod.Put }

    private suspend fun OfflineLayer.refused() = status.first().refused

    /** Each way a waiting or a new text of the page reaches the server, up to the refusal. */
    private val writers = mapOf<String, suspend (OfflineLayer, PageDocument) -> Unit>(
        "an editor" to { layer, page ->
            answerSaves(READ_ONLY)
            assertEquals(RepositoryResult.Failure(FailureKind.UNAUTHORIZED), layer.save("Plan mine", page))
        },
        "a background write" to { layer, page ->
            answerSaves(failure(503, FailureKind.UNAVAILABLE))
            assertEquals(PageWrite.Kept, layer.save("Plan mine", page).content())
            answerSaves(READ_ONLY)
            layer.pages.writeWaiting()
        },
        "a read that writes first" to { layer, page ->
            answerSaves(failure(503, FailureKind.UNAVAILABLE))
            assertEquals(PageWrite.Kept, layer.save("Plan mine", page).content())
            answerSaves(READ_ONLY)
            layer.frameArrived()
            assertEquals("Plan of Eva", layer.pages.read("p1", SPACE_A).content().markdown)
        },
    )

    @Test fun `a text refused for a viewer leaves the page and is listed among the refused changes`() = runTest {
        writers.forEach { (writer, writes) ->
            val layer = layer()
            val page = opened(layer)
            server.put(SPACE_A, "p1", "Plan of Eva")

            writes(layer, page)
            val sent = saves().size

            assertEquals("Plan of Eva", layer.pages.read("p1", SPACE_A).content().markdown, writer)
            assertNull(layer.pages.localText("p1", SPACE_A), writer)
            val listed = layer.refused().single()
            val expected =
                RefusedChange(listed.id, "Trip", ChangeKind.CHANGED, FailureKind.REJECTED, text = "Plan mine")
            assertEquals(expected, listed, writer)

            answerSaves(null)
            layer.pages.writeWaiting()
            layer.frameArrived()
            assertEquals("Plan of Eva", layer.pages.read("p1", SPACE_A).content().markdown, writer)
            server.down = true
            offline(layer)
            assertEquals("Plan of Eva", layer.pages.read("p1", SPACE_A).content().markdown, writer)
            assertEquals(sent, saves().size, writer)
            assertEquals("Plan of Eva", server.pages[SPACE_A to "p1"], writer)

            server.down = false
            server.put(SPACE_A, "p1", "Plan")
            layer.forgetFailures()
            layer.forgetSpaces(account, setOf(SPACE_A))
        }
    }

    @Test fun `a read that writes first answers the base when the server cannot be reached after the refusal`() =
        runTest {
            val layer = layer()
            val page = opened(layer)
            answerSaves(failure(503, FailureKind.UNAVAILABLE))
            layer.save("Plan mine", page)
            layer.frameArrived()
            var reads = 0
            // The read before the save is answered, the one after the refusal is not.
            server.instead = { if (it.method == HttpMethod.Put) READ_ONLY else UNANSWERED.takeIf { ++reads > 1 } }

            assertEquals(page, layer.pages.read("p1", SPACE_A).content())
            assertNull(layer.pages.localText("p1", SPACE_A))
        }

    @Test fun `a page has one refused text and a later one takes its place`() = runTest {
        server.put(SPACE_B, "p1", "Plan of B")
        val layer = layer()
        val page = opened(layer)
        answerSaves(READ_ONLY)
        layer.save("Plan first", page)
        layer.save("Plan of mine", layer.pages.read("p1", SPACE_B).content(), SPACE_B)

        layer.save("Plan second", page)

        val texts = layer.queued().failures.map { it.write?.space to it.write?.body }
        assertEquals(listOf(SPACE_B to "Plan of mine", SPACE_A to "Plan second"), texts)
        assertEquals(2, layer.refused().size)
    }

    @Test fun `closing the editor after a refusal keeps what was typed before it without a connection`() = runTest {
        val base = "Plan\n"
        val milk = "Plan\n\nMilk\n"
        val eggs = "Plan\n\nMilk\n\nEggs\n"
        val routes = mapOf<String, suspend (OfflineLayer, PageDocument) -> Unit>(
            "the save is refused" to { layer, page -> layer.save(eggs, page.copy(markdown = milk)) },
            "a background write is refused" to { layer, _ -> layer.pages.writeWaiting() },
        )
        routes.forEach { (route, refused) ->
            server.put(SPACE_A, "p1", base)
            val layer = layer()
            val page = opened(layer)
            answerSaves(failure(503, FailureKind.UNAVAILABLE))
            assertEquals(PageWrite.Kept, layer.save(milk, page).content())
            answerSaves(READ_ONLY)
            refused(layer, page)

            layer.save(eggs, page.copy(markdown = milk))

            assertEquals(listOf<String?>(eggs), layer.queued().failures.map { it.write?.body }, route)
            assertNull(layer.pages.localText("p1", SPACE_A), route)
            layer.forgetSpaces(account, setOf(SPACE_A))
            layer.writes.forgetFailures()
        }
    }

    @Test fun `an editor open over a refusal keeps what was typed before it when the page changed since`() = runTest {
        val milk = "Plan\n\nMilk\n"
        val trip = "Trip plan\n"
        val anew: suspend (OfflineLayer) -> OfflineLayer = { layer().also { it.writes.attach(server) } }
        val lost: suspend (OfflineLayer) -> OfflineLayer = { layer ->
            answerSaves(UNANSWERED)
            layer.also { it.pages.writeWaiting() }
        }
        // What happens between the change of the other person and the refusal.
        val rows = mapOf<String, List<suspend (OfflineLayer) -> OfflineLayer>>(
            "nothing" to emptyList(),
            "the app starts again" to listOf(anew),
            "another save without an answer" to listOf(lost),
            "two saves without an answer, each after a start" to listOf(anew, lost, anew, lost, anew),
        )
        rows.forEach { (between, steps) ->
            listOf(true, false).forEach { isChangedFirst ->
                val row = "$between, changed ${if (isChangedFirst) "before" else "after"} the refusal"
                server.put(SPACE_A, "p1", "Plan\n")
                var layer = layer()
                val page = opened(layer)
                answerSaves(UNANSWERED)
                layer.save(milk, page)
                if (isChangedFirst) server.put(SPACE_A, "p1", trip)
                steps.forEach { layer = it(layer) }
                answerSaves(READ_ONLY)
                layer.pages.writeWaiting()
                server.put(SPACE_A, "p1", trip)
                layer.frameArrived()
                assertEquals(trip, layer.pages.read("p1", SPACE_A).content().markdown, row)

                layer.save("Plan\n\nMilk\n\nEggs\n", page.copy(markdown = milk))

                val listed = assertNotNull(layer.queued().failures.single().write)
                assertEquals("Trip plan\n\nMilk\n\nEggs", listed.body, row)
                assertEquals(listOf(listOf("If-Match", server.etag(SPACE_A, "p1"))), listed.headers, row)
                layer.forgetSpaces(account, setOf(SPACE_A))
                layer.writes.forgetFailures()
            }
        }
    }

    @Test fun `an editor goes on from the version of its own merge`() = runTest {
        for (isMergedByEditor in listOf(true, false)) {
            server.put(SPACE_A, "p1", "Plan")
            val layer = layer()
            var editor = opened(layer)
            suspend fun types(word: String) {
                val text = editor.markdown + "\n\n$word"
                editor = when (val written = layer.save(text, editor)) {
                    is RepositoryResult.Failure -> editor.copy(markdown = text)
                    is RepositoryResult.Content -> when (val done = written.value) {
                        is PageWrite.Saved -> PageDocument(text, done.etag)
                        is PageWrite.Merged -> PageDocument(done.markdown, done.etag)
                        PageWrite.Kept, is PageWrite.Refused, PageWrite.Conflict -> editor.copy(markdown = text)
                    }
                }
            }
            storesWithoutAnswer()
            types("Milk")
            if (!isMergedByEditor) {
                answerSaves(UNANSWERED)
                types("Eggs")
                storesWithoutAnswer()
                layer.pages.writeWaiting()
            } else {
                types("Eggs")
            }
            answerSaves(UNANSWERED)
            types("Bread")
            answerSaves(READ_ONLY)
            layer.pages.writeWaiting()

            types("Salt")

            val listed = layer.queued().failures.single().write?.body.orEmpty().lines().filter { it.isNotBlank() }
            assertEquals(listOf("Plan", "Milk", "Eggs", "Bread", "Salt"), listed, "$isMergedByEditor")
            layer.forgetSpaces(account, setOf(SPACE_A))
            layer.writes.forgetFailures()
        }
    }

    /** The server takes each save that names its version, and no answer to it arrives. */
    private fun storesWithoutAnswer() {
        server.instead = { request ->
            if (request.method == HttpMethod.Put && "If-Match" to server.etag(SPACE_A, "p1") in request.extraHeaders) {
                server.put(SPACE_A, "p1", request.body.orEmpty())
                UNANSWERED
            } else {
                null
            }
        }
    }

    @Test fun `a read before a save without an answer does not start the next try`() = runTest {
        val layer = layer()
        val page = opened(layer)
        answerSaves(UNANSWERED)
        layer.save("Plan mine", page)
        server.sent.clear()
        // A loop ends when the reads stop too, so the test fails and does not hang.
        server.instead = { request ->
            UNANSWERED.takeIf { request.method == HttpMethod.Put || server.sent.size > ARRIVAL_STEPS }
        }

        layer.pages.writeWaiting()
        runCurrent()

        assertEquals(listOf(HttpMethod.Get, HttpMethod.Put), server.sent.map { it.method })
        assertEquals("Plan mine", layer.pages.localText("p1", SPACE_A))
    }

    @Test fun `a text sent again that is refused after a newer one does not take its place`() = runTest {
        val layer = layer()
        val page = opened(layer)
        answerSaves(READ_ONLY)
        layer.save("Plan older", page)
        answerSaves(failure(503, FailureKind.UNAVAILABLE))
        layer.retry(layer.refused().single().id)
        runCurrent()
        assertEquals(listOf<String?>("Plan older"), layer.queued().writes.map { it.body })
        answerSaves(READ_ONLY)
        layer.save("Plan newer", page)

        layer.writes.replaySoon()
        runCurrent()

        assertTrue(layer.queued().writes.isEmpty())
        assertEquals(listOf<String?>("Plan newer"), layer.queued().failures.map { it.write?.body })
        layer.retry(layer.refused().single().id)
        runCurrent()
        assertEquals(listOf<String?>("Plan newer"), layer.queued().failures.map { it.write?.body })
    }

    @Test fun `what an open editor deletes stays deleted after a later text of a refused page was saved`() = runTest {
        listOf("listed", "sent again meanwhile").forEach { refused ->
            server.put(SPACE_A, "p1", "Plan\n")
            val layer = layer()
            val page = opened(layer)
            answerSaves(READ_ONLY)
            layer.save("Plan\n\nEggs\n", page)
            val answer = CompletableDeferred<Unit>()
            if (refused != "listed") {
                server.instead = { request -> answer.await().let { READ_ONLY.takeIf { request.body != null } } }
                layer.retry(layer.refused().single().id)
                runCurrent()
            }
            val milk = "Plan\n\nMilk\n"
            answerSaves(failure(503, FailureKind.UNAVAILABLE))
            assertEquals(PageWrite.Kept, layer.save(milk, page).content(), refused)
            answerSaves(null)
            layer.pages.writeWaiting()
            assertEquals(milk, server.pages[SPACE_A to "p1"], refused)
            answer.complete(Unit)
            runCurrent()
            assertEquals(1, layer.refused().size, refused)

            layer.save("Plan\n", page.copy(markdown = milk))

            assertEquals("Plan", server.pages[SPACE_A to "p1"]?.trim(), refused)
            layer.forgetSpaces(account, setOf(SPACE_A))
            layer.writes.forgetFailures()
        }
    }

    @Test fun `a text typed while the answers are cleared stays on the device`() = runTest {
        repeat(ARRIVAL_STEPS) { step ->
            val layer = layer()
            val page = opened(layer)
            answerSaves(failure(503, FailureKind.UNAVAILABLE))

            val saving = launch { layer.save("Plan mine", page) }
            repeat(step) { yield() }
            layer.store.clearAnswers()
            runCurrent()
            saving.join()

            assertEquals("Plan mine", layer.pages.localText("p1", SPACE_A), "$step")
            layer.forgetSpaces(account, setOf(SPACE_A))
        }
    }

    @Test fun `a page saved or merged while its space is lost is not kept again`() = runTest {
        val routes = mapOf<String, (ApiRequest) -> ApiResponse?>(
            "saved" to { request -> success().takeIf { request.method == HttpMethod.Put } },
            "merged" to { request -> failure(409, FailureKind.REJECTED).takeIf { request.method == HttpMethod.Put } },
        )
        routes.forEach { (route, answers) ->
            val layer = layer()
            val page = opened(layer)
            val answer = CompletableDeferred<Unit>()
            server.instead = { request -> answer.await().let { answers(request) } }
            val saving = async { layer.save("Plan mine", page) }
            runCurrent()

            layer.forgetSpaces(account, setOf(SPACE_A))
            answer.complete(Unit)
            saving.await()

            assertNull(layer.store.pages.page(account, "p1", SPACE_A), route)
            assertTrue(layer.keptSpaces(account).isEmpty(), route)
        }
    }

    @Test fun `a text typed on the server's text is merged with a newer one after an earlier refusal`() = runTest {
        server.put(SPACE_A, "p1", "Plan\n")
        val layer = layer()
        val page = opened(layer)
        answerSaves(READ_ONLY)
        layer.save("Plan\n\nMilk\n", page)
        answerSaves(null)
        server.put(SPACE_A, "p1", "Trip plan\n")
        layer.frameArrived()
        layer.pages.read("p1", SPACE_A)

        assertIs<PageWrite.Merged>(layer.save("Plan\n\nEggs\n", page).content())

        assertEquals("Trip plan\n\nEggs", server.pages[SPACE_A to "p1"])
    }

    @Test fun `a text kept for an item the device made is refused under the id the server gave it`() = runTest {
        val layer = layer().also { it.writes.attach(server) }
        val create = ApiRequest(HttpMethod.Post, "/api/databases/d1/items", body = "{}", space = SPACE_A)
        val made = CompletableDeferred<Unit>()
        server.instead = { request ->
            when (request.method) {
                HttpMethod.Post -> success("""{"id":"i9","version":"v1"}""").also { made.await() }
                HttpMethod.Put -> READ_ONLY
                else -> null
            }
        }
        layer.write(create)
        val id = assertNotNull(layer.queued().writes.single().newId)
        assertEquals(PageWrite.Kept, layer.pages.write(id, "Plan mine", "", "", SPACE_A).content())
        val opened = KeptPage(id, "", server.etag(SPACE_A, "i9"), "Plan mine", SPACE_A)
        layer.store.pages.keep(account, opened)
        layer.writes.afterReplay = {}
        made.complete(Unit)
        runCurrent()

        assertEquals("", layer.pages.read(id, SPACE_A).content().markdown)

        val refused = assertNotNull(layer.queued().failures.single().write)
        assertEquals("/api/items/i9/page.md" to "Plan mine", refused.path to refused.body)
        assertNull(layer.store.pages.page(account, id, SPACE_A))
        assertNull(layer.pages.localText(id, SPACE_A))
    }

    @Test fun `a refusal is told also when the reader that found it went away`() = runTest {
        repeat(ARRIVAL_STEPS) { step ->
            val layer = layer()
            val page = opened(layer)
            answerSaves(failure(503, FailureKind.UNAVAILABLE))
            layer.save("Plan mine", page)
            answerSaves(READ_ONLY)
            layer.frameArrived()

            val reading = launch { layer.pages.read("p1", SPACE_A) }
            repeat(step) { yield() }
            reading.cancel()
            runCurrent()

            val waits = layer.pages.localText("p1", SPACE_A) != null
            assertEquals(if (waits) 0 else 1, layer.refused().size, "$step")
            layer.forgetSpaces(account, setOf(SPACE_A))
            layer.writes.forgetFailures()
        }
    }

    @Test fun `a refused text sent again goes against the version it was written for`() = runTest {
        val layer = layer()
        val page = opened(layer)
        answerSaves(READ_ONLY)
        layer.save("Plan mine", page)
        layer.retry(layer.refused().single().id)
        runCurrent()
        assertEquals(listOf(FailureKind.REJECTED), layer.refused().map { it.reason })

        answerSaves(null)
        server.put(SPACE_A, "p1", "Plan of Eva")
        layer.retry(layer.refused().single().id)
        runCurrent()

        val last = saves().last()
        assertEquals("Plan mine" to listOf("If-Match" to page.etag), last.body to last.extraHeaders)
        assertEquals("Plan of Eva", server.pages[SPACE_A to "p1"])
        val listed = layer.refused().single()
        assertEquals(
            RefusedChange(listed.id, "Trip", ChangeKind.CHANGED, FailureKind.REJECTED, text = "Plan mine"),
            listed,
        )
    }

    @Test fun `a refused text sent again by an editor to an unchanged page is saved and read back`() = runTest {
        val layer = layer()
        val page = opened(layer)
        answerSaves(READ_ONLY)
        layer.save("Plan mine", page)
        assertEquals("Plan", layer.pages.read("p1", SPACE_A).content().markdown)

        answerSaves(null)
        layer.retry(layer.refused().single().id)
        runCurrent()

        assertEquals("Plan mine", server.pages[SPACE_A to "p1"])
        assertTrue(layer.refused().isEmpty())
        assertEquals("Plan mine", layer.pages.read("p1", SPACE_A).content().markdown)
    }

    @Test fun `a text whose space is lost before the refusal arrives is listed once and not kept`() = runTest {
        val layer = layer()
        val page = opened(layer)
        val answer = CompletableDeferred<Unit>()
        server.instead = { request ->
            READ_ONLY.takeIf { request.method == HttpMethod.Put }?.also { answer.await() }
        }
        val saving = async { layer.save("Plan mine", page) }
        runCurrent()

        layer.forgetSpaces(account, setOf(SPACE_A))
        answer.complete(Unit)

        assertEquals(RepositoryResult.Failure(FailureKind.UNAUTHORIZED), saving.await())
        assertNull(layer.store.pages.page(account, "p1", SPACE_A))
        assertEquals(listOf("Plan mine" to false), layer.refused().map { it.text to it.canRetry })
        assertTrue(layer.keptSpaces(account).isEmpty())
    }

    @Test fun `a lost space leaves its refused page texts listed in every state they can be in`() = runTest {
        var sendingAgain = CompletableDeferred<Unit>()
        val states = mapOf<String, suspend (OfflineLayer) -> Unit>(
            "refused" to { },
            "waiting to be sent again" to { layer ->
                server.down = true
                layer.retry(layer.refused().single().id)
                runCurrent()
                assertEquals(1, layer.queued().writes.size)
            },
            "being sent again" to { layer ->
                sendingAgain = CompletableDeferred()
                server.instead = { request ->
                    READ_ONLY.takeIf { request.method == HttpMethod.Put }?.also { sendingAgain.await() }
                }
                val before = saves().size
                layer.retry(layer.refused().single().id)
                runCurrent()
                assertEquals(before + 1, saves().size)
                assertEquals(1, layer.queued().writes.size)
            },
        )
        states.forEach { (state, reached) ->
            val layer = layer()
            val page = opened(layer)
            answerSaves(READ_ONLY)
            layer.save("Plan mine", page)
            reached(layer)

            layer.forgetSpaces(account, setOf(SPACE_A))
            sendingAgain.complete(Unit)
            runCurrent()

            val listed = layer.refused().last()
            assertEquals("Plan mine" to false, listed.text to listed.canRetry, state)
            assertTrue(layer.queued().writes.isEmpty(), state)
            layer.writes.forgetFailures()
            server.down = false
        }
    }

    @Test fun `any other refusal and an answer that never came keep the text in the page`() = runTest {
        server.put(null, "p1", "Plan")
        val layer = layer()
        val cases = listOf(
            SPACE_A to failure(403, FailureKind.UNAUTHORIZED),
            SPACE_A to APPROVAL_REQUIRED,
            SPACE_A to failure(503, FailureKind.UNAVAILABLE),
            SPACE_A to failure(429, FailureKind.UNAVAILABLE),
            SPACE_A to UNANSWERED,
            null to READ_ONLY,
            null to failure(403, FailureKind.UNAUTHORIZED),
            null to failure(503, FailureKind.UNAVAILABLE),
            null to failure(429, FailureKind.UNAVAILABLE),
            null to UNANSWERED,
        )
        opened(layer)
        cases.forEachIndexed { index, (space, answer) ->
            answerSaves(answer)
            val saved = layer.save("Plan $index", PageDocument("Plan", server.etag(space, "p1")), space)
            assertTrue(saves().any { it.space == space && "$index" in it.body.orEmpty() }, "$space: $answer")
            assertEquals(answer.status == 403, saved.content() is PageWrite.Refused, "$space: $answer")
            assertTrue("$index" in layer.pages.localText("p1", space).orEmpty(), "$space: $answer")
        }
        assertTrue(layer.refused().isEmpty())
    }
}

private fun <T> RepositoryResult<T>.content(): T = assertIs<RepositoryResult.Content<T>>(this).value

private fun QueueReplayFixture.queueFile(layer: OfflineLayer): String =
    readCacheFile("${layer.store.root}/$account/queue.json").orEmpty()
