package cz.alldots.app.data

import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ShownTarget
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The writes of the generic item API that every collection of the app shares; see [ItemsApi] for the reads. */
internal class ItemWrites(private val api: AuthenticatedApi) {
    private val personal = PersonalProperties(api)

    /** `POST /api/databases/:id/items`, optionally with relations set in the same call. */
    suspend fun create(
        databaseId: String,
        properties: JsonObject,
        relations: Map<String, List<String>> = emptyMap(),
    ): RepositoryResult<ItemDto> {
        val body = buildJsonObject {
            put("properties", properties)
            if (relations.isNotEmpty()) {
                put(
                    "relations",
                    JsonArray(
                        relations.map { (key, targets) ->
                            buildJsonObject {
                                put("propertyKey", key)
                                put("targetItemIds", JsonArray(targets.map(::JsonPrimitive)))
                            }
                        },
                    ),
                )
            }
        }
        return api.send(HttpMethod.Post, "/api/databases/$databaseId/items", body = body.toString()).decode()
    }

    /**
     * `PATCH /api/items/:id` of [properties], refused with [FailureKind.REJECTED] when [ifVersion] is stale. In a space,
     * the personal properties of the database [databaseKey] go to the member's own values instead
     * ([setPersonal]), after the rest, and the answer is the item with both written. [over] holds what the person saw
     * where the change writes, when the kept answers do not tell.
     */
    suspend fun patch(
        itemId: String,
        properties: JsonObject,
        ifVersion: String,
        databaseKey: String? = null,
        over: JsonObject? = null,
    ): RepositoryResult<ItemDto> {
        val split = personal.split(databaseKey, properties)
        return when {
            split.personal.isEmpty() -> send(itemId, properties, ifVersion, over)
            split.shared.isEmpty() -> setPersonal(itemId, split.personal)
            else -> send(itemId, split.shared, ifVersion, over).then { setPersonal(itemId, split.personal) }
        }
    }

    /** `PUT /api/items/:id/personal`: the member's own [values] of the item's personal properties, `null` clears one. */
    suspend fun setPersonal(itemId: String, values: JsonObject): RepositoryResult<ItemDto> {
        val body = buildJsonObject { put("values", values) }
        return api.send(HttpMethod.Put, "/api/items/$itemId/personal", body = body.toString()).decode()
    }

    private suspend fun send(
        itemId: String,
        properties: JsonObject,
        ifVersion: String,
        over: JsonObject?,
    ): RepositoryResult<ItemDto> {
        val body = buildJsonObject {
            put("properties", properties)
            put("ifVersion", ifVersion)
        }
        val shown = over?.let { ShownValues(over = it) }
        return api.send(HttpMethod.Patch, "/api/items/$itemId", body = body.toString(), shown = shown).decode()
    }

    /** `DELETE /api/items/:id`: the item goes to the trash, from where it can be restored. */
    suspend fun delete(itemId: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Delete, "/api/items/$itemId").ignoreBody()

    /**
     * Sets the single-valued relation [key] of an item to [targetId], `null` for none, over the target its person saw,
     * [shown], where the caller knows it.
     */
    suspend fun setRelation(
        itemId: String,
        key: String,
        targetId: String?,
        shown: ShownTarget? = null,
    ): RepositoryResult<Unit> {
        val body = buildJsonObject { put("targetItemId", targetId.toJson()) }
        val path = "/api/items/$itemId/relations/$key"
        return api.send(HttpMethod.Put, path, body = body.toString(), shown = shown?.of(key)).ignoreBody()
    }

    /** Adds one edge to the relation [key]; an edge that exists already stays. */
    suspend fun addRelation(itemId: String, key: String, targetId: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Put, "/api/items/$itemId/relations/$key/$targetId").ignoreBody()

    /** Removes one edge from the relation [key]. */
    suspend fun removeRelation(itemId: String, key: String, targetId: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Delete, "/api/items/$itemId/relations/$key/$targetId").ignoreBody()

    /** Stops [key] following its source (`unlink`) or makes it follow the source again (`relink`). */
    suspend fun changeValueLink(itemId: String, key: String, relink: Boolean): RepositoryResult<Unit> {
        val action = if (relink) "relink" else "unlink"
        return api.send(HttpMethod.Post, "/api/items/$itemId/links/$key/$action").ignoreBody()
    }
}
