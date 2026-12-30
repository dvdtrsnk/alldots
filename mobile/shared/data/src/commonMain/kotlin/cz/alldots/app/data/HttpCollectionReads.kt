package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.BlobContent
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionPage
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.CollectionScope
import cz.alldots.app.domain.DeleteImpact
import cz.alldots.app.domain.FacetResult
import cz.alldots.app.domain.PageContent
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.RelatedCollection
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * The reads of the generic item API over the signed-in person's [api]. The schema is kept after the first read, for
 * that session only and until an app module is switched, which closes or reopens databases of it: another person,
 * another server, or a switch ([AuthenticatedApi.appModuleSwitches], counted for every window of the process) reads it
 * again. So does the first list of the app modules that a process loads ([LoadedAppModules.isLoaded]) when the
 * copy was read before it: until then the offline layer answers the schema without the databases of the app modules,
 * and a list that changes no switch moves no count, so a copy read in that time would otherwise keep an app module
 * that is on out of the window.
 */
class HttpCollectionReads(private val api: AuthenticatedApi) : CollectionReads {
    private var cached: KeptSchema? = null

    override suspend fun schema(): RepositoryResult<CollectionSchema> {
        val kept = cached
        val fresh = kept != null && kept.session == api.session() && kept.switches == api.appModuleSwitches() &&
            (kept.listLoaded || !api.loadedAppModules.isLoaded())
        return if (fresh) RepositoryResult.Content(kept.schema) else refreshSchema()
    }

    override suspend fun refreshSchema(): RepositoryResult<CollectionSchema> {
        val session = api.session()
        // Taken before the request goes out: a switch while it is under way leaves the copy older than the number.
        val switches = api.appModuleSwitches()
        // Taken before the request goes out too: a list that is loaded then is loaded when the offline layer answers.
        val listLoaded = api.loadedAppModules.isLoaded()
        return when (val result = api.send(HttpMethod.Get, "/api/schema").decode<SchemaDto>()) {
            is RepositoryResult.Failure -> result
            is RepositoryResult.Content -> {
                val schema = result.value.toDomain()
                if (session != null) cached = KeptSchema(session, switches, listLoaded, schema)
                RepositoryResult.Content(schema)
            }
        }
    }

    override suspend fun query(
        database: CollectionDatabase,
        query: CollectionQuery,
    ): RepositoryResult<CollectionPage> {
        val body = CollectionFilters.queryBody(database, query)
        val path = "/api/databases/${database.id.encodeURLPathPart()}/query"
        val response = api.send(HttpMethod.Post, path, body = body.toString())
        return when (val result = response.decode<CollectionItemPageDto>()) {
            is RepositoryResult.Failure -> result
            is RepositoryResult.Content -> RepositoryResult.Content(result.value.toDomain(database))
        }
    }

    override suspend fun facets(
        database: CollectionDatabase,
        query: CollectionQuery,
        propertyKeys: List<String>,
    ): RepositoryResult<List<FacetResult>> {
        val body: JsonObject = CollectionFilters.facetsBody(database, query, propertyKeys)
        val path = "/api/databases/${database.id.encodeURLPathPart()}/facets"
        return when (val result = api.send(HttpMethod.Post, path, body = body.toString()).decode<FacetsDto>()) {
            is RepositoryResult.Failure -> result
            is RepositoryResult.Content -> RepositoryResult.Content(result.value.toDomain())
        }
    }

    override fun relationOfNew(database: CollectionDatabase, scope: CollectionScope): Pair<String, String>? =
        when (scope) {
            is CollectionScope.Matching -> linkOf(database, ApiJson.parseToJsonElement(scope.filter.json))
            else -> super.relationOfNew(database, scope)
        }

    override suspend fun item(itemId: String, expand: List<String>): RepositoryResult<CollectionItem> {
        val schema = when (val loaded = schema()) {
            is RepositoryResult.Failure -> return loaded
            is RepositoryResult.Content -> loaded.value
        }
        val query = buildList {
            // Asked for without names, the server expands every relation, and refuses a database with more than five.
            add("include" to if (expand.isEmpty()) "links,derived" else "links,derived,relations")
            expand.forEach { add("relations.$it" to "") }
        }
        val response = api.send(HttpMethod.Get, "/api/items/${itemId.encodeURLPathPart()}", query = query)
        return when (val result = response.decode<CollectionItemDto>()) {
            is RepositoryResult.Failure -> result
            is RepositoryResult.Content -> result.value.decodeIn(schema)
        }
    }

    override suspend fun related(
        itemId: String,
        includeSubprojects: Boolean,
    ): RepositoryResult<List<RelatedCollection>> {
        val path = "/api/items/${itemId.encodeURLPathPart()}/related"
        val query = listOf("includeSubprojects" to includeSubprojects.toString())
        return when (val result = api.send(HttpMethod.Get, path, query).decode<List<RelatedDto>>()) {
            is RepositoryResult.Failure -> result
            is RepositoryResult.Content -> RepositoryResult.Content(result.value.map(RelatedDto::toDomain))
        }
    }

    override suspend fun deleteImpact(itemId: String): RepositoryResult<DeleteImpact> {
        val path = "/api/items/${itemId.encodeURLPathPart()}/delete-impact"
        return when (val result = api.send(HttpMethod.Get, path).decode<DeleteImpactDto>()) {
            is RepositoryResult.Failure -> result
            is RepositoryResult.Content -> RepositoryResult.Content(result.value.toDomain())
        }
    }

    override suspend fun page(itemId: String): RepositoryResult<PageContent> {
        api.offline?.pages?.let { pages ->
            return when (val read = pages.read(itemId, api.spaceId)) {
                is RepositoryResult.Failure -> read
                is RepositoryResult.Content -> RepositoryResult.Content(
                    PageContent(read.value.markdown, read.value.etag.trim('"')),
                )
            }
        }
        val path = "/api/items/${itemId.encodeURLPathPart()}/page.md"
        return when (val response = api.send(HttpMethod.Get, path)) {
            is ApiResponse.Failure -> RepositoryResult.Failure(response.kind)
            is ApiResponse.Success -> response.etag?.trim('"')
                ?.let { RepositoryResult.Content(PageContent(response.body, it)) }
                ?: RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }
    }

    override suspend fun blob(blobId: String): RepositoryResult<BlobContent> =
        when (val response = api.download("/api/blobs/${blobId.encodeURLPathPart()}")) {
            is ApiBytesResponse.Failure -> RepositoryResult.Failure(response.kind)
            is ApiBytesResponse.Success -> RepositoryResult.Content(BlobContent(response.mimeType, response.bytes))
        }
}

/**
 * The schema read for [session] when [switches] app modules had been switched, and whether the list of the app modules
 * was [listLoaded] when its request went out.
 */
private class KeptSchema(
    val session: StoredSession,
    val switches: Long,
    val listLoaded: Boolean,
    val schema: CollectionSchema,
)

/** Decodes an item by the database it belongs to; an item of a database the schema lacks is unreadable. */
internal fun CollectionItemDto.decodeIn(schema: CollectionSchema): RepositoryResult<CollectionItem> =
    schema.databaseById(databaseId)?.let { RepositoryResult.Content(toDomain(it)) }
        ?: RepositoryResult.Failure(FailureKind.INVALID_DATA)

private val LINK_CONDITIONS = setOf("relation_contains", "relation_in_project_subtree")
private const val TRANSCRIPTS_DATABASE = "transcripts"
private const val SPEAKERS_KEY = "speakers"

/**
 * The first condition of the tree [node], in its order, that ties an item to another by a relation a creation may set.
 * A condition along a path names no relation of the item itself.
 */
private fun linkOf(database: CollectionDatabase, node: JsonElement): Pair<String, String>? {
    val condition = node as? JsonObject ?: return null
    val property = condition.text("property")?.takeIf(database::takesAtCreation)
    val value = condition.text("value")
    return if (condition.text("type") in LINK_CONDITIONS && property != null && value != null) {
        property to value
    } else {
        (condition["nodes"] as? JsonArray)?.firstNotNullOfOrNull { linkOf(database, it) }
    }
}

/** A speaker of a recording stands for one of its voices, which a new item has none of. */
private fun CollectionDatabase.takesAtCreation(key: String): Boolean {
    val property = property(key) ?: return false
    val voice = this.key == TRANSCRIPTS_DATABASE && key == SPEAKERS_KEY
    return property.kind == PropertyKind.RELATION && !property.system && !voice
}
