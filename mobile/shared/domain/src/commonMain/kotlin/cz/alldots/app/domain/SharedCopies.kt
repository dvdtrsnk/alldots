package cz.alldots.app.domain

/** Where an item is. */
data class ItemAddress(val itemId: String, val tenant: Tenant)

/** What bringing an item into a shared project would take along; [files] are those of a health record. */
data class CopyPreview(val hasNotes: Boolean, val companies: Int, val files: Int)

/** The person's own people, companies and health records in shared projects, where each is a copy of the original. */
interface SharedCopiesRepository {
    /**
     * The person's own items of the database [databaseKey] found by [search] that have no copy in the space
     * [spaceId].
     */
    suspend fun own(spaceId: String, databaseKey: String, search: String): RepositoryResult<List<RelationTarget>>

    /** What [bring] would take along; needs a connection. */
    suspend fun preview(projectId: String, itemId: String): RepositoryResult<CopyPreview>

    /** Brings the person's own item [itemId] into the project, complete. It is never queued. */
    suspend fun bring(projectId: String, itemId: String): RepositoryResult<ItemAddress>

    /**
     * Links the person's own item [targetId] to the item [itemId] of the space [spaceId] under its relation
     * [propertyKey], by a link written at the person's own item, which only they see.
     */
    suspend fun linkOwn(spaceId: String, itemId: String, propertyKey: String, targetId: String): RepositoryResult<Unit>

    /** A new health record of the person's own called [title]; nothing of it is in any space. */
    suspend fun createRecord(title: String): RepositoryResult<CollectionItem>

    /** The person's own record [copyId] is a copy of, `null` for a copy of nothing of theirs that is a record. */
    suspend fun originalRecord(copyId: String): String?

    /** The spaces that hold a copy of the person's own item [originalId]. */
    suspend fun spacesShowing(originalId: String): Set<String>

    /**
     * Removes the relation [propertyKey] of the item [itemId] of [tenant] to [targetId], which takes the health
     * record [recordId] out of a project of the space [spaceId] for everybody. It is never queued, and what the device
     * keeps of the records of the space goes with it.
     */
    suspend fun takeOut(
        tenant: Tenant,
        spaceId: String,
        itemId: String,
        propertyKey: String,
        targetId: String,
        recordId: String,
    ): RepositoryResult<Unit>
}
