package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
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

/** A server whose answers say which tenant they came from, and the page of an item that each tenant holds. */
private class TenantServer : QueueSender {
    val sent = mutableListOf<ApiRequest>()
    var down = false
    val pages = mutableMapOf<Pair<String?, String>, String>()
    private val versions = mutableMapOf<Pair<String?, String>, Int>()

    fun put(space: String?, itemId: String, markdown: String) {
        pages[space to itemId] = markdown
        versions[space to itemId] = (versions[space to itemId] ?: 0) + 1
    }

    fun etag(space: String?, itemId: String) = "\"${space.orEmpty().take(2)}v${versions[space to itemId] ?: 0}\""

    override fun account(): String = accountKey(QUEUE_SESSION)

    override fun session() = QUEUE_SESSION

    override suspend fun upload(path: String, body: RawBody): ApiResponse = error("No upload")

    override suspend fun send(request: ApiRequest): ApiResponse {
        sent += request
        if (down) return UNANSWERED
        val itemId = request.path.removePrefix("/api/items/").removeSuffix("/page.md")
        val key = request.space to itemId
        return when (request.method) {
            HttpMethod.Get -> ApiResponse.Success(200, pages[key].orEmpty(), etag(request.space, itemId))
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

        assertEquals("personal", layer.pages.read("p1").content().markdown)
        assertEquals("space A", layer.pages.read("p1", SPACE_A).content().markdown)
        assertEquals(listOf(null to "GET", SPACE_A to "GET"), server.sent.map { it.space to it.method.value })

        val written = layer.pages.write("p1", "space A edited", server.etag(SPACE_A, "p1"), "space A", SPACE_A)
        assertIs<RepositoryResult.Content<*>>(written)
        assertEquals("space A edited", server.pages[SPACE_A to "p1"])
        assertEquals("personal", server.pages[null to "p1"])

        offline(layer)
        assertEquals("personal", layer.pages.read("p1").content().markdown)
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

        val (next, removed) = assertNotNull(layer.store.queue.dropSpace(account, SPACE_A, FailureKind.NOT_FOUND, "at"))

        assertEquals(listOf(queued.id), removed)
        assertEquals(listOf(SPACE_B), next.writes.map { it.space })
        val (_, none) = assertNotNull(layer.store.queue.dropSpace(account, SPACE_A, FailureKind.NOT_FOUND, "at"))
        assertEquals(emptyList(), none)
    }

    private fun <T> RepositoryResult<T>.content(): T = assertIs<RepositoryResult.Content<T>>(this).value
}
