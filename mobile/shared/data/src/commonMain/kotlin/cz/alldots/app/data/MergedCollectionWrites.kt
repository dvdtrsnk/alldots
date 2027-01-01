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
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.PlaceChange
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.PropertyOption
import cz.alldots.app.domain.QueryAllItems
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.ShownTarget
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then

private const val PINNED_KEY = "pinned"
private const val PINNED_ORDER_KEY = "pinnedOrder"

/**
 * The relation of the personal schema that says from the target's side what [propertyKey] of the item [itemId] of a
 * space says, for a link of that item with a personal one, which is written at the personal item; `null` when the
 * schemas name none. A read that fails answers its own failure.
 */
internal suspend fun personalInverse(
    space: CollectionReads,
    own: CollectionReads,
    itemId: String,
    propertyKey: String,
): RepositoryResult<String?> = space.schema().then { theirs ->
    own.schema().then { personal ->
        space.item(itemId, emptyList()).map { item -> inverseOf(theirs, personal, item.databaseId, propertyKey) }
    }
}

private fun inverseOf(
    theirs: CollectionSchema,
    personal: CollectionSchema,
    databaseId: String,
    propertyKey: String,
): String? {
    val source = theirs.databaseById(databaseId)
    val targetKey = source?.property(propertyKey)?.takeIf { it.kind == PropertyKind.RELATION }
        ?.targetDatabaseId?.let { theirs.databaseById(it) }?.key
    val sourceId = source?.key?.let { personal.database(it) }?.id
    val back = targetKey?.takeIf { sourceId != null }?.let { personal.database(it) }?.properties.orEmpty()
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

    private fun tenantOf(itemId: String): Tenant = shared.tenants.of(itemId, own)

    /** The tenant of the server's id [lasting], which only the id the device made, [made], may have been seen under. */
    private fun tenantOf(lasting: String, made: String): Tenant = shared.tenants.of(lasting, tenantOf(made))

    /**
     * The shared projects for a write of an item of [tenant]. Where they cannot be listed, a write in a space fails, as
     * what is the person's own there is not known; a personal one goes on.
     */
    private suspend fun projectsFor(tenant: Tenant): RepositoryResult<List<SharedProject>> =
        when (val read = shared.listed()) {
            is RepositoryResult.Content -> read
            is RepositoryResult.Failure ->
                if (tenant == Tenant.Personal) RepositoryResult.Content(emptyList()) else read
        }

    private fun writesOf(itemId: String): CollectionWrites = writes(tenantOf(itemId))

    private fun readsOf(tenant: Tenant): HttpCollectionReads = shared.states.of(tenant).reads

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

    @Suppress("ReturnCount") // Each early return is a failure that ends the write.
    override suspend fun update(
        database: CollectionDatabase,
        itemId: String,
        version: String,
        changes: Map<String, FieldValue?>,
        over: Map<String, FieldValue?>?,
    ): RepositoryResult<CollectionItem> {
        val tenant = tenantOf(itemId)
        // A pin needs the order of the shared pins too, so it fails with a list of them that cannot be read.
        val ordered = database.key == PROJECTS_DATABASE_KEY && pins(changes)
        val projects = when (val read = if (ordered) shared.listed() else projectsFor(tenant)) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        val project = projects.firstOrNull { Tenant.Space(it.space.id) == tenant }
        val values = when (val read = placed(database, tenant, projects, changes)) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        val place = database.key == PROJECTS_DATABASE_KEY && WorkKeys.TAGS in values
        if (project == null || !place) {
            return databaseOf(tenant, database).then { theirs ->
                writes(tenant).update(theirs, itemId, version, values, over).then { written ->
                    RepositoryResult.Content(reads.seenAs(theirs, written, tenant))
                }
            }
        }
        return updatePlaced(database, project, itemId, version, values, over)
    }

    /**
     * [update] of a shared project whose areas change: the rest goes to its space, the areas to the person's place.
     * The areas are a member's own place: last writer wins, no conflict check.
     */
    @Suppress("ReturnCount", "LongParameterList") // One early return per failure; the arguments are those of the write.
    private suspend fun updatePlaced(
        database: CollectionDatabase,
        project: SharedProject,
        itemId: String,
        version: String,
        values: Map<String, FieldValue?>,
        over: Map<String, FieldValue?>?,
    ): RepositoryResult<CollectionItem> {
        val tenant = Tenant.Space(project.space.id)
        val areas = (values[WorkKeys.TAGS] as? FieldValue.Choices)?.keys.orEmpty()
        val rest = values - WorkKeys.TAGS
        // The place goes last: a refused write of the rest, such as of a stale version, leaves the areas as they were.
        // With no rest the item is read before it: the answer is that item, and one that cannot be read writes nothing.
        val written = if (rest.isEmpty()) {
            reads.itemIn(tenant, itemId)
        } else {
            databaseOf(tenant, database).then { theirs ->
                writes(tenant).update(theirs, itemId, version, rest, over?.minus(WorkKeys.TAGS))
                    .then { RepositoryResult.Content(reads.seenAs(database, it, tenant)) }
            }
        }
        val answer = when (written) {
            is RepositoryResult.Failure -> return written
            is RepositoryResult.Content -> written.value
        }
        val placed = shared.sharedProjects.setPlace(itemId, PlaceChange.Areas(areas))
        if (placed is RepositoryResult.Failure) return placed
        val choices = areas.takeIf { it.isNotEmpty() }?.let { mapOf(WorkKeys.TAGS to FieldValue.Choices(it)) }
        return RepositoryResult.Content(answer.copy(values = answer.values - WorkKeys.TAGS + choices.orEmpty()))
    }

    /** [changes] with the place of a new pin among those of every tenant, where the list is a merged one. */
    private suspend fun placed(
        database: CollectionDatabase,
        tenant: Tenant,
        projects: List<SharedProject>,
        changes: Map<String, FieldValue?>,
    ): RepositoryResult<Map<String, FieldValue?>> {
        val merged = projects.isNotEmpty() &&
            (tenant == Tenant.Personal || projects.any { Tenant.Space(it.space.id) == tenant })
        if (database.key != PROJECTS_DATABASE_KEY || !merged || !pins(changes)) return RepositoryResult.Content(changes)
        return nextPinnedOrder(database).map { changes + (PINNED_ORDER_KEY to FieldValue.Number(it)) }
    }

    private fun pins(changes: Map<String, FieldValue?>): Boolean =
        (changes[PINNED_KEY] as? FieldValue.Flag)?.on == true && PINNED_ORDER_KEY !in changes

    /** One more than the highest order of the pins of every tenant, as each server counts only its own. */
    private suspend fun nextPinnedOrder(database: CollectionDatabase): RepositoryResult<Double> {
        val pinned = FilterTree("""{"type":"equals","property":"$PINNED_KEY","value":true}""")
        val query = CollectionQuery(quickFilter = pinned)
        return QueryAllItems(reads).whole(database, query).then { pinnedNow ->
            // A project that does not answer may hold the highest order, so none is made up without it.
            if (pinnedNow.unavailableProjects.isNotEmpty()) {
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            } else {
                val orders = pinnedNow.items.mapNotNull { (it.values[PINNED_ORDER_KEY] as? FieldValue.Number)?.number }
                RepositoryResult.Content((orders.maxOrNull() ?: 0.0) + 1)
            }
        }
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
        val moved = shared.personal.lastingId(projectId)
        val under = parentId?.let { shared.personal.lastingId(it) }
        val from = tenantOf(moved, projectId)
        val to = if (parentId == null || under == null) Tenant.Personal else tenantOf(under, parentId)
        val projects = when (val read = shared.listed()) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        val root = projects.firstOrNull { it.id == moved }
        return when {
            root != null && to == Tenant.Personal ->
                shared.sharedProjects
                    .setPlace(moved, PlaceChange.Parent(under))
                    .map { ProjectMoveOutcome.Moved }
            root != null -> RepositoryResult.Content(
                ProjectMoveOutcome.RefusedBySharing(ItemMoveRefusal.PROJECT_SHARED),
            )
            from == to -> writes(from).moveProject(moved, under, over)
            // A project of a space made by hand has no parent outside it to ask about.
            under == null && projects.none { Tenant.Space(it.space.id) == from } ->
                writes(from).moveProject(moved, null, over)
            // A project leaves a shared one for none where the person moves it out, else to the one it is put under.
            else -> parentRef(under).map { ProjectMoveOutcome.NeedsItemMove(it) }
        }
    }

    private suspend fun parentRef(parentId: String?): RepositoryResult<ProjectRef?> {
        if (parentId == null) return RepositoryResult.Content(null)
        return shared.catalog.projectTree().then { tree ->
            tree.refOf(parentId)?.let { RepositoryResult.Content(it) }
                ?: RepositoryResult.Failure(FailureKind.NOT_FOUND)
        }
    }

    override suspend fun link(itemId: String, propertyKey: String, targetId: String): RepositoryResult<Unit> =
        inverseOf(itemId, propertyKey, targetId).then { inverse ->
            if (inverse.key == null) writesOf(itemId).link(itemId, propertyKey, targetId)
            else writes(Tenant.Personal).link(targetId, inverse.key, itemId)
        }

    override suspend fun unlinkEdge(itemId: String, propertyKey: String, targetId: String): RepositoryResult<Unit> {
        val original = shared.personal.lastingId(itemId)
        val project = shared.personal.lastingId(targetId)
        val linked = copiesLinked(original, propertyKey, project)
        if (linked.isNotEmpty()) return unlinkCopies(original, linked, project)
        return inverseOf(itemId, propertyKey, targetId).then { inverse ->
            if (inverse.key == null) writesOf(itemId).unlinkEdge(itemId, propertyKey, targetId)
            else writes(Tenant.Personal).unlinkEdge(targetId, inverse.key, itemId)
        }
    }

    /** The copies that give the person's own item [itemId] the project [targetId] it shows. */
    private suspend fun copiesLinked(itemId: String, propertyKey: String, targetId: String): List<CopyDto> {
        val own = tenantOf(itemId) == Tenant.Personal && propertyKey == ITEM_PROJECTS_KEY
        if (!own || shared.projects().isEmpty()) return emptyList()
        return shared.copies.copies(anew = false).linkedTo(itemId, targetId)
    }

    /**
     * Removes the project [projectId] from the page of the original [itemId]: the link of each of its copies in [linked],
     * in its space, and then a link of the person's own to the same project. The person's own link is read first, so a
     * read that fails removes nothing, and a space that refuses keeps it too.
     */
    @Suppress("ReturnCount") // Each early return is a failure that ends the write.
    private suspend fun unlinkCopies(itemId: String, linked: List<CopyDto>, projectId: String): RepositoryResult<Unit> {
        val item = when (val read = readsOf(Tenant.Personal).item(itemId, listOf(ITEM_PROJECTS_KEY))) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        linked.forEach { copy ->
            val space = writes(Tenant.Space(copy.spaceId))
            val removed = space.unlinkEdge(copy.copyId, ITEM_PROJECTS_KEY, projectId)
            if (removed is RepositoryResult.Failure) return removed
            shared.copies.changed()
        }
        val own = (item.values[ITEM_PROJECTS_KEY] as? FieldValue.Targets)?.targets.orEmpty()
        if (own.none { it.id == projectId }) return RepositoryResult.Content(Unit)
        return writes(Tenant.Personal).unlinkEdge(itemId, ITEM_PROJECTS_KEY, projectId)
    }

    /** The relation a link is written by at the personal item, `null` for a link written as it is asked. */
    private class Inverse(val key: String?)

    /**
     * The relation of the personal schema that says the same from the target's side, for a link of an item of a space
     * with a personal one, which is written at the personal item. A read it needs that fails fails the link, so a
     * personal item is never written into a space for lack of it.
     */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private suspend fun inverseOf(itemId: String, propertyKey: String, targetId: String): RepositoryResult<Inverse> {
        val tenant = tenantOf(itemId)
        val asAsked = RepositoryResult.Content(Inverse(null))
        if (tenant == Tenant.Personal || tenantOf(targetId) != Tenant.Personal) return asAsked
        val theirs = when (val read = schemaOf(tenant)) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        val personal = when (val read = schemaOf(Tenant.Personal)) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        return readsOf(tenant).item(itemId, emptyList()).then { item ->
            RepositoryResult.Content(Inverse(inverseKey(theirs, personal, item.databaseId, propertyKey)))
        }
    }

    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private fun inverseKey(
        theirs: CollectionSchema,
        personal: CollectionSchema,
        databaseId: String,
        propertyKey: String,
    ): String? {
        val source = theirs.databaseById(databaseId) ?: return null
        val targetKey = source.property(propertyKey)?.takeIf { it.kind == PropertyKind.RELATION }
            ?.targetDatabaseId?.let(theirs::databaseById)?.key ?: return null
        val sourceId = source.key?.let(personal::database)?.id ?: return null
        val back = personal.database(targetKey)?.properties.orEmpty()
            .filter { it.kind == PropertyKind.RELATION && it.targetDatabaseId == sourceId }
        return (back.firstOrNull { it.key in CONTEXT_RELATIONS } ?: back.firstOrNull())?.key
    }

    override suspend fun unlinkValue(itemId: String, propertyKey: String): RepositoryResult<Unit> =
        writesOf(itemId).unlinkValue(itemId, propertyKey)

    override suspend fun relinkValue(itemId: String, propertyKey: String): RepositoryResult<Unit> =
        writesOf(itemId).relinkValue(itemId, propertyKey)

    override suspend fun delete(itemId: String): RepositoryResult<Unit> =
        shared.listed().then { projects ->
            val id = shared.personal.lastingId(itemId)
            // A shared project ends in its sharing, not by a deletion of the root.
            if (projects.any { it.id == id }) RepositoryResult.Failure(FailureKind.REJECTED)
            else writes(tenantOf(id, itemId)).delete(id)
        }

    override suspend fun addOption(property: CollectionProperty, label: String): RepositoryResult<PropertyOption> =
        optionWrites(property).then { it.addOption(property, label) }

    override suspend fun updateOption(
        property: CollectionProperty,
        key: String,
        label: String?,
        color: String?,
        icon: String?,
    ): RepositoryResult<PropertyOption> =
        optionWrites(property).then { it.updateOption(property, key, label, color, icon) }

    override suspend fun removeOption(property: CollectionProperty, key: String): RepositoryResult<Unit> =
        optionWrites(property).then { it.removeOption(property, key) }

    /** An area of a project is the person's own, on whichever screen its choices are edited. */
    private suspend fun optionWrites(property: CollectionProperty): RepositoryResult<CollectionWrites> {
        if (own == Tenant.Personal || property.key != WorkKeys.TAGS) return RepositoryResult.Content(writes(own))
        return schemaOf(Tenant.Personal).then { personal ->
            val areas = personal.database(PROJECTS_DATABASE_KEY)?.property(WorkKeys.TAGS)?.id
            RepositoryResult.Content(writes(if (property.id == areas) Tenant.Personal else own))
        }
    }

    override val keepsPages: Boolean get() = writes(own).keepsPages

    override fun author(): String? = writes(own).author()

    override suspend fun replacePage(
        itemId: String,
        markdown: String,
        etag: String,
        base: String,
        author: String?,
    ): RepositoryResult<PageWrite> = writesOf(itemId).replacePage(itemId, markdown, etag, base, author)

    override suspend fun upload(
        filename: String,
        mimeType: String,
        bytes: ByteArray,
        attachTo: Pair<String, String>?,
    ): RepositoryResult<CollectionItem> =
        writes(own).upload(filename, mimeType, bytes, attachTo).map { it.copy(tenant = own) }
}
