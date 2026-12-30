package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.domain.MovedItem
import cz.alldots.app.domain.OfflineStatus
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.assertIs
import kotlin.time.Duration.Companion.minutes

internal const val ROOT_PROJECT = "10000000-0000-4000-8000-000000000001"
internal const val MOVED_TASK = "10000000-0000-4000-8000-000000000002"
internal const val MOVED_NOTE = "10000000-0000-4000-8000-000000000003"
internal const val DOOMED_TASK = "10000000-0000-4000-8000-000000000004"
internal const val OWN_TASK = "20000000-0000-4000-8000-000000000001"
internal const val PROPERTY = "30000000-0000-4000-8000-000000000001"
internal const val FIRST_SPACE = SPACE_A
internal const val SECOND_SPACE = SPACE_B

private val SPACE_PREFIX = Regex("^/api/spaces/([^/]+)(/api/.*)$")
private val ITEM_PATH = Regex("^/api/(?:items|tasks|events)/([^/]+)(/.*)?$")
private val QUERY_PATH = Regex("^/api/databases/([^/]+)/query$")
private val CREATE_PATH = Regex("^/api/databases/([^/]+)/items$")

/** The id of the database [key] in the tenant [space]: every tenant has its own. */
internal fun databaseId(key: String, space: String?): String = "db-$key-${space?.take(2) ?: "own"}"

internal class MovedRow(
    val database: String,
    var name: String,
    var version: Int = 1,
    var page: String? = null,
    var pageVersion: Int = 0,
    var parent: String? = null,
) {
    val values = mutableMapOf<String, String>()
}

/** One request as the server got it: the tenant asked, what, with which key. */
internal data class Recorded(val space: String?, val method: String, val path: String, val key: String?)

private class Answer(val status: Int, val body: String, val movedTo: String? = null, val etag: String? = null)

/**
 * A server with a personal tenant and spaces, whose database ids differ per tenant: it shares a project, ends the
 * sharing and shares it again on command, follows a write sent to where its item was and says so in the header, keeps
 * the keys of creates and keyed actions under the tenant asked, and answers a read of a moved item `410`.
 */
@Suppress("CyclomaticComplexMethod", "LongParameterList", "ReturnCount", "ComplexCondition") // A fake server's routes.
internal class MovedServer {
    val rows = mutableMapOf(
        ROOT_PROJECT to MovedRow("projects", "Cottage"),
        MOVED_TASK to MovedRow("tasks", "Plan"),
        MOVED_NOTE to MovedRow("pages", "Notes", page = "Base\n", pageVersion = 1),
        DOOMED_TASK to MovedRow("tasks", "Old"),
        OWN_TASK to MovedRow("tasks", "Mine"),
    )
    private val inProject = mutableSetOf(ROOT_PROJECT, MOVED_TASK, MOVED_NOTE, DOOMED_TASK)

    /** The space the project is in now, `null` while it is personal. */
    var sharedIn: String? = null
        private set

    /** The person is a member of the space; `false` once removed. */
    var member = true

    var role = "editor"

    /** Whether the member is the owner of the project, to whom a space that ended still answers. */
    var owner = true
    var reachable = true

    /** Answers every write with a server error without doing it. */
    var writesDown = false
    var loseNextAnswer = false

    /** The status that answers a read of an item in a space: `0` for no answer, `null` for the true one. */
    var probeAnswer: Int? = null

    /** The status that answers a read of an item in the tenant it is in, `null` for the true answer. */
    var readAnswer: Int? = null

    /** Items moved out of the project to where the member has no access: a `404` to them. */
    val movedOut = mutableSetOf<String>()

    /** A query of the personal tenant answers that this item moved. */
    var queryMoved: String? = null

    /** The next probe of a space waits for this before it is answered. */
    var heldProbe: CompletableDeferred<Unit>? = null

    /** The next write waits for this before it is answered. */
    var held: CompletableDeferred<Unit>? = null

    /** The next change of an item waits for this before it is answered. */
    var heldPatch: CompletableDeferred<Unit>? = null

    /** Runs once, right after the next write is done. */
    var afterWrite: (() -> Unit)? = null

    /** The next read of a page is answered as the server holds it then, and the answer waits for this. */
    var heldRead: CompletableDeferred<Unit>? = null

    val requests = mutableListOf<Recorded>()
    val applied = mutableListOf<String>()
    private val keyed = mutableMapOf<Pair<String?, String>, Answer>()
    private var made = 0

    fun share(space: String = FIRST_SPACE) {
        sharedIn = space
    }

    fun end() {
        sharedIn = null
    }

    /** The member loses the project: it is in [sharedIn] still, and answers them `404`. */
    fun remove() {
        member = false
        owner = false
    }

    fun tenantOf(itemId: String): String? = if (itemId in inProject) sharedIn else null

    fun row(itemId: String): MovedRow = rows.getValue(itemId)

    fun named(name: String): List<String> = rows.filterValues { it.name == name }.keys.toList()

    suspend fun answer(
        method: HttpMethod,
        fullPath: String,
        body: String,
        headers: Map<String, String>,
    ): Triple<Int, String, Map<String, String>> {
        val match = SPACE_PREFIX.matchEntire(fullPath)
        val asked = match?.groupValues?.get(1)
        val path = match?.groupValues?.get(2) ?: fullPath
        requests += Recorded(asked, method.value, path, headers["Idempotency-Key"])
        if (method != HttpMethod.Get) held?.also { held = null }?.await()
        if (method == HttpMethod.Patch) heldPatch?.also { heldPatch = null }?.await()
        val probes = asked != null && method == HttpMethod.Get && path == "/api/items/$ROOT_PROJECT"
        if (probes) heldProbe?.also { heldProbe = null }?.await()
        val probed = probeAnswer?.takeIf { probes }
        if (probed == 0) error("no answer")
        val answer = probed?.let { refusal(it, "failed") } ?: respondTo(method, asked, path, body, headers)
        if (method == HttpMethod.Get && path.endsWith("/page.md")) heldRead?.also { heldRead = null }?.await()
        if (loseNextAnswer && method != HttpMethod.Get) {
            loseNextAnswer = false
            error("the answer is lost")
        }
        val extra = listOfNotNull(
            answer.movedTo?.let { MOVED_HEADER to it },
            answer.etag?.let { HttpHeaders.ETag to it },
        )
        return Triple(answer.status, answer.body, extra.toMap())
    }

    private fun refusal(status: Int, code: String, movedTo: String? = null) =
        Answer(status, """{"error":{"code":"$code"}}""", movedTo)

    private fun gone(itemId: String, to: String?): Answer {
        val space = to?.let { "\"$it\"" } ?: "null"
        return Answer(410, """{"error":{"code":"item_moved","details":{"itemId":"$itemId","spaceId":$space}}}""")
    }

    private fun spaces(): Answer {
        val space = sharedIn?.takeIf { member }
        val listed = space?.let {
            """{"id":"$it","role":"$role","timezone":"UTC","name":"Cottage","locale":"en","color":null,""" +
                """"icon":null,"project":{"id":"$ROOT_PROJECT","name":"Cottage"}}"""
        }.orEmpty()
        return Answer(200, """{"spaces":[$listed]}""")
    }

    private fun respondTo(
        method: HttpMethod,
        asked: String?,
        path: String,
        body: String,
        headers: Map<String, String>,
    ): Answer {
        if (path == "/api/spaces") return spaces()
        if (asked != null && (!member || (asked != sharedIn && !owner))) return refusal(404, "not_found")
        val item = ITEM_PATH.matchEntire(path)
        if (item != null && item.groupValues[1] in movedOut) return refusal(404, "not_found")
        return when {
            path == "/api/schema" -> Answer(200, schema(asked))
            method == HttpMethod.Post && QUERY_PATH.matches(path) -> query(asked, path)
            method == HttpMethod.Get && item != null -> read(asked, item.groupValues[1], item.groupValues[2])
            method == HttpMethod.Get -> Answer(200, "{}")
            writesDown -> refusal(503, "unavailable")
            else -> write(method, asked, path, body, headers)
        }
    }

    private fun schema(space: String?): String {
        val databases = listOf("tasks", "projects", "pages").joinToString(",") { key ->
            """{"databaseId":"${databaseId(key, space)}","key":"$key","name":"$key",""" +
                """"properties":[{"id":"p-name-$key","key":"name","type":"text","name":"Name"},""" +
                """{"id":"p-status-$key","key":"status","type":"text","name":"Status"}]}"""
        }
        return """{"tenant":{"timezone":"UTC","today":"2026-11-23"},"databases":[$databases]}"""
    }

    private fun MovedRow.properties() = JsonObject((values + ("name" to name)).mapValues { JsonPrimitive(it.value) })

    private fun json(itemId: String, row: MovedRow, space: String?): String =
        """{"id":"$itemId","databaseId":"${databaseId(row.database, space)}","version":"${row.version}",""" +
            """"properties":${row.properties()},""" +
            """"relations":{},"links":{}}"""

    private fun query(asked: String?, path: String): Answer {
        queryMoved?.takeIf { asked == null }?.let { return gone(it, sharedIn) }
        val database = checkNotNull(QUERY_PATH.matchEntire(path)) { path }.groupValues[1]
        val items = rows.filter { (id, row) -> tenantOf(id) == asked && databaseId(row.database, asked) == database }
        val listed = items.entries.joinToString(",") { (id, row) -> json(id, row, asked) }
        return Answer(200, """{"items":[$listed],"nextCursor":null}""")
    }

    private fun read(asked: String?, itemId: String, rest: String): Answer {
        val row = rows[itemId] ?: return refusal(404, "not_found")
        val tenant = tenantOf(itemId)
        if (tenant != asked) return gone(itemId, tenant)
        readAnswer?.let { return refusal(it, "failed") }
        return if (rest == "/page.md") {
            Answer(200, row.page.orEmpty(), etag = "\"${row.pageVersion}\"")
        } else {
            Answer(200, json(itemId, row, tenant))
        }
    }

    /** The header of an answer given by [tenant] to a request of the tenant [asked]. */
    private fun followed(asked: String?, tenant: String?): String? = if (asked == tenant) null else tenant ?: "personal"

    private fun write(
        method: HttpMethod,
        asked: String?,
        path: String,
        body: String,
        headers: Map<String, String>,
    ): Answer {
        val key = headers["Idempotency-Key"]
        keyed[asked to key.orEmpty()]?.let { stored -> if (key != null) return stored }
        val sent = if (path.endsWith("page.md")) null else parseJsonObject(body)
        val item = ITEM_PATH.matchEntire(path)
        val subject = item?.groupValues?.get(1)
        val relations = sent?.get("relations")?.jsonArray.orEmpty()
        val target = relations.firstOrNull()?.jsonObject?.get("targetItemIds")?.jsonArray?.firstOrNull()
            ?.jsonPrimitive?.content
        val tenant = when {
            subject != null -> tenantOf(subject)
            target != null -> tenantOf(target)
            else -> null
        }
        val header = followed(asked, tenant)
        if (subject != null && subject !in rows) return refusal(404, "not_found", header)
        if (role == "viewer" && tenant != null) return refusal(403, "space_read_only", header)
        val answer = when {
            CREATE_PATH.matches(path) -> create(path, checkNotNull(sent) { path }, target, tenant, header)
            subject != null -> change(method, subject, item.groupValues[2], body, sent, headers, header)
            else -> Answer(200, "{}", header)
        }
        if (answer.status < 300) {
            applied += "${method.value} $path"
            afterWrite?.also { afterWrite = null }?.invoke()
        }
        if (key != null && answer.status < 300) keyed[asked to key] = answer
        return answer
    }

    private fun create(path: String, sent: JsonObject, parent: String?, tenant: String?, header: String?): Answer {
        made += 1
        val id = "40000000-0000-4000-8000-${made.toString().padStart(12, '0')}"
        val database = checkNotNull(CREATE_PATH.matchEntire(path)) { path }.groupValues[1].split('-')[1]
        val name = sent.getValue("properties").jsonObject.getValue("name").jsonPrimitive.content
        val row = MovedRow(database, name, parent = parent)
        (sent.getValue("properties").jsonObject - "name").forEach { (key, value) ->
            row.values[key] = value.jsonPrimitive.content
        }
        rows[id] = row
        if (parent != null && parent in inProject) inProject += id
        return Answer(201, json(id, row, tenant), header)
    }

    private fun change(
        method: HttpMethod,
        itemId: String,
        rest: String,
        body: String,
        sent: JsonObject?,
        headers: Map<String, String>,
        header: String?,
    ): Answer {
        val row = row(itemId)
        return when {
            rest == "/page.md" -> {
                if (headers["If-Match"] != "\"${row.pageVersion}\"") return refusal(409, "version_conflict", header)
                row.page = body
                row.pageVersion += 1
                Answer(200, "{}", header, etag = "\"${row.pageVersion}\"")
            }
            method == HttpMethod.Delete && rest.isEmpty() -> {
                rows.remove(itemId)
                Answer(204, "", header)
            }
            rest == "/personal" -> {
                sent?.get("values")?.jsonObject?.forEach { (key, value) -> row.values[key] = value.toString() }
                Answer(200, "{}", header)
            }
            method == HttpMethod.Patch && rest.isEmpty() -> patch(itemId, row, checkNotNull(sent) { itemId }, header)
            else -> Answer(204, "", header)
        }
    }

    private fun patch(itemId: String, row: MovedRow, sent: JsonObject, header: String?): Answer {
        val version = sent["ifVersion"]?.jsonPrimitive?.content
        if (version != null && version != "${row.version}") return refusal(409, "version_conflict", header)
        sent["properties"]?.jsonObject?.forEach { (key, value) ->
            val text = value.jsonPrimitive.content
            if (key == "name") row.name = text else row.values[key] = text
        }
        row.version += 1
        return Answer(200, json(itemId, row, tenantOf(itemId)), header)
    }
}

private fun JsonArray?.orEmpty(): List<kotlinx.serialization.json.JsonElement> = this ?: emptyList()

/** A device and the [MovedServer] it talks to. */
@OptIn(ExperimentalCoroutinesApi::class)
open class MovedItemsFixture : QueueReplayFixture() {
    internal val server = MovedServer()

    internal inner class MovedDevice(
        private val scope: TestScope,
        val layer: OfflineLayer = scope.layer(),
    ) {
        /** The path of every request as it went out, answered or not. */
        val sent = mutableListOf<String>()
        private val config = MockEngineConfig().apply {
            dispatcher = StandardTestDispatcher(scope.testScheduler)
            addHandler { request ->
                sent += request.url.encodedPath
                check(server.reachable) { "no network" }
                val headers = request.headers.entries().associate { it.key to it.value.first() }
                val (status, body, extra) = server.answer(
                    request.method,
                    request.url.encodedPath,
                    request.body.toByteArray().decodeToString(),
                    headers,
                )
                val all = extra + (HttpHeaders.ContentType to "application/json")
                val sent = all.map { it.key to listOf(it.value) }.toTypedArray()
                respond(body, HttpStatusCode.fromValue(status), headersOf(*sent))
            }
        }
        val own = AuthenticatedApi(
            ApiClient(MockEngine(config)),
            InMemorySessionStorage().apply { save(QUEUE_SESSION) },
            offline = layer,
        ) {}
        val moves = mutableListOf<MovedItem>()

        init {
            scope.backgroundScope.launch(UnconfinedTestDispatcher(scope.testScheduler), CoroutineStart.UNDISPATCHED) {
                own.movedItems.collect { moves += it }
            }
        }

        fun at(space: String?): AuthenticatedApi = space?.let { own.inSpace(it) } ?: own

        suspend fun get(path: String, space: String? = null) = at(space).send(HttpMethod.Get, path)

        suspend fun schema(space: String? = null) = get("/api/schema", space)

        suspend fun item(itemId: String, space: String? = null) = get("/api/items/$itemId", space)

        suspend fun rename(itemId: String, name: String, version: String? = null, space: String? = null): ApiResponse {
            val against = version?.let { ""","ifVersion":"$it"""" }.orEmpty()
            val body = """{"properties":{"name":"$name"}$against}"""
            return at(space).send(HttpMethod.Patch, "/api/items/$itemId", body = body)
        }

        /** Creates a row named [name] under [parent] and answers the id of the answer, made up while it waits. */
        suspend fun create(name: String, parent: String = ROOT_PROJECT, space: String? = null): String {
            val body = """{"properties":{"name":"$name"},""" +
                """"relations":[{"propertyKey":"project","targetItemIds":["$parent"]}]}"""
            val path = "/api/databases/${databaseId("tasks", space)}/items"
            val answer = assertIs<ApiResponse.Success>(at(space).send(HttpMethod.Post, path, body = body))
            return checkNotNull(parseJsonObject(answer.body)?.text("id")) { answer.body }
        }

        suspend fun rows(space: String?): List<String> {
            val path = "/api/databases/${databaseId("tasks", space)}/query"
            val answer = assertIs<ApiResponse.Success>(at(space).send(HttpMethod.Post, path, body = "{}"))
            return checkNotNull(parseJsonObject(answer.body)) { answer.body }.getValue("items").jsonArray.map {
                it.jsonObject.getValue("properties").jsonObject.getValue("name").jsonPrimitive.content
            }
        }

        suspend fun read(itemId: String, space: String? = null): RepositoryResult<PageDocument> =
            layer.pages.read(itemId, space)

        /** Writes [text] into the page as an editor does that opened it as [document] says. */
        suspend fun type(
            itemId: String,
            text: String,
            document: PageDocument,
            space: String? = null,
        ): RepositoryResult<PageWrite> =
            layer.pages.write(itemId, text, document.etag, document.markdown, space)

        suspend fun open(itemId: String, space: String? = null): PageDocument =
            assertIs<RepositoryResult.Content<PageDocument>>(read(itemId, space)).value

        fun disconnect() {
            server.reachable = false
        }

        /** The connection is back and everything that waits is sent. */
        suspend fun reconnect() {
            server.reachable = true
            server.writesDown = false
            layer.observed(success())
            layer.writes.replaySoon()
            scope.runCurrent()
            scope.advanceTimeBy(5.minutes)
            scope.runCurrent()
        }

        /** Reads the list of the spaces again, as the sync socket does on a connect. */
        suspend fun connect() {
            own.spaces.refresh()
            scope.runCurrent()
        }

        suspend fun status(): OfflineStatus = layer.status.first()

        suspend fun queued(): QueueState = layer.queued()

        suspend fun waitingPages() = layer.store.pages.waiting(account)
    }
}
