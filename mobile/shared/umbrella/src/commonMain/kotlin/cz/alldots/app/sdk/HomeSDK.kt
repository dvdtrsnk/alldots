package cz.alldots.app.sdk

import cz.alldots.app.core.AppPlatform
import cz.alldots.app.core.AudioPlayer
import cz.alldots.app.core.AudioRecorder
import cz.alldots.app.core.DeviceInfo
import cz.alldots.app.core.InMemoryPushSubscriptionStorage
import cz.alldots.app.core.InMemoryServerEnvironmentStorage
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.InMemorySleepAlarmLedger
import cz.alldots.app.core.InMemoryWakeStorage
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.PushSubscriptionStorage
import cz.alldots.app.core.ServerEnvironmentStorage
import cz.alldots.app.core.SessionStorage
import cz.alldots.app.core.UnavailableAudioPlayer
import cz.alldots.app.core.UnavailableAudioRecorder
import cz.alldots.app.core.UnavailableDeviceAlarms
import cz.alldots.app.data.ApiClient
import cz.alldots.app.data.BatchedSpaceSearches
import cz.alldots.app.data.FileInboxAttachmentFiles
import cz.alldots.app.data.FileMailThreadListCache
import cz.alldots.app.data.HttpAuthRepository
import cz.alldots.app.data.HttpCollectionReads
import cz.alldots.app.data.HttpCollectionWrites
import cz.alldots.app.data.HttpEventMergeRepository
import cz.alldots.app.data.HttpEventSharingRepository
import cz.alldots.app.data.HttpHabitsRepository
import cz.alldots.app.data.HttpInboxRepository
import cz.alldots.app.data.HttpInboxSpaceRepository
import cz.alldots.app.data.HttpMailRepository
import cz.alldots.app.data.HttpMailSpaceRepository
import cz.alldots.app.data.HttpOverviewRepository
import cz.alldots.app.data.HttpPushRepository
import cz.alldots.app.data.HttpSearchRepository
import cz.alldots.app.data.HttpSpacesRepository
import cz.alldots.app.data.InMemoryPlaceholderRepository
import cz.alldots.app.data.MergedCollectionReads
import cz.alldots.app.data.MergedCollectionWrites
import cz.alldots.app.data.MergedHabitsRepository
import cz.alldots.app.data.MergedOverviewRepository
import cz.alldots.app.data.MergedTaskRepository
import cz.alldots.app.data.OfflineLayer
import cz.alldots.app.data.OfflineWarmup
import cz.alldots.app.data.SharedContent
import cz.alldots.app.data.SyncSocket
import cz.alldots.app.data.WarmupMerge
import cz.alldots.app.data.WorkData
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.EventMergeRepository
import cz.alldots.app.domain.EventSharing
import cz.alldots.app.domain.InMemoryRecentSearches
import cz.alldots.app.domain.InboxSpaces
import cz.alldots.app.domain.ItemChanges
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.LoadOverview
import cz.alldots.app.domain.LoadPlaceholderItem
import cz.alldots.app.domain.LoadPlaceholderItems
import cz.alldots.app.domain.MailSpaceSharing
import cz.alldots.app.domain.MailThreadListCache
import cz.alldots.app.domain.MailThreadQuery
import cz.alldots.app.domain.NamedEventMerges
import cz.alldots.app.domain.NoMailThreadListCache
import cz.alldots.app.domain.NoOfflineStatus
import cz.alldots.app.domain.OverviewRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.RevokePushSubscription
import cz.alldots.app.domain.SearchEverything
import cz.alldots.app.domain.SearchEverywhere
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.ServerEnvironments
import cz.alldots.app.domain.SessionStatus
import cz.alldots.app.domain.SpaceSearch
import cz.alldots.app.domain.SpaceZones
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncMailThreadList
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.TenantItemRepository
import cz.alldots.app.domain.note.PageChanges
import cz.alldots.app.domain.spaceId
import cz.alldots.app.presentation.CollectionTarget
import cz.alldots.app.presentation.CollectionViewModel
import cz.alldots.app.presentation.CollectionViewModelFactory
import cz.alldots.app.presentation.DebugAlarmViewModel
import cz.alldots.app.presentation.DebugAlarmViewModelFactory
import cz.alldots.app.presentation.DebugAlarms
import cz.alldots.app.presentation.DebugAlarmsFactory
import cz.alldots.app.presentation.DetailRepositories
import cz.alldots.app.presentation.DetailViewModel
import cz.alldots.app.presentation.HomeViewModel
import cz.alldots.app.presentation.HomeViewModelFactory
import cz.alldots.app.presentation.InboxViewModelFactory
import cz.alldots.app.presentation.InviteeViewModelFactory
import cz.alldots.app.presentation.ItemDetailsViewModel
import cz.alldots.app.presentation.ItemViewModel
import cz.alldots.app.presentation.LoginViewModel
import cz.alldots.app.presentation.OverviewViewModel
import cz.alldots.app.presentation.OverviewViewModelFactory
import cz.alldots.app.presentation.PlayerSeats
import cz.alldots.app.presentation.ProjectChoices
import cz.alldots.app.presentation.SearchViewModel
import cz.alldots.app.presentation.SessionViewModel
import cz.alldots.app.presentation.SettingsViewModel
import cz.alldots.app.presentation.SleepAlarmSync
import cz.alldots.app.presentation.SyncStatusViewModelFactory
import cz.alldots.app.presentation.TasksStart
import cz.alldots.app.presentation.TasksViewModel
import cz.alldots.app.presentation.UndoCenter
import cz.alldots.app.presentation.WakeMissions
import cz.alldots.app.presentation.WorkViewModelFactory
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi

/**
 * Native SDK and composition root of the screens. Its owner decides which screens share its data:
 * Apple owns one instance per window (the one `SharedScreenModelFactory` of each window's `AppComposition`),
 * Android one per process (the Koin `single` in `AppModule.kt`), which every `MainActivity` of the process shares.
 * State that must not be shared between windows or activities therefore does not belong in it. Every call creates
 * a new screen ViewModel that the caller owns: Android retains it in a `ViewModelStore`, SwiftUI releases it
 * through `close()` when the screen is gone.
 *
 * [sessionStorage] is where the signed-in session survives a restart (the Keychain on Apple); the default forgets
 * it with the process. [cacheDirectory] is a directory the system may empty (the app's cache directory), where the
 * mail thread lists of the signed-in account are kept so they open at once and without a connection, and where the
 * Inbox attachments opened are written for the preview; `null` keeps no lists and opens no attachment. Every end of
 * the session empties both: signing out, the server refusing the session, and a restore of a session the server no
 * longer knows. [dataDirectory] is a directory the system keeps (Application Support on Apple), where the
 * answers of the offline set are kept for the signed-in account, so its screens open from the device and without a
 * connection; every window of the process that names it shares what is kept there, and every end of the session
 * empties it as well. The window reads that set ahead of its screens ([OfflineWarmup]) when it starts with a session
 * and when the connection comes back. `null` keeps nothing and every request goes to the server
 * (docs/adr/2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect.md).
 * [device] is recorded by the server at sign-in. [recorder] and [player] are the device's
 * microphone and speaker; the defaults have neither. [pushSubscriptions] holds the id of this device's push
 * subscription, which [DevicePushSDK] registers; signing out revokes it before the server ends the session. [wake]
 * and [sleepAlarms] are the process's wake missions and sleep alarm sync of that [DevicePushSDK], which the sleep
 * screens of every window share; [debugAlarms] are the alarms of the debug tool, which ring through the same device
 * alarms. [serverEnvironments] keeps which deployment the sign-in goes to (the user defaults on Apple); the default is
 * production, forgotten with the process. [previewServerUrl] gives the address of a preview build's backend and is
 * called when a request goes there; with it the sign-in goes there until another deployment is chosen, and without it
 * that deployment is not offered. With [offersSpaces] off, for an app that has no screens of the shared spaces, no
 * screen of the personal tenant lists, merges in or offers anything of a space ([offeredSpaces]).
 *
 * The sync socket of the window ([sync]) tells the calendar, invitation and mailbox screens of this SDK, and an
 * open event's or task's Podrobnosti sheet, when the server changed what they show; a change of any other item
 * reaches every screen that follows the writes of the window, the app modules settings among them. Switching an app
 * module on or off raises every topic, so all of those read again.
 */
@OptIn(ExperimentalAtomicApi::class)
@Suppress("TooManyFunctions") // The composition root of the window, with the entry of each space.
class HomeSDK(
    sessionStorage: SessionStorage = InMemorySessionStorage(),
    device: DeviceInfo =
        DeviceInfo(AppPlatform.IOS, "00000000-0000-4000-8000-000000000000", "Device", "iphone", "0", "0"),
    private val recorder: AudioRecorder = UnavailableAudioRecorder(),
    player: AudioPlayer = UnavailableAudioPlayer(),
    pushSubscriptions: PushSubscriptionStorage = InMemoryPushSubscriptionStorage(),
    cacheDirectory: String? = null,
    dataDirectory: String? = null,
    wake: WakeMissions? = null,
    sleepAlarms: SleepAlarmSync? = null,
    debugAlarms: DebugAlarms? = null,
    serverEnvironments: ServerEnvironmentStorage = InMemoryServerEnvironmentStorage(),
    previewServerUrl: (() -> String)? = null,
    offersSpaces: Boolean = true,
) {
    private val repository = InMemoryPlaceholderRepository()
    private val offline: OfflineLayer? = dataDirectory?.let(OfflineLayer::shared)
    internal val syncChanges = SyncChanges()
    private val auth = HttpAuthRepository(
        ApiClient(),
        sessionStorage,
        device,
        sessionEnded = {
            threadLists.clear()
            attachmentFiles.clear()
            offline?.clear()
        },
        endingSession = { ending -> RevokePushSubscription(HttpPushRepository(ending), pushSubscriptions)() },
        // The screens that reload after a write of this window also reload after a change the server reports.
        changes = ItemChanges(merge(offline?.changes ?: emptyFlow(), syncChanges.changes(SyncTopic.ITEMS))),
        offline = offline,
    )

    private val threadLists: MailThreadListCache =
        cacheDirectory?.let { FileMailThreadListCache(it, auth.api) } ?: NoMailThreadListCache()

    private val attachmentFiles: FileInboxAttachmentFiles = FileInboxAttachmentFiles(cacheDirectory, auth.api)
    private val viewModels =
        HomeViewModelFactory(
            LoadPlaceholderItems(repository),
            LoadPlaceholderItem(repository),
            auth,
            ServerEnvironments(serverEnvironments, auth, previewServerUrl),
        )
    private val collectionReads = HttpCollectionReads(auth.api)

    private val spacesRepository = auth.api.offeredSpaces(offersSpaces)

    /** The shared projects among the person's own, what each tenant holds, and the move of an item between them. */
    internal val shared: SharedContent =
        SharedContent(auth.api, spacesRepository, offersSpaces) { space(it).api }

    init {
        // Unconfined, so that a lost space is forgotten before whoever found it out goes on.
        CoroutineScope(SupervisorJob() + Dispatchers.Unconfined).launch {
            auth.api.lostSpaces.collect(shared.tenants::forget)
        }
    }

    private val collectionViewReads: CollectionReads =
        if (offersSpaces) MergedCollectionReads(Tenant.Personal, collectionReads, shared) else collectionReads

    private val overviewRepository: OverviewRepository = HttpOverviewRepository(auth.api).let { personal ->
        if (offersSpaces) MergedOverviewRepository(personal, shared) else personal
    }

    init {
        val threads = HttpMailRepository(auth.api)
        val mailLists = SyncMailThreadList(threads, threads, threadLists)
        val merged = if (offersSpaces) {
            WarmupMerge(
                MergedCollectionReads(Tenant.Personal, HttpCollectionReads(auth.api), shared),
                MergedOverviewRepository(HttpOverviewRepository(auth.api), shared),
            )
        } else {
            null
        }
        offline?.warmUpWith(
            OfflineWarmup(
                auth.api,
                mailList = {
                    val opening = MailThreadQuery()
                    mailLists.refresh(opening, mailLists.cached(opening))
                },
                merged = merged,
            ),
        )
        CoroutineScope(SupervisorJob() + Dispatchers.Unconfined).launch {
            auth.api.movedItems.collect { moved ->
                if (moved.everything) moved.from.spaceId?.let(shared.tenants::forget)
                shared.tenants.learn(listOf(moved.itemId), moved.to)
            }
        }
    }

    // What a list of several tenants reloads on besides the writes of the window.
    private val sharedChanges = merge(
        auth.api.changes.events,
        syncChanges.changesOfSpaces(SyncTopic.ITEMS),
        auth.api.lostSpaces.map { },
    )

    // The schema is asked for each time rather than kept for the session, so a changed zone of the person is seen.
    private val spaceZones = SpaceZones(spacesRepository::spaces, collectionReads::refreshSchema)
    private val pageChanges = PageChanges(offline?.pages?.changed ?: emptyFlow())

    /** The sync socket of this window and the status of its changes. */
    val sync: SyncSDK = SyncSDK(
        SyncSocket(auth.api, syncChanges, CoroutineScope(SupervisorJob() + Dispatchers.Default), offline, pageChanges),
        SyncStatusViewModelFactory(offline ?: NoOfflineStatus),
    )

    /** The profile and the account screens below it. */
    val account: AccountSDK = AccountSDK.create(
        auth.api,
        auth,
        collectionReads,
        offline ?: NoOfflineStatus,
        shared,
        syncChanges.changesOfSpaces(SyncTopic.ITEMS),
    )

    /** The shared spaces of the person: the list with its invitations, and the settings of one space. */
    val spaces: SpacesSDK = SpacesSDK.create(auth.api)

    /** The sharing of a project and the invitations to projects. */
    val sharing: ProjectSharingSDK = ProjectSharingSDK.create(auth.api)

    /**
     * The id of each space the person lost, once, after the device deleted what it kept of it: the sync socket reads
     * the spaces list again on every connect, and so does a request of a space that the server answers `404`.
     */
    val lostSpaces: Flow<String> get() = auth.api.lostSpaces

    /** The one speaker of the device, which the transcripts of every tenant take turns on. */
    private val playerSeats = PlayerSeats(player)

    private val spaceContents = AtomicReference<Map<String, Pair<Int, SpaceContentSDK>>>(emptyMap())

    /**
     * The content of the space [spaceId]: its overview, collections, tasks and note editor, over repositories bound to
     * that space. The same object is returned until the space is lost ([lostSpaces]), after which a new one is made, so
     * nothing the lost one kept in memory is shown for the space the person joins again.
     */
    fun space(spaceId: String): SpaceContentSDK {
        while (true) {
            val current = spaceContents.load()
            val epoch = auth.api.spaceEpoch(spaceId)
            current[spaceId]?.takeIf { it.first == epoch }?.let { return it.second }
            val changes = SpaceContentSDK.changes(offline?.changes ?: emptyFlow(), syncChanges, spaceId)
            val created = SpaceContentSDK(
                spaceId,
                auth.api.inSpace(spaceId, changes),
                auth,
                HttpSpacesRepository(auth.api),
                syncChanges,
                pageChanges,
                undo,
                lostSpaces,
                calendarChanges,
                recorder,
                playerSeats,
                spaceZones,
                shared,
                changeMarks = changeMarks,
            )
            if (spaceContents.compareAndSet(current, current + (spaceId to (epoch to created))) &&
                auth.api.spaceEpoch(spaceId) == epoch
            ) {
                return created
            }
        }
    }

    // The task lists and the Podrobnosti sheet; any write of the window reaches the open lists of the same window.
    private val work = WorkData(auth.api)

    /** The items of every tenant, each read and changed in the one that holds it; an unknown one is personal. */
    internal val tenantItems: ItemRepository = TenantItemRepository(
        { tenant -> tenant.spaceId?.let { space(it).items } ?: work.details },
        shared.tenants,
        Tenant.Personal,
    )

    /** What a shake of the phone takes back: the changes of tasks and the other screens of the window. */
    val undo: UndoCenter = UndoCenter()

    private val changeMarks = SempChangeMarks()

    private val collectionViewWrites: CollectionWrites = when (val reads = collectionViewReads) {
        is MergedCollectionReads -> MergedCollectionWrites(Tenant.Personal, shared::writesOf, reads, shared)
        else -> HttpCollectionWrites(auth.api, collectionReads)
    }

    /** The generic collection screens: any database's items, and one item of it. */
    val collections: CollectionSDK =
        CollectionSDK(
            CollectionViewModelFactory(
                collectionViewReads,
                collectionViewWrites,
                sharedChanges,
                auth.api.switchedOffAppModules,
                tenantItems,
                undo,
                modulesLoaded = auth.api.appModulesLoaded,
                moves = shared.moves,
                tenants = shared.tenants,
                personalLinks = shared.personalLinks,
                returnedPages = shared.returnedPages,
                choices = ProjectChoices(Tenant.Personal, shared.catalog, shared.moves, shared.sharedCopies),
                changeMarks = changeMarks,
            ),
        )

    private val inboxRepository = HttpInboxRepository(auth.api, collectionReads)

    /** The Inbox screen: the stack of cards the person approves, edits or discards. */
    val inbox: InboxSDK =
        InboxSDK(
            InboxViewModelFactory(
                inboxRepository,
                inboxRepository,
                attachmentFiles,
                InboxSpaces(shared.sharedProjects, HttpInboxSpaceRepository(auth.api), shared.tenants),
                auth.api.changes.events,
                auth.api.lostSpaces,
            ),
        )

    // The search of the overview and of the calendar.
    private val searchEverywhere = SearchEverywhere(
        SearchEverything(HttpSearchRepository(auth.api)),
        BatchedSpaceSearches(shared) {
            (spacesRepository.spaces() as? RepositoryResult.Content)?.value.orEmpty()
                .map { SpaceSearch(it, space(it.id).search) }
        },
    )

    // The overview and its search; the recent searches live as long as this SDK, that is, as long as the window.
    private val overviewViewModels = OverviewViewModelFactory(
        LoadOverview(overviewRepository),
        searchEverywhere,
        InMemoryRecentSearches(),
        auth,
        sharedChanges,
        auth.api.enabledAppModules,
        spacesRepository,
        auth.api.lostSpaces,
        mailChanges = syncChanges.changes(SyncTopic.MAIL_THREADS),
    )

    // The calendar data changes of the window, which its calendar and its Podrobnosti sheets share.
    private val calendarChanges = CalendarChanges()

    // What an event's sheet offers of the spaces; the sheet has neither without them.
    internal val eventSharing: EventSharing? = if (offersSpaces) {
        EventSharing(spacesRepository, HttpEventSharingRepository(auth.api)) { space(it).catalog }
    } else {
        null
    }
    internal val eventMerges: EventMergeRepository? =
        if (offersSpaces) NamedEventMerges(HttpEventMergeRepository(auth.api), shared.sharedProjects) else null

    // The habits of the person's own tenant and of every shared project.
    private val mergedHabits =
        MergedHabitsRepository(HttpHabitsRepository(auth.api), shared) { HttpHabitsRepository(space(it).api) }

    private val workViewModels = MergedTaskRepository(work.tasks, shared) { space(it).tasks }.let { tasks ->
        WorkViewModelFactory(
            tasks,
            tenantItems,
            shared.catalog,
            auth.api.changes,
            DetailRepositories(work.attendance, mergedHabits),
            merge(syncChanges.changes(SyncTopic.CALENDAR), syncChanges.changes(SyncTopic.INVITATIONS)),
            calendarChanges,
            undo,
            auth.api.enabledAppModules,
            lists = tasks,
            tenants = shared.tenants,
            me = { (auth.status.value as? SessionStatus.SignedIn)?.session?.user?.id },
            directoryOf = { space(it).directory },
            lostSpaces = auth.api.lostSpaces,
            spaceChanges = syncChanges.changesOfSpaces(SyncTopic.ITEMS),
            sharing = eventSharing,
            merges = eventMerges,
            choices = ProjectChoices(Tenant.Personal, shared.catalog, shared.moves, shared.sharedCopies),
            changeMarks = changeMarks,
        )
    }

    /** The Tasks screen. [today] is `yyyy-MM-dd`, asked again whenever the screen groups its tasks. */
    fun tasksViewModel(today: () -> String, start: TasksStart): TasksViewModel =
        workViewModels.tasksViewModel(today, start)

    /** The Podrobnosti sheet of the task or event [itemId]. */
    fun itemDetailsViewModel(kind: ItemKind, itemId: String): ItemDetailsViewModel =
        workViewModels.itemDetailsViewModel(kind, itemId)

    /** The picker of whom to invite to an event from its Podrobnosti sheet. */
    val invitees: InviteeSDK = InviteeSDK(InviteeViewModelFactory(work.people, work.mailboxes))

    /** The mail screens: the thread list, a thread, writing a message, the mailboxes and the accounts. */
    val mail: MailSDK = MailSDK(
        auth.api,
        syncChanges,
        threadLists,
        undo,
        MailSpaceSharing(shared.sharedProjects, HttpMailSpaceRepository(auth.api), shared.catalog),
    )

    /** The mail signals of a project: which people, domains and keywords mark its threads. */
    val mailSignals: MailSignalsSDK = MailSignalsSDK(auth.api)

    fun homeViewModel(): HomeViewModel = viewModels.homeViewModel()

    /** The overview; the [lasting] one of a window that shows it all the time follows the unread mail on the server too. */
    fun overviewViewModel(lasting: Boolean = false): OverviewViewModel =
        if (lasting) overviewViewModels.lastingOverviewViewModel() else overviewViewModels.overviewViewModel()

    fun searchViewModel(): SearchViewModel = overviewViewModels.searchViewModel()

    fun detailViewModel(itemId: String): DetailViewModel = viewModels.detailViewModel(itemId)

    fun settingsViewModel(): SettingsViewModel = viewModels.settingsViewModel()

    fun sessionViewModel(): SessionViewModel = viewModels.sessionViewModel()

    fun loginViewModel(): LoginViewModel = viewModels.loginViewModel()

    /** The form that sets a new password with a reset link. */
    val passwordReset: PasswordResetSDK = PasswordResetSDK(viewModels)

    /** The debug menu's choice of the deployment the app signs in to. */
    val serverEnvironment: ServerEnvironmentSDK = ServerEnvironmentSDK(viewModels)

    /** The diary. */
    val journal: JournalSDK = JournalSDK(auth.api, attachmentFiles, shared, spaceZones, syncChanges)

    /** The note editor of pages, Journal periods and texts kept elsewhere. */
    val noteEditor: NoteEditorSDK = NoteEditorSDK(auth.api, pageChanges, undo, changeMarks = changeMarks)

    /** The sleep plans, night exceptions and settings. */
    val sleep: SleepSDK = SleepSDK(auth.api, wake, sleepAlarms)

    // Without the process's alarms the tool has a device that has none, which refuses every alarm as unsupported.
    private val debugViewModels = DebugAlarmViewModelFactory(
        debugAlarms ?: DebugAlarmsFactory(
            UnavailableDeviceAlarms(),
            InMemorySleepAlarmLedger(),
            WakeMissions(InMemoryWakeStorage(), UnavailableDeviceAlarms()),
        ).debugAlarms(),
    )

    /** The debug tool of the device's alarms. */
    fun debugAlarmViewModel(): DebugAlarmViewModel = debugViewModels.debugAlarmViewModel()

    /** The calendar, its calendars list, its invitations and the new item form. */
    val calendar: CalendarSDK = CalendarSDK(
        auth.api,
        syncChanges,
        calendarChanges,
        tenantItems,
        undo,
        spacesRepository,
        spaceZones,
        searchEverywhere,
        { spaceId -> space(spaceId).calendars },
        auth.api.lostSpaces,
        shared,
    ) { (auth.status.value as? SessionStatus.SignedIn)?.session?.user?.id }

    /** The assistant: the chat and its history, the status of Semp, runs, approvals, a project's agent and the bubble. */
    val semp: SempSDK = SempSDK(
        auth.api,
        syncChanges,
        spacesRepository,
        { spaceId -> space(spaceId).approvals },
        shared,
        { spaceId -> space(spaceId).api },
        changeMarks = changeMarks,
    )

    /** The habits: the series the person tracks, with their streaks and days. */
    val habits: HabitsSDK = HabitsSDK(auth.api, mergedHabits, syncChanges)

    /** App blocking: its settings and the pause before opening another app. */
    val appBlocking: AppBlockingSDK = AppBlockingSDK(auth.api)

    /** The recordings, the recorder, the transcript and the page of an event. */
    val recordings: RecordingsSDK = RecordingsSDK.create(
        auth.api,
        work.details,
        recorder,
        playerSeats,
        shared,
        syncChanges,
    )
}

/** The screens of the generic collection engine; [HomeSDK.collections] hands it out. */
class CollectionSDK internal constructor(private val factory: CollectionViewModelFactory) {

    /** A collection of the items of one database that [target] selects. */
    fun collectionViewModel(target: CollectionTarget): CollectionViewModel = factory.collectionViewModel(target)

    /** The detail of one item; [databaseKeyHint] is the canonical key of its database, if the caller knows it. */
    fun itemViewModel(itemId: String, databaseKeyHint: String?): ItemViewModel =
        factory.itemViewModel(itemId, databaseKeyHint)
}
