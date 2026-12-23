package cz.alldots.app.sdk

import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.HttpSempApprovalRepository
import cz.alldots.app.data.HttpSempProjectAgentRepository
import cz.alldots.app.data.HttpSempProjectTaskRepository
import cz.alldots.app.data.HttpSempRepository
import cz.alldots.app.data.HttpSempRunRepository
import cz.alldots.app.data.HttpSempStatusRepository
import cz.alldots.app.domain.SempApprovalRepository
import cz.alldots.app.domain.SempApprovalTenants
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.presentation.SempApprovalsViewModel
import cz.alldots.app.presentation.SempBubbleViewModel
import cz.alldots.app.presentation.SempChatsViewModel
import cz.alldots.app.presentation.SempProjectAgentViewModel
import cz.alldots.app.presentation.SempProjectAgentViewModelFactory
import cz.alldots.app.presentation.SempRunViewModel
import cz.alldots.app.presentation.SempSession
import cz.alldots.app.presentation.SempStatusViewModel
import cz.alldots.app.presentation.SempThreadStart
import cz.alldots.app.presentation.SempThreadViewModel
import cz.alldots.app.presentation.SempViewModelFactory

/**
 * The Semp part of [HomeSDK]: the chat, its history, the status of Semp, the runs of the agent, the approval requests,
 * the agent of a project and the bubble. Its session (what is staged on the bubble, which notices were closed) lives
 * as long as the SDK, that is, as long as the window. Every call creates a new ViewModel that the caller owns.
 *
 * The approval requests are the person's own and those of every space of [spaces] they own, read and decided through
 * [approvalsOf] that space; everything else here is of the personal tenant.
 */
class SempSDK internal constructor(
    api: AuthenticatedApi,
    spaces: SpacesRepository,
    approvalsOf: (spaceId: String) -> SempApprovalRepository,
) {
    private val runs = HttpSempRunRepository(api)
    private val tasks = HttpSempProjectTaskRepository(api)
    private val viewModels = SempViewModelFactory(
        HttpSempRepository(api),
        HttpSempStatusRepository(api),
        runs,
        SempApprovalTenants(
            HttpSempApprovalRepository(api),
            spaces::spaces,
            { spaceId -> api.spaceAccess(spaceId).refreshFromServer() },
            approvalsOf,
        ),
        tasks,
        SempSession(),
        api.enabledAppModules,
        api.changes.events,
        spaces::spaces,
        api.lostSpaces,
    )
    private val agents = SempProjectAgentViewModelFactory(HttpSempProjectAgentRepository(api), tasks, runs)

    /**
     * A conversation. [threadId] names the thread of [SempThreadStart.EXISTING]; [inboxItemId] the Inbox item of
     * [SempThreadStart.ITEM]; [title] and [meta] name what the thread is about, as the screen that opened it knows.
     */
    fun threadViewModel(
        start: SempThreadStart,
        threadId: String?,
        inboxItemId: String?,
        title: String?,
        meta: String?,
    ): SempThreadViewModel = viewModels.threadViewModel(start, threadId, inboxItemId, title, meta)

    fun chatsViewModel(): SempChatsViewModel = viewModels.chatsViewModel()

    fun statusViewModel(): SempStatusViewModel = viewModels.statusViewModel()

    /** The run [runId]; [messageId] narrows it to one answer of a chat run. */
    fun runViewModel(runId: String, messageId: String?): SempRunViewModel = agents.runViewModel(runId, messageId)

    /**
     * The approval requests. With an [approvalId] they open with that request, one of the space [spaceId] or, without
     * a space, a personal one.
     */
    fun approvalsViewModel(approvalId: String?, spaceId: String?): SempApprovalsViewModel =
        viewModels.approvalsViewModel(approvalId, spaceId)

    fun projectAgentViewModel(projectId: String): SempProjectAgentViewModel =
        agents.projectAgentViewModel(projectId)

    fun bubbleViewModel(): SempBubbleViewModel = viewModels.bubbleViewModel()
}
