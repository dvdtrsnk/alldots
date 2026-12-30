package cz.alldots.app.presentation

import cz.alldots.app.domain.LastingIds
import cz.alldots.app.domain.MailContentRepository
import cz.alldots.app.domain.MailDraftRepository
import cz.alldots.app.domain.MailProjectNames
import cz.alldots.app.domain.MailRepository
import cz.alldots.app.domain.MailSpaceSharing
import cz.alldots.app.domain.MailThreadChangesRepository
import cz.alldots.app.domain.MailThreadListCache
import cz.alldots.app.domain.MailboxRepository
import cz.alldots.app.domain.NoMailThreadListCache
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncMailThreadList
import cz.alldots.app.domain.SyncTopic
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.merge
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates the mail ViewModels, whose constructors are internal, for the SDK in the umbrella module. Hidden from
 * Objective-C and Swift so that the repositories it takes stay out of the exported native API. The mailbox screens,
 * the drafts and the thread list follow the mail changes the server reports through [sync]; the thread list keeps its
 * rows in [threadLists]. A thread drops its link to a space once [lostSpaces] names that space.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
@Suppress("LongParameterList") // Each repository the mail screens read and what they follow of the window.
class MailViewModelFactory(
    private val mail: MailRepository,
    private val threadChanges: MailThreadChangesRepository,
    private val drafts: MailDraftRepository,
    private val mailboxes: MailboxRepository,
    private val content: MailContentRepository,
    private val projectNames: MailProjectNames,
    private val sharing: MailSpaceSharing,
    private val changes: Flow<Unit> = emptyFlow(),
    private val sync: SyncChanges = SyncChanges(),
    private val threadLists: MailThreadListCache = NoMailThreadListCache(),
    undo: UndoCenter? = null,
    private val lostSpaces: Flow<String> = emptyFlow(),
    private val lastingIds: LastingIds = LastingIds.Unchanged,
) {
    private val mailUndo = undo?.let { MailUndo(mail, it) }

    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun threadsViewModel(start: MailListStart): MailThreadsViewModel = MailThreadsViewModel(
        mail,
        mailboxes,
        content,
        SyncMailThreadList(mail, threadChanges, threadLists),
        projectNames,
        sharing,
        start,
        changes,
        mailChanges(),
        mailUndo,
        lastingIds,
    )

    fun threadViewModel(
        threadId: String,
        showsHtml: Boolean = false,
        followsChanges: Boolean = false,
    ): MailThreadViewModel = MailThreadViewModel(
        threadId,
        mail,
        drafts,
        content,
        sharing,
        lostSpaces,
        changes,
        mailUndo,
        showsHtml,
        if (followsChanges) merge(changes, mailChanges()) else emptyFlow(),
    )

    private fun mailChanges(): Flow<Unit> =
        merge(sync.changes(SyncTopic.MAIL_THREADS), sync.changes(SyncTopic.MAIL_ACCOUNTS))

    fun composeViewModel(start: MailComposeStart): MailComposeViewModel =
        MailComposeViewModel(start, drafts, mailboxes, mail, sharing)

    fun draftsViewModel(): MailDraftsViewModel =
        MailDraftsViewModel(drafts, merge(changes, sync.changes(SyncTopic.MAIL_ACCOUNTS)))

    fun foldersViewModel(): MailFoldersViewModel =
        MailFoldersViewModel(mail, mailboxes, merge(changes, sync.changes(SyncTopic.MAIL_ACCOUNTS)))
}
