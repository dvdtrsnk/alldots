package cz.alldots.app.presentation

import cz.alldots.app.domain.LastingIds
import cz.alldots.app.domain.ProjectMailRepository
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Makes the screens of the mail of the projects of the space [spaceId], for the SDK in the umbrella module. Hidden from
 * Objective-C and Swift so that the repository it takes stays out of the exported native API.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class ProjectMailViewModelFactory(
    private val spaceId: String,
    private val mail: ProjectMailRepository,
    private val currentUserId: () -> String?,
    private val readOnly: StateFlow<Boolean>,
    private val changes: Flow<Unit>,
    private val lost: Flow<Unit>,
    private val lastingIds: LastingIds = LastingIds.Unchanged,
) {
    fun projectMailViewModel(projectId: String): ProjectMailViewModel =
        ProjectMailViewModel(projectId, spaceId, mail, currentUserId, changes, lost, lastingIds)

    fun projectMailThreadViewModel(threadId: String, showsHtml: Boolean): ProjectMailThreadViewModel =
        ProjectMailThreadViewModel(
            threadId,
            spaceId,
            mail,
            currentUserId,
            { readOnly.value },
            showsHtml,
            changes,
            readOnly,
            lost,
        )
}
