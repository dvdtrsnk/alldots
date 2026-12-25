package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

/**
 * A collection connected to an item, with the database it holds. [relationKey] is the property of the database that
 * points at the item's project, set only for a row of a database the project has nothing in yet: it has no [filter],
 * and the items it will hold are those whose [relationKey] holds the project.
 */
data class RelatedDetail(
    val database: CollectionDatabase,
    val count: Int,
    val filter: FilterTree?,
    val relationKey: String? = null,
    /** The row of the mail of a shared project below; [RelatedCollection.projectMail]. */
    val projectMail: ProjectMailRef? = null,
)

/**
 * One item with its database and the collections connected to it. A project also carries [projects], the projects
 * around it, when they could be read.
 */
data class ItemDetail(
    val item: CollectionItem,
    val database: CollectionDatabase,
    val related: List<RelatedDetail>,
    val today: String,
    val projects: ProjectContext? = null,
    /** The shared projects whose part of [related] is missing. */
    val unavailableProjects: List<String> = emptyList(),
)

/**
 * Reads one item for its detail screen: the item with the relations its database shows as properties, and, beside
 * it, the collections connected to it. A missing list of related collections is not a failure of the detail: the
 * item still shows. An item of a database the schema does not describe is [FailureKind.INVALID_DATA].
 *
 * [databaseKeyHint] is the key of the database the caller expects the item to belong to; it saves one read, because
 * the relations to expand are known before the item is. Without it, or with a wrong one, the item is read twice.
 *
 * For a project, [includeSubprojects] decides whether its related collections count what is tied to the projects below
 * it too, and the projects around it are read for its subprojects; a failed read of those leaves them out, as it does
 * the related collections.
 */
class LoadItemDetail(private val reads: CollectionReads) {
    private val loadProjects = LoadProjectContext(reads)

    suspend operator fun invoke(
        itemId: String,
        databaseKeyHint: String?,
        includeSubprojects: Boolean = true,
    ): RepositoryResult<ItemDetail> {
        val schema = when (val loaded = reads.schema()) {
            is RepositoryResult.Failure -> return loaded
            is RepositoryResult.Content -> loaded.value
        }
        val hinted = databaseKeyHint?.let(schema::database)
        return coroutineScope {
            val relatedCall = async { reads.relatedAnswer(itemId, includeSubprojects) }
            val itemResult = readItem(itemId, hinted, schema)
            val relatedResult = relatedCall.await()
            val answer = (relatedResult as? RepositoryResult.Content)?.value
            val related = answer?.collections.orEmpty()
            val relatedRead = relatedResult is RepositoryResult.Content
            when (itemResult) {
                is RepositoryResult.Failure -> itemResult
                is RepositoryResult.Content -> {
                    // Reading the item may have noted options the schema taken before it lacks.
                    val database = schema.databaseById(itemResult.value.databaseId)?.let(reads.withNotedOptions)
                    if (database == null) RepositoryResult.Failure(FailureKind.INVALID_DATA)
                    else RepositoryResult.Content(
                        ItemDetail(
                            itemResult.value,
                            database,
                            related.mapNotNull { row ->
                                schema.databaseById(row.databaseId)?.let {
                                    RelatedDetail(it, row.count, row.filter, projectMail = row.projectMail)
                                }
                            }.withEmptyProjectCollections(database, schema, relatedRead),
                            schema.today,
                            if (database.nestsProjects) {
                                (loadProjects(database) as? RepositoryResult.Content)?.value
                            } else {
                                null
                            },
                            answer?.unavailableProjects.orEmpty(),
                        ),
                    )
                }
            }
        }
    }

    /**
     * A project's related collections also list every other database that can point at Projects, with a count of
     * zero where the project has nothing in it: the server's list holds only the databases that have something. A
     * failed read of that list leaves them out, since a zero would then say what is not known.
     */
    private fun List<RelatedDetail>.withEmptyProjectCollections(
        database: CollectionDatabase,
        schema: CollectionSchema,
        relatedRead: Boolean,
    ): List<RelatedDetail> {
        val projects = schema.database(PROJECTS_DATABASE_KEY)
        if (!relatedRead || projects == null || database.id != projects.id) return this
        val listed = filter { it.projectMail == null }.map { it.database.id }.toSet()
        val empty = schema.databases.mapNotNull { other ->
            if (other.id == projects.id || other.id in listed) return@mapNotNull null
            other.properties.firstOrNull { it.kind == PropertyKind.RELATION && it.targetDatabaseId == projects.id }
                ?.let { RelatedDetail(other, 0, null, it.key) }
        }
        return this + empty
    }

    private suspend fun readItem(
        itemId: String,
        hinted: CollectionDatabase?,
        schema: CollectionSchema,
    ): RepositoryResult<CollectionItem> {
        val first = reads.item(itemId, hinted?.contextRelations()?.map { it.key }.orEmpty())
        val actual = (first as? RepositoryResult.Content)?.let { schema.databaseById(it.value.databaseId) }
        return if (actual == null || actual.id == hinted?.id) {
            first
        } else {
            reads.item(itemId, actual.contextRelations().map { it.key })
        }
    }
}
