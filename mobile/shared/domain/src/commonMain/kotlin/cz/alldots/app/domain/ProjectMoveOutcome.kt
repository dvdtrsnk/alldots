package cz.alldots.app.domain

import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.ProjectTreeRefusal

/** How putting a project under another (or at the top level) ended: [Moved], or [Refused] for the guard's reason. */
sealed interface ProjectMoveOutcome {
    data object Moved : ProjectMoveOutcome

    data class Refused(val refusal: ProjectTreeRefusal) : ProjectMoveOutcome

    /** The project goes to another tenant, which is asked about first; [to] is `null` for no parent. */
    data class NeedsItemMove(val to: ProjectRef?) : ProjectMoveOutcome

    /** Sharing refuses the move. */
    data class RefusedBySharing(val refusal: ItemMoveRefusal) : ProjectMoveOutcome
}
