package cz.alldots.app.sdk

import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.BatchedSempApprovalReads
import cz.alldots.app.data.HttpSempApprovalRepository
import cz.alldots.app.data.HttpSempProjectAgentRepository
import cz.alldots.app.data.HttpSempProjectTaskRepository
import cz.alldots.app.data.HttpSempRepository
import cz.alldots.app.data.HttpSempRunRepository
import cz.alldots.app.data.HttpSempStatusRepository
import cz.alldots.app.data.SharedContent
import cz.alldots.app.domain.SempApprovalRepository
import cz.alldots.app.domain.SempApprovalTenants
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.SempReverts
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.presentation.SempApprovalsViewModel
import cz.alldots.app.presentation.SempBubbleViewModel
import cz.alldots.app.presentation.SempChatsViewModel
import cz.alldots.app.presentation.SempProjectAgentViewModel
import cz.alldots.app.presentation.SempProjectAgentViewModelFactory
import cz.alldots.app.presentation.SempReviewViewModel
import cz.alldots.app.presentation.SempRunViewModel
import cz.alldots.app.presentation.SempSession
import cz.alldots.app.presentation.SempStatusViewModel
import cz.alldots.app.presentation.SempThreadStart
import cz.alldots.app.presentation.SempThreadViewModel
import cz.alldots.app.presentation.SempViewModelFactory
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.merge

/**
 * The Semp part of [HomeSDK]: the chat, its history, the status of Semp, the runs of the agent, the approval requests,
 * the agent of a project and the bubble. Its session (what is staged on the bubble, which notices were closed) is that
 * of the window and belongs to one sign-in, whose end [sessionChanges] tells. Every call creates a new ViewModel that
 * the caller owns.
 *
 * The approval requests are the person's own and those of every space of [spaces] they own, read and decided through
 * [approvalsOf] that space, and an item attached to a message is looked up in the tenant it is in, through [inSpace]
 * for a space; everything else here is of the personal tenant.
 */
@Suppress("LongParameterList") // What the screens of Semp share with the rest of the window, one part each.
class SempSDK internal constructor(
    private val api: AuthenticatedApi,
    private val sync: SyncChanges,
    private val spaces: SpacesRepository,
    private val approvalsOf: (spaceId: String) -> SempApprovalRepository,
    private val shared: SharedContent,
    private val inSpace: (String) -> AuthenticatedApi,
    private val sessionChanges: Flow<*>,
    followsApprovals: Boolean = false,
    private val changeMarks: SempChangeMarks = SempChangeMarks(),
    private val reverts: SempReverts = SempReverts(),
) {
    private val runs = HttpSempRunRepository(api)
    private val tasks = HttpSempProjectTaskRepository(api)
    private val viewModels = SempViewModelFactory(
        HttpSempRepository(api, inSpace, shared.tenants),
        HttpSempStatusRepository(api),
        runs,
        SempApprovalTenants(
            HttpSempApprovalRepository(api),
            spaces::spaces,
            { spaceId -> api.spaceAccess(spaceId).refreshFromServer() },
            approvalsOf,
            BatchedSempApprovalReads(api),
        ),
        tasks,
        SempSession(api::account, sessionChanges),
        api.enabledAppModules,
        api.changes.events,
        spaces::spaces,
        api.lostSpaces,
        // The requests and their count are first answered with the kept ones, and new ones behind them are told as a
        // change of the window.
        if (followsApprovals) {
            merge(
                sync.changes(SyncTopic.APPROVALS),
                sync.changesOfSpaces(SyncTopic.APPROVALS),
                api.changes.events,
            )
        } else {
            emptyFlow()
        },
        tenants = shared.tenants,
        changeMarks = changeMarks,
        reverts = reverts,
    )
    private val agents = SempProjectAgentViewModelFactory(HttpSempProjectAgentRepository(api), tasks, runs)

    /**
     * The same Semp with a session of its own, for one of several windows over one [HomeSDK]. It also reads the waiting
     * requests and their count again when the server reports a change of one, as such a window shows the count all the
     * time and keeps its pages open.
     */
    fun forWindow(): SempSDK =
        SempSDK(
            api, sync, spaces, approvalsOf, shared, inSpace, sessionChanges,
            followsApprovals = true,
            changeMarks = changeMarks,
            reverts = reverts,
        )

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

    /** The bar over a page that shows what a reply changed in it. */
    fun reviewViewModel(): SempReviewViewModel = viewModels.reviewViewModel()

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
