package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.CopyPreview
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemAddress
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedCopiesRepository
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.map
import cz.alldots.app.domain.spaceId
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val HEALTH_RECORDS = "healthRecords"
private const val OWN_LIMIT = 25

@Serializable
private data class PreviewEnvelope(val preview: PreviewDto)

@Serializable
private data class PreviewDto(val hasNotes: Boolean, val companies: Int, val files: Int = 0)

@Serializable
private data class CopyEnvelope(val copy: MadeCopyDto)

@Serializable
private data class MadeCopyDto(val spaceId: String, val itemId: String)

/** [SharedCopiesRepository] over the person's own tenant, whose route brings into a shared project. */
internal class HttpSharedCopiesRepository(
    private val api: (Tenant) -> AuthenticatedApi,
    private val reads: (Tenant) -> CollectionReads,
    private val writes: (Tenant) -> CollectionWrites,
    private val copies: SharedCopies,
    private val tenants: ItemTenants,
) : SharedCopiesRepository {
    private val personal get() = api(Tenant.Personal)

    override suspend fun own(
        spaceId: String,
        databaseKey: String,
        search: String,
    ): RepositoryResult<List<RelationTarget>> = reads(Tenant.Personal).schema().then { schema ->
        val database = schema.database(databaseKey) ?: return@then RepositoryResult.Content(emptyList())
        val query = CollectionQuery(
            quickFilter = database.pickerFilter,
            search = search.ifBlank { null },
            limit = OWN_LIMIT,
        )
        val shown = copies.copies(anew = true)
        val targets = mutableListOf<RelationTarget>()
        var cursor: String? = null
        do {
            val page = when (val result = reads(Tenant.Personal).query(database, query.copy(cursor = cursor))) {
                is RepositoryResult.Failure -> return@then result
                is RepositoryResult.Content -> result.value
            }
            targets += page.items.filter { spaceId !in shown.of(it.id) }.map { item ->
                val title = (database.title?.let { item.values[it.key] } as? FieldValue.Text)?.text.orEmpty()
                RelationTarget(item.id, databaseKey, title, null)
            }
            cursor = page.nextCursor
        } while (cursor != null && targets.size < OWN_LIMIT)
        val offered = targets.take(OWN_LIMIT)
        tenants.learn(offered.map { it.id }, Tenant.Personal)
        RepositoryResult.Content(offered)
    }

    override suspend fun preview(projectId: String, itemId: String): RepositoryResult<CopyPreview> {
        val body = buildJsonObject {
            put("itemId", itemId)
            put("dryRun", JsonPrimitive(true))
        }
        return personal.send(HttpMethod.Post, path(projectId), body = body.toString(), readsOnly = true)
            .decodeEveryField<PreviewEnvelope>()
            .map { CopyPreview(it.preview.hasNotes, it.preview.companies, it.preview.files) }
    }

    override suspend fun bring(projectId: String, itemId: String): RepositoryResult<ItemAddress> {
        val asked = tenants.asking()
        val remember = copies.rememberMade()
        val body = buildJsonObject { put("itemId", itemId) }
        return personal.send(HttpMethod.Post, path(projectId), body = body.toString(), goesLast = true)
            .decodeEveryField<CopyEnvelope>()
            .map { answer ->
                val tenant = Tenant.Space(answer.copy.spaceId)
                tenants.learn(listOf(answer.copy.itemId), tenant, asked)
                remember(CopyDto(answer.copy.spaceId, itemId, answer.copy.itemId))
                ItemAddress(answer.copy.itemId, tenant)
            }
    }

    private fun path(projectId: String) = "/api/shared-projects/${projectId.encodeURLPathPart()}/copies"

    override suspend fun linkOwn(
        spaceId: String,
        itemId: String,
        propertyKey: String,
        targetId: String,
    ): RepositoryResult<Unit> {
        val space = reads(Tenant.Space(spaceId))
        return personalInverse(space, reads(Tenant.Personal), itemId, propertyKey).then { inverse ->
            if (inverse == null) {
                RepositoryResult.Failure(FailureKind.NOT_FOUND)
            } else {
                writes(Tenant.Personal).link(targetId, inverse, itemId)
            }
        }
    }

    override suspend fun createRecord(title: String): RepositoryResult<CollectionItem> =
        reads(Tenant.Personal).schema().then { schema ->
            val database = schema.database(HEALTH_RECORDS)
                ?: return@then RepositoryResult.Failure(FailureKind.NOT_FOUND)
            writes(Tenant.Personal).create(database, title, null)
                .map { item -> item.also { tenants.learn(listOf(it.id), Tenant.Personal) } }
        }

    override suspend fun originalRecord(copyId: String): String? = copies.copies(anew = false).recordOriginalOf(copyId)

    override suspend fun spacesShowing(originalId: String): Set<String>? = copies.current()?.of(originalId)?.keys

    override suspend fun takeOut(
        item: ItemAddress,
        spaceId: String,
        propertyKey: String,
        targetId: String,
        recordId: String,
    ): RepositoryResult<Unit> {
        // A record of a space is the copy itself; the person's original names its copy there.
        val copyId = if (item.tenant.spaceId != null) recordId else copies.copies(anew = false).of(recordId)[spaceId]
        val edge = "/api/items/${item.itemId.encodeURLPathPart()}/relations/${propertyKey.encodeURLPathPart()}/" +
            targetId.encodeURLPathPart()
        val removed = api(item.tenant).send(HttpMethod.Delete, edge, goesLast = true).ignoreBody()
        if (removed is RepositoryResult.Content) {
            api(Tenant.Space(spaceId)).forgetRecords(setOfNotNull(copyId))
            if (propertyKey == ITEM_PROJECTS_KEY && copyId != null) copies.forgetProject(copyId, targetId)
        }
        return removed
    }
}
