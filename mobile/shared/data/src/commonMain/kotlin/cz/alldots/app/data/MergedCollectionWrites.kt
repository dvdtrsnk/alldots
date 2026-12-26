package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.CONTEXT_RELATIONS
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.FilterTree
import cz.alldots.app.domain.PROJECTS_DATABASE_KEY
import cz.alldots.app.domain.PageContent
import cz.alldots.app.domain.PlaceChange
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.PropertyOption
import cz.alldots.app.domain.QueryAllItems
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ShownTarget
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then

private const val PINNED_KEY = "pinned"
private const val PINNED_ORDER_KEY = "pinnedOrder"

/**
 * The relation of the personal schema that says from the target's side what [propertyKey] of the item [itemId] of a
 * space says, for a link of that item with a personal one, which is written at the personal item.
 */
internal suspend fun personalInverse(
    space: CollectionReads,
    own: CollectionReads,
    itemId: String,
    propertyKey: String,
): String? {
    val theirs = (space.schema() as? RepositoryResult.Content)?.value
    val personal = (own.schema() as? RepositoryResult.Content)?.value
    val item = (space.item(itemId, emptyList()) as? RepositoryResult.Content)?.value
    val source = item?.let { theirs?.databaseById(it.databaseId) }
    val targetKey = source?.property(propertyKey)?.takeIf { it.kind == PropertyKind.RELATION }
        ?.targetDatabaseId?.let { theirs?.databaseById(it) }?.key
    val sourceId = source?.key?.let { personal?.database(it) }?.id
    val back = targetKey?.takeIf { sourceId != null }?.let { personal?.database(it) }?.properties.orEmpty()
        .filter { it.kind == PropertyKind.RELATION && it.targetDatabaseId == sourceId }
    return (back.firstOrNull { it.key in CONTEXT_RELATIONS } ?: back.firstOrNull())?.key
}

/**
 * The writes of a screen of [own] where the person shares projects. Every write of an item goes to the tenant that
 * holds it, asked at the moment of the write, so that an undo made after a project moved reaches it where it is, and
 * names that tenant's own database. The place of a shared project is the person's own and is written as such.
 */
@Suppress("TooManyFunctions") // Each write of the generic item API is a function.
class MergedCollectionWrites(
    private val own: Tenant,
    private val writes: (Tenant) -> CollectionWrites,
    private val reads: MergedCollectionReads,
    private val shared: SharedContent,
) : CollectionWrites {
    private val tenantReads = mutableMapOf<Tenant, HttpCollectionReads>()

    private fun tenantOf(itemId: String): Tenant = shared.tenants.of(itemId, own)

    private fun writesOf(itemId: String): CollectionWrites = writes(tenantOf(itemId))

    private fun readsOf(tenant: Tenant): HttpCollectionReads =
        tenantReads.getOrPut(tenant) { HttpCollectionReads(shared.api(tenant)) }

    private suspend fun schemaOf(tenant: Tenant): RepositoryResult<CollectionSchema> = readsOf(tenant).schema()

    /** [database] as [tenant] has it. */
    private suspend fun databaseOf(tenant: Tenant, database: CollectionDatabase): RepositoryResult<CollectionDatabase> {
        val key = database.key
        if (tenant == own || key == null) return RepositoryResult.Content(database)
        return schemaOf(tenant).then { schema ->
            schema.database(key)?.let { RepositoryResult.Content(it) }
                ?: RepositoryResult.Failure(FailureKind.NOT_FOUND)
        }
    }

    override suspend fun create(
        database: CollectionDatabase,
        title: String,
        relation: Pair<String, String>?,
    ): RepositoryResult<CollectionItem> = writes(own).create(database, title, relation).map { it.copy(tenant = own) }

    override suspend fun update(
        database: CollectionDatabase,
        itemId: String,
        version: String,
        changes: Map<String, FieldValue?>,
        over: Map<String, FieldValue?>?,
    ): RepositoryResult<CollectionItem> {
        val tenant = tenantOf(itemId)
        val projects = shared.projects()
        val project = projects.firstOrNull { Tenant.Space(it.space.id) == tenant }
        var values = changes
        val merged = projects.isNotEmpty() && (tenant == Tenant.Personal || project != null)
        if (database.key == PROJECTS_DATABASE_KEY && merged && pins(changes)) {
            values = changes + (PINNED_ORDER_KEY to FieldValue.Number(nextPinnedOrder(database)))
        }
        val place = project != null && database.key == PROJECTS_DATABASE_KEY && WorkKeys.TAGS in values
        if (!place) {
            return databaseOf(tenant, database).then { theirs ->
                writes(tenant).update(theirs, itemId, version, values, over).then { written ->
                    RepositoryResult.Content(reads.seenAs(theirs, written, tenant))
                }
            }
        }
        val areas = (values[WorkKeys.TAGS] as? FieldValue.Choices)?.keys.orEmpty()
        val placed = shared.sharedProjects.setPlace(itemId, PlaceChange.Areas(areas))
        val rest = values - WorkKeys.TAGS
        val written = if (rest.isEmpty()) {
            null
        } else {
            databaseOf(tenant, database).then { theirs ->
                writes(tenant).update(theirs, itemId, version, rest, over?.minus(WorkKeys.TAGS))
            }
        }
        return when {
            placed is RepositoryResult.Failure -> placed
            written is RepositoryResult.Failure -> written
            else -> reads.itemIn(tenant, itemId)
        }
    }

    private fun pins(changes: Map<String, FieldValue?>): Boolean =
        (changes[PINNED_KEY] as? FieldValue.Flag)?.on == true && PINNED_ORDER_KEY !in changes

    /** One more than the highest order of the pins of every tenant, as each server counts only its own. */
    private suspend fun nextPinnedOrder(database: CollectionDatabase): Double {
        val pinned = FilterTree("""{"type":"equals","property":"$PINNED_KEY","value":true}""")
        val query = CollectionQuery(quickFilter = pinned)
        val read = QueryAllItems(reads)(database, query)
        val highest = (read as? RepositoryResult.Content)?.value.orEmpty()
            .mapNotNull { (it.values[PINNED_ORDER_KEY] as? FieldValue.Number)?.number }
            .maxOrNull() ?: 0.0
        return highest + 1
    }

    override suspend fun setRelation(
        itemId: String,
        propertyKey: String,
        targetId: String?,
        over: ShownTarget?,
    ): RepositoryResult<Unit> = writesOf(itemId).setRelation(itemId, propertyKey, targetId, over)

    override suspend fun moveProject(
        projectId: String,
        parentId: String?,
        over: ShownTarget?,
    ): RepositoryResult<ProjectMoveOutcome> {
        val from = tenantOf(projectId)
        val to = parentId?.let(::tenantOf) ?: Tenant.Personal
        val projects = shared.projects()
        val root = projects.firstOrNull { it.id == projectId }
        return when {
            root != null && to == Tenant.Personal ->
                shared.sharedProjects
                    .setPlace(projectId, PlaceChange.Parent(parentId))
                    .map { ProjectMoveOutcome.Moved }
            root != null -> RepositoryResult.Content(
                ProjectMoveOutcome.RefusedBySharing(ItemMoveRefusal.PROJECT_SHARED),
            )
            from == to -> writes(from).moveProject(projectId, parentId, over)
            // A project of a space made by hand has no parent outside it to ask about.
            parentId == null && projects.none { Tenant.Space(it.space.id) == from } ->
                writes(from).moveProject(projectId, null, over)
            // A project leaves a shared one for none where the person moves it out, else to the one it is put under.
            else -> parentRef(parentId).map { ProjectMoveOutcome.NeedsItemMove(it) }
        }
    }

    private suspend fun parentRef(parentId: String?): RepositoryResult<ProjectRef?> {
        if (parentId == null) return RepositoryResult.Content(null)
        return shared.catalog.projectTree().then { tree ->
            tree.refOf(parentId)?.let { RepositoryResult.Content(it) }
                ?: RepositoryResult.Failure(FailureKind.NOT_FOUND)
        }
    }

    override suspend fun link(itemId: String, propertyKey: String, targetId: String): RepositoryResult<Unit> {
        val inverse = inverseOf(itemId, propertyKey, targetId)
        return if (inverse == null) writesOf(itemId).link(itemId, propertyKey, targetId)
        else writes(Tenant.Personal).link(targetId, inverse, itemId)
    }

    override suspend fun unlinkEdge(itemId: String, propertyKey: String, targetId: String): RepositoryResult<Unit> {
        val inverse = inverseOf(itemId, propertyKey, targetId)
        return if (inverse == null) writesOf(itemId).unlinkEdge(itemId, propertyKey, targetId)
        else writes(Tenant.Personal).unlinkEdge(targetId, inverse, itemId)
    }

    private suspend fun inverseOf(itemId: String, propertyKey: String, targetId: String): String? {
        val tenant = tenantOf(itemId)
        if (tenant == Tenant.Personal || tenantOf(targetId) != Tenant.Personal) return null
        return personalInverse(readsOf(tenant), readsOf(Tenant.Personal), itemId, propertyKey)
    }

    override suspend fun unlinkValue(itemId: String, propertyKey: String): RepositoryResult<Unit> =
        writesOf(itemId).unlinkValue(itemId, propertyKey)

    override suspend fun relinkValue(itemId: String, propertyKey: String): RepositoryResult<Unit> =
        writesOf(itemId).relinkValue(itemId, propertyKey)

    override suspend fun delete(itemId: String): RepositoryResult<Unit> =
        // A shared project ends in its sharing, not by a deletion of the root.
        if (shared.projects().any { it.id == itemId }) RepositoryResult.Failure(FailureKind.REJECTED)
        else writesOf(itemId).delete(itemId)

    override suspend fun addOption(property: CollectionProperty, label: String): RepositoryResult<PropertyOption> =
        optionWrites(property).addOption(property, label)

    override suspend fun updateOption(
        property: CollectionProperty,
        key: String,
        label: String?,
        color: String?,
        icon: String?,
    ): RepositoryResult<PropertyOption> = optionWrites(property).updateOption(property, key, label, color, icon)

    override suspend fun removeOption(property: CollectionProperty, key: String): RepositoryResult<Unit> =
        optionWrites(property).removeOption(property, key)

    /** An area of a project is the person's own, on whichever screen its choices are edited. */
    private suspend fun optionWrites(property: CollectionProperty): CollectionWrites {
        if (own == Tenant.Personal || property.key != WorkKeys.TAGS) return writes(own)
        val personal = (schemaOf(Tenant.Personal) as? RepositoryResult.Content)?.value
        val areas = personal?.database(PROJECTS_DATABASE_KEY)?.property(WorkKeys.TAGS)?.id
        return writes(if (property.id == areas) Tenant.Personal else own)
    }

    override suspend fun replacePage(itemId: String, markdown: String, etag: String): RepositoryResult<PageContent> =
        writesOf(itemId).replacePage(itemId, markdown, etag)

    override suspend fun upload(
        filename: String,
        mimeType: String,
        bytes: ByteArray,
        attachTo: Pair<String, String>?,
    ): RepositoryResult<CollectionItem> =
        writes(own).upload(filename, mimeType, bytes, attachTo).map { it.copy(tenant = own) }
}
