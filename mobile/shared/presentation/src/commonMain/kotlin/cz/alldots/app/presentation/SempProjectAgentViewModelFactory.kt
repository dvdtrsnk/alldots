package cz.alldots.app.presentation

import cz.alldots.app.domain.EditSempProjectAgent
import cz.alldots.app.domain.ListSempProjectRuns
import cz.alldots.app.domain.LoadSempProjectAgent
import cz.alldots.app.domain.LoadSempRun
import cz.alldots.app.domain.LoadSempRunSteps
import cz.alldots.app.domain.RetrySempRun
import cz.alldots.app.domain.SempProjectAgentRepository
import cz.alldots.app.domain.SempProjectTaskRepository
import cz.alldots.app.domain.SempRunRepository
import cz.alldots.app.domain.SempSpaceAgentRepository
import cz.alldots.app.domain.SpaceAccess
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/** The agent of one shared space: what the member may do there, and what its owner manages. */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class SempSpace(val access: SpaceAccess, val owner: SempSpaceAgentRepository)

/**
 * Creates the page of a project's agent and the page of one of its runs, whose constructors are internal, for the SDK
 * in the umbrella module. The repositories are the person's own tenant's, or with [space] that space's. Hidden from
 * Objective-C and Swift so that the domain ports it takes stay out of the exported native API.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class SempProjectAgentViewModelFactory(
    private val agent: SempProjectAgentRepository,
    private val tasks: SempProjectTaskRepository,
    private val runs: SempRunRepository,
    private val space: SempSpace? = null,
) {
    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun projectAgentViewModel(projectId: String): SempProjectAgentViewModel = SempProjectAgentViewModel(
        projectId,
        SempProjectAgentCases(
            LoadSempProjectAgent(agent), EditSempProjectAgent(agent), tasks, ListSempProjectRuns(runs), space?.owner,
        ),
        space?.access,
    )

    /** The run [runId]; [messageId] narrows it to one answer of a chat run. */
    fun runViewModel(runId: String, messageId: String?): SempRunViewModel = SempRunViewModel(
        runId, messageId, LoadSempRun(runs), LoadSempRunSteps(runs), RetrySempRun(runs), space?.access,
    )
}
