package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind

/**
 * The items a relation property can be pointed at, found in the database it targets by a text search. The target
 * database's own picker filter applies, so a project picker leaves out finished and archived projects by default.
 *
 * The projects, once they nest, are offered with the names above each ([RelationTarget.path]), in tree order, and are
 * found by the name of a project above them as well as by their own: the search is over the whole path. Finished,
 * archived and system projects are left out as the picker filter leaves them out, and so are those the person only
 * reads.
 */
class FindRelationTargets(private val reads: CollectionReads) {
    private val loadProjects = LoadProjectContext(reads)

    suspend operator fun invoke(
        property: CollectionProperty,
        search: String,
    ): RepositoryResult<List<RelationTarget>> = when (val loaded = reads.schema()) {
        is RepositoryResult.Failure -> loaded
        is RepositoryResult.Content -> {
            val target = property.targetDatabaseId?.let(loaded.value::databaseById)
            when {
                target == null -> RepositoryResult.Failure(FailureKind.NOT_FOUND)
                target.nestsProjects -> searchProjects(target, search)
                else -> search(target, search)
            }
        }
    }

    private suspend fun search(target: CollectionDatabase, text: String): RepositoryResult<List<RelationTarget>> {
        val query = CollectionQuery(quickFilter = target.pickerFilter, search = text.ifBlank { null }, limit = LIMIT)
        return when (val page = reads.query(target, query)) {
            is RepositoryResult.Failure -> page
            is RepositoryResult.Content -> RepositoryResult.Content(
                page.value.items.map { item ->
                    val title = (target.title?.let { item.values[it.key] } as? FieldValue.Text)?.text.orEmpty()
                    RelationTarget(item.id, target.key, title, null, tenant = item.tenant, shared = item.shared)
                },
            )
        }
    }

    private suspend fun searchProjects(
        target: CollectionDatabase,
        text: String,
    ): RepositoryResult<List<RelationTarget>> = loadProjects(target).map { context ->
        val tree = context.tree
        tree.ids.mapNotNull { id ->
            val project = tree.node(id)?.takeIf { !it.closed && !it.system && !it.readOnly }
                ?: return@mapNotNull null
            RelationTarget(
                id, target.key, project.title, project.color, tree.pathOf(id), project.tenant, project.shared,
            )
                .takeIf { it.path.pathMatches(text) }
        }.take(LIMIT)
    }

    private companion object {
        const val LIMIT = 25
    }
}
