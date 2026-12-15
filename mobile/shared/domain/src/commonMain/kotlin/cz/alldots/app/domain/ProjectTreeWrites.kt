package cz.alldots.app.domain

/** The write that nests projects; its failure is a value, as for every other write. */
interface ProjectTreeWrites {
    /**
     * Puts the project under [parentId], or at the top level for `null`: one write of the project's `parent` relation.
     * The server's guard refuses a project under itself, a system project, a parent that lies below the project and a
     * tree deeper than [PROJECT_TREE_MAX_DEPTH] as [ProjectMoveOutcome.Refused]; [MoveProject] asks the tree first.
     */
    suspend fun moveProject(projectId: String, parentId: String?): RepositoryResult<ProjectMoveOutcome>
}
