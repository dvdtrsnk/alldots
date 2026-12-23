package cz.alldots.app.presentation

import cz.alldots.app.domain.IndexMailHistory
import cz.alldots.app.domain.InternetAccountRepository
import cz.alldots.app.domain.MailboxRepository
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncTopic
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.merge
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates the internet account ViewModels, whose constructors are internal, for the SDK in the umbrella module.
 * Hidden from Objective-C and Swift so that the repositories it takes stay out of the exported native API. The
 * screens follow the account changes the server reports through [sync]. The list, which the device keeps, also reads
 * again on [changes], as a refresh may show the kept list first and get the server's behind it. An account connected on
 * the list has its history indexed with [indexHistory].
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class InternetAccountViewModelFactory(
    private val accounts: InternetAccountRepository,
    private val mailboxes: MailboxRepository,
    private val indexHistory: IndexMailHistory,
    private val sync: SyncChanges = SyncChanges(),
    private val changes: Flow<Unit> = emptyFlow(),
) {
    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun accountsViewModel(): InternetAccountsViewModel = InternetAccountsViewModel(
        accounts,
        mailboxes,
        indexHistory,
        merge(changes, sync.changes(SyncTopic.MAIL_ACCOUNTS)),
    )

    fun accountViewModel(accountId: String): InternetAccountViewModel =
        InternetAccountViewModel(accountId, accounts, mailboxes, sync.changes(SyncTopic.MAIL_ACCOUNTS))
}
