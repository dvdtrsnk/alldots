package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PROJECT_PARENT_KEY
import cz.alldots.app.domain.PageContent
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.PropertyOption
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ShownTarget
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/** The media type `PUT /api/items/:id/page.md` accepts; the server refuses any other. */
private val MARKDOWN = ContentType.parse("text/markdown; charset=utf-8")

/** The writes of the generic item API over the signed-in person's [api]; [reads] holds the schema they decode by. */
@Suppress("TooManyFunctions") // Each write of the generic item API is a function.
class HttpCollectionWrites internal constructor(
    private val api: AuthenticatedApi,
    private val reads: CollectionReads,
    private val today: () -> String,
) : CollectionWrites {
    constructor(api: AuthenticatedApi, reads: CollectionReads) : this(api, reads, ::localToday)

    /** Waits for the server, at most [QUEUED_WRITE_WAIT], as the page of what is created is opened with its id. */
    override suspend fun create(
        database: CollectionDatabase,
        title: String,
        relation: Pair<String, String>?,
    ): RepositoryResult<CollectionItem> {
        val titleKey = database.title?.key ?: return RepositoryResult.Failure(FailureKind.INVALID_DATA)
        val body = buildJsonObject {
            putJsonObject("properties") {
                put(titleKey, title)
                // The server takes no event without a day.
                if (database.key == WorkKeys.EVENTS) put("date", today())
            }
            if (relation != null) {
                put(
                    "relations",
                    buildJsonArray {
                        add(
                            buildJsonObject {
                                put("propertyKey", relation.first)
                                put("targetItemIds", buildJsonArray { add(JsonPrimitive(relation.second)) })
                            },
                        )
                    },
                )
            }
        }
        val path = "/api/databases/${database.id.encodeURLPathPart()}/items"
        return decodeItem(api.send(HttpMethod.Post, path, body = body.toString(), awaitsAnswer = true))
    }

    override suspend fun update(
        database: CollectionDatabase,
        itemId: String,
        version: String,
        changes: Map<String, FieldValue?>,
        over: Map<String, FieldValue?>?,
    ): RepositoryResult<CollectionItem> {
        val encoded = database.encoded(changes)
        val shown = over?.let { ShownValues(over = database.encoded(it)) }
        // In a space the member's own values go to the personal route, after the rest.
        val own = if (api.spaceId == null) emptySet() else changes.keys.filterTo(mutableSetOf()) {
            database.property(it)?.personal == true
        }
        val shared = JsonObject(encoded - own)
        val response = when {
            own.isEmpty() -> patch(itemId, version, shared, shown)
            shared.isEmpty() -> sendPersonal(itemId, JsonObject(encoded))
            else -> patch(itemId, version, shared, shown).takeIf { it is ApiResponse.Failure }
                ?: sendPersonal(itemId, JsonObject(encoded - shared.keys))
        }
        return decodeItem(response, database)
    }

    private fun CollectionDatabase.encoded(values: Map<String, FieldValue?>) = JsonObject(
        values.mapValues { (key, value) -> encodeValue(property(key)?.kind ?: PropertyKind.TEXT, value) },
    )

    private suspend fun patch(
        itemId: String,
        version: String,
        properties: JsonObject,
        shown: ShownValues?,
    ): ApiResponse {
        val body = buildJsonObject {
            put("ifVersion", version)
            put("properties", properties)
        }
        return api.send(HttpMethod.Patch, itemPath(itemId), body = body.toString(), shown = shown)
    }

    private suspend fun sendPersonal(itemId: String, values: JsonObject): ApiResponse {
        val body = buildJsonObject { put("values", values) }
        return api.send(HttpMethod.Put, "${itemPath(itemId)}/personal", body = body.toString())
    }

    override suspend fun setRelation(
        itemId: String,
        propertyKey: String,
        targetId: String?,
        over: ShownTarget?,
    ): RepositoryResult<Unit> = sendRelation(itemId, propertyKey, targetId, over).ignoreBody()

    override suspend fun moveProject(
        projectId: String,
        parentId: String?,
        over: ShownTarget?,
    ): RepositoryResult<ProjectMoveOutcome> =
        sendRelation(projectId, PROJECT_PARENT_KEY, parentId, over).projectMoveOutcome()

    private suspend fun sendRelation(
        itemId: String,
        propertyKey: String,
        targetId: String?,
        over: ShownTarget?,
    ): ApiResponse {
        val body = buildJsonObject { put("targetItemId", targetId?.let(::JsonPrimitive) ?: JsonNull) }
        val path = "${itemPath(itemId)}/relations/${propertyKey.encodeURLPathPart()}"
        return api.send(HttpMethod.Put, path, body = body.toString(), shown = over?.of(propertyKey))
    }

    override suspend fun link(itemId: String, propertyKey: String, targetId: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Put, edgePath(itemId, propertyKey, targetId), body = "{}").ignoreBody()

    override suspend fun unlinkEdge(itemId: String, propertyKey: String, targetId: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Delete, edgePath(itemId, propertyKey, targetId)).ignoreBody()

    override suspend fun unlinkValue(itemId: String, propertyKey: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Post, valueLinkPath(itemId, propertyKey, "unlink"), body = "{}").ignoreBody()

    override suspend fun relinkValue(itemId: String, propertyKey: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Post, valueLinkPath(itemId, propertyKey, "relink"), body = "{}").ignoreBody()

    override suspend fun delete(itemId: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Delete, itemPath(itemId)).ignoreBody()

    override suspend fun addOption(property: CollectionProperty, label: String): RepositoryResult<PropertyOption> {
        val body = buildJsonObject { put("label", label) }
        return decodeOption(api.send(HttpMethod.Post, optionsPath(property), body = body.toString()))
    }

    override suspend fun updateOption(
        property: CollectionProperty,
        key: String,
        label: String?,
        color: String?,
        icon: String?,
    ): RepositoryResult<PropertyOption> {
        val body = buildJsonObject {
            if (label != null) put("label", label)
            if (color != null) put("color", color)
            if (icon != null) put("icon", icon)
        }
        return decodeOption(api.send(HttpMethod.Patch, optionPath(property, key), body = body.toString()))
    }

    override suspend fun removeOption(property: CollectionProperty, key: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Delete, optionPath(property, key)).ignoreBody()

    override suspend fun replacePage(itemId: String, markdown: String, etag: String): RepositoryResult<PageContent> {
        val response = api.send(
            HttpMethod.Put,
            "${itemPath(itemId)}/page.md",
            body = markdown,
            extraHeaders = listOf(HttpHeaders.IfMatch to "\"$etag\""),
            bodyContentType = MARKDOWN,
        )
        return when (response) {
            is ApiResponse.Failure -> RepositoryResult.Failure(response.kind)
            is ApiResponse.Success -> response.etag?.trim('"')
                ?.let { RepositoryResult.Content(PageContent(markdown, it)) }
                ?: RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }
    }

    override suspend fun upload(
        filename: String,
        mimeType: String,
        bytes: ByteArray,
        attachTo: Pair<String, String>?,
    ): RepositoryResult<CollectionItem> {
        val headers = buildList {
            add(FILENAME_HEADER to filename)
            if (attachTo != null) {
                add(ATTACH_ITEM_HEADER to attachTo.second)
                add(ATTACH_RELATION_HEADER to attachTo.first)
            }
        }
        return decodeItem(api.upload("/api/files", RawBody(mimeType, bytes), headers))
    }

    /**
     * The item of [response]. The answer made up for a change of an item that only the queue knows yet, because it was
     * just created, names no database; it is the item of [known] then.
     */
    private suspend fun decodeItem(
        response: ApiResponse,
        known: CollectionDatabase? = null,
    ): RepositoryResult<CollectionItem> = when (response) {
        // A refusal is told as it came: nothing is read between its answer and the caller.
        is ApiResponse.Failure -> RepositoryResult.Failure(response.kind)
        is ApiResponse.Success -> when (val loaded = reads.schema()) {
            is RepositoryResult.Failure -> loaded
            is RepositoryResult.Content -> when (val result = response.decode<CollectionItemDto>()) {
                is RepositoryResult.Failure -> result
                is RepositoryResult.Content -> result.value.inDatabase(known).decodeIn(loaded.value)
            }
        }
    }

    private fun CollectionItemDto.inDatabase(known: CollectionDatabase?): CollectionItemDto =
        if (databaseId.isEmpty() && known != null) copy(databaseId = known.id) else this

    private fun decodeOption(response: ApiResponse): RepositoryResult<PropertyOption> =
        when (val result = response.decode<OptionDto>()) {
            is RepositoryResult.Failure -> result
            is RepositoryResult.Content -> RepositoryResult.Content(result.value.toDomain())
        }

    private fun optionsPath(property: CollectionProperty) = "/api/properties/${property.id.encodeURLPathPart()}/options"

    /** An option key may hold a space, non-ASCII or `/`, so it is one encoded path segment. */
    private fun optionPath(property: CollectionProperty, key: String) =
        "${optionsPath(property)}/${key.encodeURLPathPart()}"

    private fun itemPath(itemId: String) = "/api/items/${itemId.encodeURLPathPart()}"

    private fun edgePath(itemId: String, propertyKey: String, targetId: String) =
        "${itemPath(itemId)}/relations/${propertyKey.encodeURLPathPart()}/${targetId.encodeURLPathPart()}"

    private fun valueLinkPath(itemId: String, propertyKey: String, action: String) =
        "${itemPath(itemId)}/links/${propertyKey.encodeURLPathPart()}/$action"

    private companion object {
        const val FILENAME_HEADER = "X-Filename"
        const val ATTACH_ITEM_HEADER = "X-Attach-To-Item"
        const val ATTACH_RELATION_HEADER = "X-Attach-Relation"
    }
}
