package cz.alldots.app.sdk

import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.FileInboxAttachmentFiles
import cz.alldots.app.data.HttpInboxCaptureRepository
import cz.alldots.app.data.HttpJournalRepository
import cz.alldots.app.data.MergedJournalRepository
import cz.alldots.app.data.SharedContent
import cz.alldots.app.domain.SpaceZones
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.presentation.InboxCaptureViewModel
import cz.alldots.app.presentation.JournalViewModel
import cz.alldots.app.presentation.JournalViewModelFactory
import kotlinx.coroutines.flow.merge

/** The diary part of [HomeSDK]. Every call creates a new ViewModel that the caller owns. */
class JournalSDK internal constructor(
    api: AuthenticatedApi,
    attachments: FileInboxAttachmentFiles,
    shared: SharedContent,
    zones: SpaceZones,
    syncChanges: SyncChanges,
) {
    private val captures = HttpInboxCaptureRepository(api)
    private val viewModels = JournalViewModelFactory(
        MergedJournalRepository(HttpJournalRepository(api), shared, zones),
        captures,
        captures,
        attachments,
        merge(api.changes.events, syncChanges.changesOfSpaces(SyncTopic.ITEMS)),
        api.enabledAppModules,
    )

    /** [initialDay] is the device's current day, `YYYY-MM-DD`. */
    fun journalViewModel(initialDay: String): JournalViewModel = viewModels.journalViewModel(initialDay)

    /** The capture row of the diary's Inbox. */
    fun inboxCaptureViewModel(): InboxCaptureViewModel = viewModels.inboxCaptureViewModel()
}
