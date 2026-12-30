package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpStatusCode
import io.ktor.utils.io.errors.IOException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlin.test.assertIs

const val MINE = "personal"

/** A target of a relation; [space] is set where the server names it by its space. */
data class Ref(val id: String, val database: String, val title: String = id, val space: String? = null)

/** An item of one tenant: [values] are JSON properties, [relations] its targets by property. */
data class Scripted(
    val id: String,
    val database: String,
    val values: Map<String, Any?> = emptyMap(),
    val relations: Map<String, List<Ref>> = emptyMap(),
    val createdAt: String = "2026-12-01T00:00:00Z",
    val updatedAt: String = "",
)

/** A project shared with the person: its space, their role, their areas and the personal parent of its root. */
data class Shared(
    val space: String,
    val id: String,
    val name: String = id,
    val role: String = "editor",
    val parent: String? = null,
    val areas: List<String>? = null,
)

private val DATABASES =
    listOf("projects", "events", "people", "companies", "files", "healthRecords", "tasks", "threads", "transcripts")

/**
 * A server of several tenants: every tenant has its own database ids ([databaseId]), lists its items in the order they
 * were added and pages them by the limit and cursor of the query.
 */
class ScriptedTenants(offline: OfflineLayer? = null) {
    var projects = emptyList<Shared>()

    var copies = emptyList<Triple<String, String, String>>()

    /** The projects of a space each copy is linked to, by copy id; a copy without an entry names none. */
    val copyProjects = mutableMapOf<String, List<String>>()

    /** The kind the answer on copies names for a copy, by copy id; a copy without an entry names none. */
    val copyKinds = mutableMapOf<String, String>()
    val items = mutableMapOf<String, MutableList<Scripted>>()
    val related = mutableMapOf<String, Map<String, Int>>()

    /** The filter each related row of a tenant comes with. */
    val relatedFilters = mutableMapOf<String, String>()
    val facets = mutableMapOf<String, String>()
    val failing = mutableSetOf<String>()

    /** Requests that fail, each a part of `tenant METHOD path`. */
    val failingRequests = mutableSetOf<String>()

    /** Requests answered with a status and a body of their own, keyed like [failingRequests]. */
    val refusals = mutableMapOf<String, Pair<HttpStatusCode, String>>()

    /** Requests that fail by what they ask, told by `tenant METHOD path` and the body. */
    var failingBody: (String, String) -> Boolean = { _, _ -> false }

    /** Runs before a request is answered, told by `tenant METHOD path`. */
    var beforeAnswer: suspend (String) -> Unit = {}

    /** No request reaches the server while set. */
    var unreachable = false

    /** What each habit of a tenant did today: `done`, another day state, or `null` for none planned. */
    val habits = mutableMapOf<String, List<String?>>()
    val search = mutableMapOf<String, String>()
    /** Shared projects the person has no place row for. */
    val unplaced = mutableSetOf<String>()
    var overview = "{}"
    var personalLinks = """{"links":[]}"""

    /** An item read alone comes without its relations, as one that was not asked to expand them. */
    var bareItems = false

    /** Every request as `tenant METHOD path`, a batch's entries each as their own. */
    val requests = mutableListOf<String>()
    val bodies = mutableListOf<Pair<String, String>>()
    val batches = mutableListOf<Int>()

    private val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
    val api = AuthenticatedApi(
        ApiClient(MockEngine { if (unreachable) throw IOException("unreachable") else handle(it) }),
        storage,
        offline = offline,
    ) {}
    private val spaceApis = mutableMapOf<String, AuthenticatedApi>()
    fun apiOf(tenant: Tenant): AuthenticatedApi = if (tenant is Tenant.Space) {
        spaceApis.getOrPut(tenant.id) { api.inSpace(tenant.id) }
    } else {
        api
    }

    val shared = SharedContent(api, HttpSpacesRepository(api)) { apiOf(Tenant.Space(it)) }

    fun signIn(token: String) = storage.save(StoredSession("https://s.example", token))

    fun databaseId(tenant: String, key: String) = "$tenant-$key"

    fun add(tenant: String, vararg added: Scripted) {
        items.getOrPut(tenant) { mutableListOf() } += added
    }

    fun reads(own: Tenant = Tenant.Personal): MergedCollectionReads =
        MergedCollectionReads(own, HttpCollectionReads(apiOf(own)), shared)

    suspend fun database(reads: CollectionReads, key: String): CollectionDatabase {
        val schema = assertIs<RepositoryResult.Content<CollectionSchema>>(reads.schema()).value
        return requireNotNull(schema.database(key)) { "The schema has no database $key" }
    }

    private suspend fun MockRequestHandleScope.handle(request: HttpRequestData): HttpResponseData {
        val full = request.url.encodedPath
        val space = Regex("^/api/spaces/([^/]+)(/api/.*)$").find(full)
        val tenant = space?.groupValues?.get(1) ?: MINE
        val path = space?.groupValues?.get(2) ?: full
        val body = request.body.toByteArray().decodeToString()
        if (full == "/api/batch-read") {
            val entries = parsed(body).getValue("entries").jsonArray
            batches += entries.size
            val answers = entries.map { entry ->
                val asked = entry.jsonObject
                val at = asked.getValue("tenant").jsonPrimitive.content
                val wire = asked.getValue("path").jsonPrimitive.content.substringBefore('?')
                val answered = answer(
                    at,
                    asked.getValue("method").jsonPrimitive.content,
                    wire,
                    asked["body"]?.toString().orEmpty(),
                )
                buildJsonObject {
                    put("status", answered.first.value)
                    put("etag", null as String?)
                    put("body", answered.second)
                }
            }
            return json(buildJsonObject { put("entries", JsonArray(answers)) }.toString())
        }
        beforeAnswer("$tenant ${request.method.value} $path")
        val (status, answered) = answer(tenant, request.method.value, path, body)
        return json(answered.toString(), status)
    }

    @Suppress("CyclomaticComplexMethod") // One branch per case.
    private fun answer(tenant: String, method: String, path: String, body: String): Pair<HttpStatusCode, JsonElement> {
        requests += "$tenant $method $path"
        bodies += "$tenant $method $path" to body
        val refused = tenant in failing || failingRequests.any { it in "$tenant $method $path" } ||
            failingBody("$tenant $method $path", body)
        val refusal = if (refused) {
            HttpStatusCode.InternalServerError to "{}"
        } else {
            refusals.entries.firstOrNull { it.key in "$tenant $method $path" }?.value
        }
        if (refusal != null) return refusal.first to parsed(refusal.second)
        val database = Regex("^/api/databases/$tenant-([^/]+)/(query|facets)$").find(path)
        val item = Regex("^/api/items/([^/]+)$").find(path)
        val placed = Regex("^/api/shared-projects/([^/]+)/place$").find(path)
        val written = Regex("^/api/items/([^/]+)(/.*)?$").find(path)
        val answered: JsonElement? = when {
            placed != null -> place(placed.groupValues[1])
            path.endsWith("/copies") && method == "POST" -> copy(path, body)
            method == "DELETE" && "/relations/projects/" in path -> unlink(path)
            method != "GET" && written != null -> items[tenant].orEmpty()
                .firstOrNull { it.id == written.groupValues[1] }?.let { json(tenant, it) } ?: JsonObject(emptyMap())
            path == "/api/spaces" -> spaces()
            path == "/api/habits" -> habits(tenant)
            path == "/api/overview" -> parseJsonObject(overview)
            path.endsWith("/personal-links") -> parseJsonObject(personalLinks)
            path == "/api/search" -> parseJsonObject(search[tenant] ?: """{"groups":[]}""")
            path == "/api/shared-projects/places" -> places()
            path == "/api/shared-projects/copies" -> copies()
            path == "/api/schema" -> schema(tenant)
            path == "/api/databases" -> databases(tenant)
            database?.groupValues?.get(2) == "query" -> query(tenant, database.groupValues[1], body)
            database?.groupValues?.get(2) == "facets" ->
                parseJsonObject(facets[tenant] ?: """{"facets":[]}""")
            path.endsWith("/related") -> related(tenant)
            item != null ->
                items[tenant].orEmpty().firstOrNull { it.id == item.groupValues[1] }
                    ?.let { json(tenant, if (bareItems) it.copy(relations = emptyMap()) else it) }
            else -> null
        }
        val missing = HttpStatusCode.NotFound to JsonObject(emptyMap())
        return if (answered == null) missing else HttpStatusCode.OK to answered
    }

    /** What the copies route answers: the preview of a dry run, else the copy made in `s1`. */
    private fun copy(path: String, body: String): JsonElement = if ("dryRun" in body) {
        parsed("""{"preview":{"hasNotes":true,"companies":2,"files":1}}""")
    } else {
        val original = checkNotNull(parseJsonObject(body)).getValue("itemId").jsonPrimitive.content
        copies = copies + Triple("s1", original, "made")
        copyProjects["made"] = listOf(path.removeSuffix("/copies").substringAfterLast('/'))
        parsed("""{"copy":{"spaceId":"s1","itemId":"made"}}""")
    }

    private fun unlink(path: String): JsonElement {
        val item = path.removePrefix("/api/items/").substringBefore('/')
        // A removal at an original is one of its copies too.
        val named = copies.filter { item == it.second || item == it.third }.map { it.third }
        named.forEach { copy -> copyProjects[copy]?.let { copyProjects[copy] = it - path.substringAfterLast('/') } }
        return JsonObject(emptyMap())
    }

    private fun place(projectId: String): JsonElement {
        val project = projects.first { it.id == projectId }
        return parsed(
            """{"place":{"projectId":"$projectId","spaceId":"${project.space}","areas":null,"parentProjectId":null}}""",
        )
    }

    private fun habits(tenant: String): JsonElement {
        val habits = habits[tenant].orEmpty().mapIndexed { index, today ->
            """{"seriesId":"$tenant-$index","status":"active","enabledOn":"2026-01-01","stats":{"currentStreak":0,""" +
                """"bestStreak":0,"doneCount":0${today?.let { ""","today":"$it"""" }.orEmpty()}}}"""
        }
        return parsed("""{"today":"2026-12-25","habits":[${habits.joinToString(",")}]}""")
    }

    private fun spaces() = buildJsonObject {
        putJsonArray("spaces") {
            projects.forEach { project ->
                add(
                    buildJsonObject {
                        put("id", project.space)
                        put("role", project.role)
                        put("timezone", "UTC")
                        put("name", "space of ${project.name}")
                        put("locale", "en")
                        put(
                            "project",
                            buildJsonObject {
                                put("id", project.id)
                                put("name", project.name)
                            }
                        )
                    },
                )
            }
        }
    }

    private fun places() = buildJsonObject {
        putJsonArray("places") {
            projects.filterNot { it.id in unplaced }.forEach { project ->
                add(
                    buildJsonObject {
                        put("projectId", project.id)
                        put("spaceId", project.space)
                        val areas = project.areas?.let { JsonArray(it.map(::JsonPrimitive)) }
                        put("areas", areas ?: JsonPrimitive(null as String?))
                        put("parentProjectId", project.parent)
                    },
                )
            }
        }
    }

    private fun copies() = buildJsonObject {
        putJsonArray("copies") {
            copies.forEach { (space, original, copy) ->
                add(
                    buildJsonObject {
                        put("spaceId", space)
                        put("originalId", original)
                        put("copyId", copy)
                        copyKinds[copy]?.let { put("kind", it) }
                        copyProjects[copy]?.let { linked ->
                            putJsonArray("projects") {
                                linked.forEach {
                                    add(
                                        buildJsonObject {
                                            put("id", it)
                                            put("name", it)
                                            put("color", "#123456")
                                        },
                                    )
                                }
                            }
                        }
                    }
                )
            }
        }
    }

    private fun databases(tenant: String) = buildJsonObject {
        putJsonArray("databases") {
            DATABASES.forEach { key ->
                add(
                    buildJsonObject {
                        put("id", databaseId(tenant, key))
                        put("key", key)
                    }
                )
            }
        }
    }

    private fun query(tenant: String, key: String, body: String): JsonElement {
        val asked = parseJsonObject(body)
        val limit = asked?.get("limit")?.jsonPrimitive?.int ?: 50
        val from = asked?.get("cursor")?.jsonPrimitive?.content?.toInt() ?: 0
        val found = items[tenant].orEmpty().filter { it.database == key }
        val page = found.drop(from).take(limit)
        return buildJsonObject {
            put("items", JsonArray(page.map { json(tenant, it) }))
            put("nextCursor", (from + page.size).takeIf { it < found.size }?.toString())
        }
    }

    private fun related(tenant: String) = buildJsonArray {
        related[tenant].orEmpty().forEach { (key, count) ->
            add(
                buildJsonObject {
                    put("databaseKey", key)
                    put("databaseId", databaseId(tenant, key))
                    put("count", count)
                    relatedFilters[tenant]?.let { filter -> put("filter", parsed(filter)) }
                },
            )
        }
    }

    private fun json(tenant: String, item: Scripted): JsonObject = buildJsonObject {
        put("id", item.id)
        put("databaseId", databaseId(tenant, item.database))
        put("version", "1")
        put("createdAt", item.createdAt)
        put("updatedAt", item.updatedAt)
        put(
            "properties",
            buildJsonObject {
                item.values.forEach { (key, value) -> put(key, element(value)) }
            },
        )
        put(
            "relations",
            buildJsonObject {
                item.relations.forEach { (key, targets) ->
                    put(
                        key,
                        JsonArray(
                            targets.map { ref ->
                                buildJsonObject {
                                    put("id", ref.id)
                                    // A target of a space is named by it alone, as the server answers it.
                                    if (ref.space != null) {
                                        put("spaceId", ref.space)
                                    } else {
                                        put("databaseKey", ref.database)
                                        put("title", ref.title)
                                    }
                                }
                            },
                        ),
                    )
                }
            },
        )
    }

    private fun element(value: Any?): JsonElement = when (value) {
        null -> JsonPrimitive(null as String?)
        is String -> JsonPrimitive(value)
        is Number -> JsonPrimitive(value)
        is Boolean -> JsonPrimitive(value)
        is List<*> -> JsonArray(value.map(::element))
        else -> error("unsupported value $value")
    }

    private fun schema(tenant: String): JsonElement {
        val areas = if (tenant == MINE) listOf("work" to "Work", "home" to "Home") else listOf("sx" to "Theirs")
        val priorities = if (tenant == MINE) listOf("high") else listOf("high", "urgent")
        fun options(found: List<Pair<String, String>>) = found.joinToString(",") { (key, label) ->
            """{"key":"$key","label":"$label","color":"#007AFF"}"""
        }
        fun property(key: String, type: String, config: String = "{}", more: String = "") =
            """{"id":"$tenant-p-$key","type":"$type","filterable":true,"key":"$key","name":"$key","owner":"user",""" +
                """"locked":false,"config":$config$more}"""
        fun relation(key: String, target: String) =
            property(
                key,
                "relation",
                """{"targetDatabaseId":"${databaseId(tenant, target)}","cardinality":"many_to_many"}""",
            )
        fun database(key: String, properties: List<String>, facetBar: String? = null) =
            """{"databaseId":"${databaseId(tenant, key)}","key":"$key","name":"$key","quickFilters":[],""" +
                (facetBar?.let { """"facetBarProperty":"$it",""" } ?: "") +
                """"properties":[${properties.joinToString(",")}]}"""
        val title = property("name", "title")
        val projects = database(
            "projects",
            listOf(
                title,
                property(
                    "status",
                    "select",
                    more = ""","options":[${options(listOf("inProgress" to "Running", "done" to "Done"))}]""",
                ),
                property("priority", "select", more = ""","options":[${options(priorities.map { it to it })}]"""),
                property("date", "date"),
                property("budget", "number"),
                property("tags", "multi_select", more = ""","options":[${options(areas)}]"""),
                property("pinned", "checkbox"),
                property("pinnedOrder", "number"),
                property("color", "text"),
                relation("parent", "projects"),
                relation("company", "companies"),
                relation("files", "files"),
            ),
            facetBar = "tags",
        )
        val others = listOf(
            database("events", listOf(title, property("date", "date"), relation("project", "projects"))),
            database("people", listOf(title, relation("projects", "projects"))),
            database("companies", listOf(title, relation("projects", "projects"))),
            database("files", listOf(title, relation("projects", "projects"))),
            database("healthRecords", listOf(title, relation("projects", "projects"))),
            database("tasks", listOf(title, relation("project", "projects"), relation("blockedBy", "tasks"))),
            database("threads", listOf(title)),
            database("transcripts", listOf(title, relation("project", "projects"))),
        )
        // A database the person made, which has no key.
        val custom = """{"databaseId":"${databaseId(tenant, "custom")}","name":"custom","quickFilters":[],""" +
            """"properties":[$title,${relation("project", "projects")}]}"""
        return parsed(
            """{"tenant":{"today":"2026-12-25"},"databases":[$projects,${others.joinToString(",")},$custom]}""",
        )
    }

    private fun parsed(json: String): JsonObject =
        requireNotNull(parseJsonObject(json)) { "Not a JSON object: $json" }
}

/** The title of an item of a list. */
fun cz.alldots.app.domain.CollectionItem.title(): String = (values["name"] as? FieldValue.Text)?.text.orEmpty()
