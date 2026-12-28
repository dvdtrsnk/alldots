package cz.alldots.app.data

import cz.alldots.app.core.ProjectTreeRefusal
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map

/** The reasons the server's project tree guard names in the `details.code` of its refusal. */
private val PROJECT_TREE_REFUSALS = mapOf(
    "projectParentSelf" to ProjectTreeRefusal.OWN_PARENT,
    "projectSystemNotNestable" to ProjectTreeRefusal.SYSTEM_NOT_NESTABLE,
    "projectParentCycle" to ProjectTreeRefusal.CYCLE,
    "projectDepthExceeded" to ProjectTreeRefusal.DEPTH_EXCEEDED,
)

/**
 * The answer of a write of a project's `parent`: a success is [ProjectMoveOutcome.Moved], a refusal with one of the
 * guard's reasons is [ProjectMoveOutcome.Refused], and any other failure stays its
 * [cz.alldots.app.core.FailureKind].
 */
internal fun ApiResponse.projectMoveOutcome(): RepositoryResult<ProjectMoveOutcome> {
    val refusal = (this as? ApiResponse.Failure)?.detailsCode()?.let(PROJECT_TREE_REFUSALS::get)
    return if (refusal == null) {
        ignoreBody().map { ProjectMoveOutcome.Moved }
    } else {
        RepositoryResult.Content(ProjectMoveOutcome.Refused(refusal))
    }
}
