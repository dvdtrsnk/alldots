package cz.alldots.app.domain

import cz.alldots.app.core.ProjectTreeRefusal

/** How putting a project under another (or at the top level) ended: [Moved], or [Refused] for the guard's reason. */
sealed interface ProjectMoveOutcome {
    data object Moved : ProjectMoveOutcome

    data class Refused(val refusal: ProjectTreeRefusal) : ProjectMoveOutcome
}
