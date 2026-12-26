package cz.alldots.app.domain

/** The one target [id] of a relation as a person saw it, `null` for none. */
data class ShownTarget(val id: String?)

/** The write that nests projects; its failure is a value, as for every other write. */
interface ProjectTreeWrites {
    /**
     * Puts the project under [parentId], or at the top level for `null`: one write of the project's `parent` relation.
     * The server's guard refuses a project under itself, a system project, a parent that lies below the project and a
     * tree deeper than [PROJECT_TREE_MAX_DEPTH] as [ProjectMoveOutcome.Refused]; [MoveProject] asks the tree first.
     * [over] is the parent the person saw: in a space the move is refused when another member put the project elsewhere.
     */
    suspend fun moveProject(
        projectId: String,
        parentId: String?,
        over: ShownTarget? = null,
    ): RepositoryResult<ProjectMoveOutcome>
}
