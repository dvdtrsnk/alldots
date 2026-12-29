package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * The calls of the generic item API that every collection of the app shares: reading and writing items of a database
 * by its key, and their relations. Nothing here knows a particular collection; a repository decides which keys to
 * ask for and what the values mean. The ids of the system databases are looked up once and remembered for the
 * session they were read in: another person, or another server, has databases of its own and reads them again.
 */
internal class ItemsApi(private val api: AuthenticatedApi) {
    private var databaseIds: Pair<StoredSession, Map<String, String>>? = null

    /** The tenant the item [itemId] of this api's tenant is in by the moves the device was told of. */
    fun tenantOf(itemId: String): Tenant =
        api.moves.tenantOf(itemId, api.spaceId)?.let { Tenant.Space(it) } ?: Tenant.Personal

    /** Every database of the person, following the pages of `GET /api/databases`. */
    suspend fun databases(): RepositoryResult<List<DatabaseDto>> {
        val session = api.session()
        val all = mutableListOf<DatabaseDto>()
        var cursor: String? = null
        do {
            val query = listOfNotNull("limit" to DATABASE_PAGE_SIZE, cursor?.let { "cursor" to it })
            val page = when (val answer = api.send(HttpMethod.Get, "/api/databases", query).decode<DatabasePageDto>()) {
                is RepositoryResult.Failure -> return answer
                is RepositoryResult.Content -> answer.value
            }
            all += page.databases
            cursor = page.nextCursor
        } while (cursor != null)
        if (session != null) {
            databaseIds = session to all.mapNotNull { database -> database.key?.let { it to database.id } }.toMap()
        }
        return RepositoryResult.Content(all)
    }

    /** The id of the system database with [key], looking the databases up once when it is not known yet. */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    suspend fun databaseId(key: String): RepositoryResult<String> {
        known()?.get(key)?.let { return RepositoryResult.Content(it) }
        // The lists of several tenants read a space's ids from its kept schema, so its databases may never have been
        // read, and a write made offline has nothing else to go by.
        if (api.spaceId != null) api.keptDatabaseId(key)?.let { return RepositoryResult.Content(it) }
        val failure = (databases() as? RepositoryResult.Failure)?.kind
        val id = known()?.get(key)
        return when {
            failure != null -> RepositoryResult.Failure(failure)
            id != null -> RepositoryResult.Content(id)
            else -> RepositoryResult.Failure(FailureKind.NOT_FOUND)
        }
    }

    /** The ids remembered for the session the calls go out with now, or `null`. */
    private fun known(): Map<String, String>? = databaseIds?.takeIf { it.first == api.session() }?.second

    /** One page of `POST /api/databases/:id/query`. */
    suspend fun query(databaseId: String, request: ItemQuery): RepositoryResult<ItemPageDto> =
        api.send(HttpMethod.Post, "/api/databases/$databaseId/query", body = request.toJson()).decode()

    /** Every item the query matches, following the pages, up to [limit] items. */
    suspend fun queryAll(
        databaseId: String,
        request: ItemQuery,
        limit: Int = MAX_ITEMS
    ): RepositoryResult<List<ItemDto>> {
        val items = mutableListOf<ItemDto>()
        var cursor: String? = null
        do {
            val page = when (val answer = query(databaseId, request.copy(cursor = cursor, limit = PAGE_SIZE))) {
                is RepositoryResult.Failure -> return answer
                is RepositoryResult.Content -> answer.value
            }
            items += page.items
            cursor = page.nextCursor
        } while (cursor != null && items.size < limit)
        return RepositoryResult.Content(items.take(limit))
    }

    /**
     * `GET /api/items/:id`, with the named relations expanded (each to the target properties listed), and with the
     * value links and the values the server derives (an event's company, from its project) when asked.
     */
    suspend fun get(
        itemId: String,
        relations: Map<String, List<String>> = emptyMap(),
        links: Boolean = false,
        derived: Boolean = false,
    ): RepositoryResult<ItemDto> {
        val include = listOfNotNull(
            "links".takeIf { links },
            "derived".takeIf { derived },
            "relations".takeIf { relations.isNotEmpty() },
        )
        val query = buildList {
            if (include.isNotEmpty()) add("include" to include.joinToString(","))
            relations.forEach { (key, projection) -> add("relations.$key" to projection.joinToString(",")) }
        }
        return api.send(HttpMethod.Get, "/api/items/$itemId", query).decode()
    }

    /** Whether the calls are for a space, where a change is compared with what its person saw. */
    val inSpace: Boolean get() = api.spaceId != null

    /** The properties of the item [itemId] of a space as the device last knew them ([AuthenticatedApi.lastKnown]). */
    suspend fun lastKnown(itemId: String): JsonObject? = api.lastKnown(itemId)

    /**
     * A request of an arbitrary authenticated path, for the few reads that are not item reads. [shown] is what the
     * person saw where a write of a space writes.
     */
    suspend fun send(
        method: HttpMethod,
        path: String,
        query: List<Pair<String, String>> = emptyList(),
        body: JsonElement? = null,
        shown: ShownValues? = null,
    ): ApiResponse = api.send(method, path, query, body?.toString(), shown = shown)

    /** Waits until the writes of the device reached the server, no longer than any read that follows writes does. */
    suspend fun written() {
        api.offline?.writes?.drained()
    }

    companion object {
        private const val DATABASE_PAGE_SIZE = "200"
        const val PAGE_SIZE = 200
        const val MAX_ITEMS = 1_000
    }
}

/**
 * What `POST /api/databases/:id/query` takes. [relations] expands relations of every item (each to the properties of
 * the target that are listed, a relation of the target among them), [links] adds the value links.
 */
internal data class ItemQuery(
    val filter: JsonObject? = null,
    val sort: List<Pair<String, String>> = emptyList(),
    val relations: Map<String, List<String>> = emptyMap(),
    val links: Boolean = false,
    val text: String? = null,
    val cursor: String? = null,
    val limit: Int? = null,
) {
    fun toJson(): String = buildJsonObject {
        if (filter != null) put("filter", filter)
        if (sort.isNotEmpty()) {
            put(
                "sort",
                JsonArray(
                    sort.map { (property, direction) ->
                        buildJsonObject {
                            put("property", property)
                            put("direction", direction)
                        }
                    },
                ),
            )
        }
        if (relations.isNotEmpty() || links) {
            put(
                "include",
                buildJsonObject {
                    if (links) put("links", true)
                    if (relations.isNotEmpty()) {
                        put(
                            "relations",
                            buildJsonObject {
                                relations.forEach { (key, projection) ->
                                    put(key, JsonArray(projection.map(::JsonPrimitive)))
                                }
                            },
                        )
                    }
                },
            )
        }
        if (text != null) put("q", text)
        if (cursor != null) put("cursor", cursor)
        if (limit != null) put("limit", limit)
    }.toString()
}

/** The node types of the backend's filter tree, as JSON objects; the tree is checked by the server. */
internal object Filter {
    fun and(vararg nodes: JsonObject): JsonObject = group("and", nodes.toList())

    fun or(vararg nodes: JsonObject): JsonObject = group("or", nodes.toList())

    fun equals(property: String, value: String): JsonObject = scalar("equals", property, JsonPrimitive(value))

    /** `in`: the value of [property], or any of the values of a list property, is one of [values]. */
    fun oneOf(property: String, values: List<String>): JsonObject =
        scalar("in", property, JsonArray(values.map(::JsonPrimitive)))

    fun equals(property: String, value: Boolean): JsonObject = scalar("equals", property, JsonPrimitive(value))

    fun notEquals(property: String, value: String): JsonObject = scalar("not_equals", property, JsonPrimitive(value))

    fun isEmpty(property: String): JsonObject = condition("is_empty", property)

    fun isNotEmpty(property: String): JsonObject = condition("is_not_empty", property)

    /** `date_relative`: the date [property] lies in the named range around today (`today`, `past`, `beforeNow`). */
    fun dateRelative(property: String, preset: String): JsonObject = buildJsonObject {
        put("type", "date_relative")
        put("property", property)
        put("preset", preset)
    }
}

/** The relation conditions of the backend's filter tree. */
internal object RelationFilter {
    fun contains(property: String, itemId: String): JsonObject =
        scalar("relation_contains", property, JsonPrimitive(itemId))

    /**
     * `relation_in_project_subtree`: the relation [property], which points at Projects, holds the project [itemId] or
     * any live project below it.
     */
    fun inProjectSubtree(property: String, itemId: String): JsonObject =
        scalar("relation_in_project_subtree", property, JsonPrimitive(itemId))

    fun isEmpty(property: String): JsonObject = condition("relation_is_empty", property)

    /** `relation_path_contains`: a relation of the item, then a relation of the items it reaches, holds [itemId]. */
    fun pathContains(first: String, second: String, itemId: String): JsonObject = buildJsonObject {
        put("type", "relation_path_contains")
        put("path", JsonArray(listOf(JsonPrimitive(first), JsonPrimitive(second))))
        put("value", itemId)
    }
}

private fun group(type: String, nodes: List<JsonObject>): JsonObject = buildJsonObject {
    put("type", type)
    put("nodes", JsonArray(nodes))
}

private fun condition(type: String, property: String): JsonObject = buildJsonObject {
    put("type", type)
    put("property", property)
}

private fun scalar(type: String, property: String, value: JsonElement): JsonObject = buildJsonObject {
    put("type", type)
    put("property", property)
    put("value", value)
}
