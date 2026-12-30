package cz.alldots.app.sdk

import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.HttpMailContentRepository
import cz.alldots.app.data.HttpMailDraftRepository
import cz.alldots.app.data.HttpMailHistoryRepository
import cz.alldots.app.data.HttpMailRepository
import cz.alldots.app.data.HttpMailboxRepository
import cz.alldots.app.data.ImapMailHistorySource
import cz.alldots.app.data.lastingIds
import cz.alldots.app.domain.IndexMailHistory
import cz.alldots.app.domain.MailSpaceSharing
import cz.alldots.app.domain.MailThreadListCache
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.presentation.InternetAccountViewModel
import cz.alldots.app.presentation.InternetAccountViewModelFactory
import cz.alldots.app.presentation.InternetAccountsViewModel
import cz.alldots.app.presentation.MailComposeStart
import cz.alldots.app.presentation.MailComposeViewModel
import cz.alldots.app.presentation.MailDraftsViewModel
import cz.alldots.app.presentation.MailFoldersViewModel
import cz.alldots.app.presentation.MailListStart
import cz.alldots.app.presentation.MailThreadViewModel
import cz.alldots.app.presentation.MailThreadsViewModel
import cz.alldots.app.presentation.MailViewModelFactory
import cz.alldots.app.presentation.UndoCenter

/** The mail screens and the internet accounts, which are the mailboxes; [HomeSDK.mail] hands it out. */
class MailSDK internal constructor(
    private val factory: MailViewModelFactory,
    private val accounts: InternetAccountViewModelFactory,
) {
    internal constructor(
        api: AuthenticatedApi,
        sync: SyncChanges,
        threadLists: MailThreadListCache,
        undo: UndoCenter,
        sharing: MailSpaceSharing,
    ) : this(HttpMailboxRepository(api), HttpMailRepository(api), api, sync, threadLists, undo, sharing)

    @Suppress("LongParameterList") // One repository can be several ports of the mail screens.
    private constructor(
        mailboxes: HttpMailboxRepository,
        mail: HttpMailRepository,
        api: AuthenticatedApi,
        sync: SyncChanges,
        threadLists: MailThreadListCache,
        undo: UndoCenter,
        sharing: MailSpaceSharing,
    ) : this(
        MailViewModelFactory(
            mail,
            mail,
            HttpMailDraftRepository(api),
            mailboxes,
            HttpMailContentRepository(api),
            mail,
            sharing,
            api.changes.events,
            sync,
            threadLists,
            undo,
            api.lostSpaces,
            api.lastingIds,
        ),
        InternetAccountViewModelFactory(
            mailboxes,
            mailboxes,
            IndexMailHistory(HttpMailHistoryRepository(api), ImapMailHistorySource()),
            sync,
            api.changes.events,
        ),
    )

    /** The thread list that [start] selects. */
    fun threadsViewModel(start: MailListStart): MailThreadsViewModel = factory.threadsViewModel(start)

    /**
     * The thread [threadId]; [showsHtml] is for a screen that shows the messages as HTML and not only as text, and
     * [followsChanges] for one that stays open beside others and reads the thread again when it changes elsewhere.
     */
    fun threadViewModel(threadId: String, showsHtml: Boolean, followsChanges: Boolean): MailThreadViewModel =
        factory.threadViewModel(threadId, showsHtml, followsChanges)

    fun composeViewModel(start: MailComposeStart): MailComposeViewModel = factory.composeViewModel(start)

    fun draftsViewModel(): MailDraftsViewModel = factory.draftsViewModel()

    fun foldersViewModel(): MailFoldersViewModel = factory.foldersViewModel()

    fun internetAccountsViewModel(): InternetAccountsViewModel = accounts.accountsViewModel()

    fun internetAccountViewModel(accountId: String): InternetAccountViewModel = accounts.accountViewModel(accountId)
}
