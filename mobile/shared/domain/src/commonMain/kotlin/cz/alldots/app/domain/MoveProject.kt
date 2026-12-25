package cz.alldots.app.domain

/**
 * Puts a project under another, or at the top level for a `null` parent, as one write of the project's `parent`
 * relation. What the tree already shows to be invalid (the project under itself or below its own subproject, a system
 * project, a tree too deep) is refused without a request; any other refusal is the server's guard answering the same
 * reasons, and is a [ProjectMoveOutcome.Refused] as well.
 */
class MoveProject(private val writes: ProjectTreeWrites) {
    suspend operator fun invoke(
        tree: ProjectTree,
        projectId: String,
        parentId: String?,
    ): RepositoryResult<ProjectMoveOutcome> {
        val refusal = tree.refusalOfMove(projectId, parentId)
        return if (refusal != null) {
            RepositoryResult.Content(ProjectMoveOutcome.Refused(refusal))
        } else {
            writes.moveProject(projectId, parentId, over = ShownTarget(tree.parentOf(projectId)))
        }
    }
}
