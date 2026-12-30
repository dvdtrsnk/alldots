package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.CountSempApprovals
import cz.alldots.app.domain.DecideSempApproval
import cz.alldots.app.domain.FindSempApproval
import cz.alldots.app.domain.FindSempMentions
import cz.alldots.app.domain.GetSempApproval
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.ListSempApprovals
import cz.alldots.app.domain.ListSempThreads
import cz.alldots.app.domain.LoadOlderSempMessages
import cz.alldots.app.domain.LoadSempConversation
import cz.alldots.app.domain.LoadSempReview
import cz.alldots.app.domain.LoadSempRunSteps
import cz.alldots.app.domain.LoadSempStatus
import cz.alldots.app.domain.LoadSempStatusSummary
import cz.alldots.app.domain.RegenerateSempReply
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.RetrySempReply
import cz.alldots.app.domain.RetrySempRun
import cz.alldots.app.domain.RevertSempChanges
import cz.alldots.app.domain.SempApprovalTenants
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.SempProjectTaskRepository
import cz.alldots.app.domain.SempRepository
import cz.alldots.app.domain.SempReverts
import cz.alldots.app.domain.SempRunRepository
import cz.alldots.app.domain.SempStatusRepository
import cz.alldots.app.domain.SendSempMessage
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.UploadSempFile
import cz.alldots.app.domain.note.NotePageInfo
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.datetime.Clock
import kotlinx.datetime.Instant
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates the Semp ViewModels, whose constructors are internal, for the SDK in the umbrella module. Hidden from
 * Objective-C and Swift so that the domain ports it takes stay out of the exported native API. [session] is what the
 * bubble and the chats of one window share; the bubble, the chats and the requests read the waiting requests again
 * after each of [approvalChanges]. [spaces] lists the spaces the person has, and [lostSpaces] names each one they lose.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class SempViewModelFactory(
    private val chats: SempRepository,
    private val status: SempStatusRepository,
    private val runs: SempRunRepository,
    private val approvals: SempApprovalTenants,
    private val tasks: SempProjectTaskRepository,
    private val session: SempSession,
    private val enabledAppModules: Flow<Set<AppModuleKey>> = emptyFlow(),
    private val changes: Flow<Unit> = emptyFlow(),
    private val spaces: suspend () -> RepositoryResult<List<Space>> = { RepositoryResult.Content(emptyList()) },
    private val lostSpaces: Flow<String> = emptyFlow(),
    private val approvalChanges: Flow<Unit> = emptyFlow(),
    private val now: () -> Instant = { Clock.System.now() },
    private val tenants: ItemTenants = ItemTenants(),
    private val changeMarks: SempChangeMarks = SempChangeMarks(),
    private val pageInfo: suspend (itemId: String, spaceId: String?) -> RepositoryResult<NotePageInfo> = { _, _ ->
        RepositoryResult.Content(NotePageInfo(title = "", blocks = emptyList(), lastEditedAt = null))
    },
) {
    private val reverts = SempReverts()

    private fun approvalFlow() = SempApprovalFlow(DecideSempApproval(approvals), GetSempApproval(approvals))

    /**
     * One new ViewModel per call; the caller owns it. [threadId] names the thread of [SempThreadStart.EXISTING],
     * [inboxItemId] the Inbox item of [SempThreadStart.ITEM]; [title] and [meta] are how the screen that opened the
     * thread named what it is about.
     */
    fun threadViewModel(
        start: SempThreadStart,
        threadId: String?,
        inboxItemId: String?,
        title: String?,
        meta: String?,
    ): SempThreadViewModel {
        val reader = SempThreadReader(
            LoadSempConversation(chats),
            ListSempThreads(chats),
            LoadSempStatusSummary(status),
            GetSempApproval(approvals),
            spaces,
        )
        val send =
            SempSendCases(
                SendSempMessage(chats),
                RetrySempReply(chats),
                RegenerateSempReply(chats),
                RevertSempChanges(chats, reverts),
                tasks,
                reverts,
            )
        val origin = SempThreadOrigin(
            start, threadId, inboxItemId,
            SempSubject(title, meta).takeIf {
                title != null || meta != null
            }
        )
        val services = SempThreadServices(
            reader,
            send,
            LoadOlderSempMessages(chats),
            LoadSempRunSteps(runs),
            approvalFlow(),
            SempComposeCases(UploadSempFile(chats), FindSempMentions(chats)),
            now,
            pageInfo,
        )
        return SempThreadViewModel(origin, session, services, lostSpaces, tenants, changeMarks)
    }

    fun reviewViewModel(): SempReviewViewModel =
        SempReviewViewModel(changeMarks, LoadSempReview(chats), RevertSempChanges(chats, reverts), reverts)

    fun chatsViewModel(): SempChatsViewModel = SempChatsViewModel(
        SempChatsReads(ListSempThreads(chats), ListSempApprovals(approvals), CountSempApprovals(approvals)),
        approvalFlow(),
        lostSpaces,
        approvalChanges,
    )

    fun statusViewModel(): SempStatusViewModel = SempStatusViewModel(
        LoadSempStatus(status),
        SempStatusFixes(RetrySempRun(runs), RetrySempReply(chats), tasks),
        enabledAppModules,
        changes,
        tenants,
    )

    /** The queue; with an [approvalId] it opens with that request, one of the space [spaceId] or a personal one. */
    fun approvalsViewModel(approvalId: String?, spaceId: String?): SempApprovalsViewModel = SempApprovalsViewModel(
        SempApprovalReads(ListSempApprovals(approvals), CountSempApprovals(approvals), FindSempApproval(approvals)),
        approvalFlow(),
        approvalId?.let { SempApprovalOpening(it, spaceId) },
        lostSpaces,
        approvalChanges,
    )

    fun bubbleViewModel(): SempBubbleViewModel =
        SempBubbleViewModel(
            session,
            CountSempApprovals(approvals),
            ListSempThreads(chats),
            lostSpaces,
            approvalChanges,
        )
}
