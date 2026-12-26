package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
/**
 * Closes the projects below [projectId] that are still active and the person may write, one status write each, in the order the tree lists
 * them: the person closed the project and asked for its subprojects to follow. It stops at the first write that fails
 * and answers that failure; what was closed before stays closed. [status] is the project's own new status, `done` or
 * `archived`, and each subproject gets the same one. Answers how many were closed, or, where a shared project could not be
 * read, that it is unavailable: some below may have stayed open.
 */
class CloseSubprojects(private val writes: CollectionWrites) {
    suspend operator fun invoke(context: ProjectContext, projectId: String, status: String): RepositoryResult<Int> {
        val active = context.closableSubprojects(projectId)
        var closed = 0
        for (item in active) {
            val change = mapOf(PROJECT_STATUS_KEY to FieldValue.Choices(listOf(status)))
            when (val written = writes.update(context.database, item.id, item.version, change)) {
                is RepositoryResult.Failure -> return written
                is RepositoryResult.Content -> closed += 1
            }
        }
        return if (context.unavailableProjects.isEmpty()) {
            RepositoryResult.Content(closed)
        } else {
            RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        }
    }
}

/** The projects below [projectId] that are still active and the person may write, in the order the tree lists them. */
fun ProjectContext.closableSubprojects(projectId: String): List<CollectionItem> =
    tree.descendantsOf(projectId).mapNotNull { id ->
        item(id)?.takeIf { tree.node(id)?.closed == false && !it.readOnly }
    }
