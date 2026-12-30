package cz.alldots.app.sdk

import cz.alldots.app.core.AudioRecorder
import cz.alldots.app.core.ItemKind
import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.HttpCalendarAgendaRepository
import cz.alldots.app.data.HttpCalendarCatalogRepository
import cz.alldots.app.data.HttpCalendarRepository
import cz.alldots.app.data.HttpCollectionReads
import cz.alldots.app.data.HttpCollectionWrites
import cz.alldots.app.data.HttpEventBindingRepository
import cz.alldots.app.data.HttpHabitsRepository
import cz.alldots.app.data.HttpProjectMailRepository
import cz.alldots.app.data.HttpSearchRepository
import cz.alldots.app.data.HttpSempApprovalRepository
import cz.alldots.app.data.HttpSempProjectAgentRepository
import cz.alldots.app.data.HttpSempProjectTaskRepository
import cz.alldots.app.data.HttpSempRunRepository
import cz.alldots.app.data.HttpSempSpaceAgentRepository
import cz.alldots.app.data.HttpSpaceOverviewRepository
import cz.alldots.app.data.MergedCollectionReads
import cz.alldots.app.data.MergedCollectionWrites
import cz.alldots.app.data.RecordingsData
import cz.alldots.app.data.SharedContent
import cz.alldots.app.data.SpaceCalendars
import cz.alldots.app.data.WorkData
import cz.alldots.app.domain.AuthRepository
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.InMemoryRecentSearches
import cz.alldots.app.domain.ItemChanges
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.LoadOverview
import cz.alldots.app.domain.SearchEverything
import cz.alldots.app.domain.SearchEverywhere
import cz.alldots.app.domain.SempApprovalRepository
import cz.alldots.app.domain.SempChangeMarks
import cz.alldots.app.domain.SessionStatus
import cz.alldots.app.domain.SpaceDirectory
import cz.alldots.app.domain.SpaceZones
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.domain.TaskRepository
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.note.PageChanges
import cz.alldots.app.presentation.CollectionViewModelFactory
import cz.alldots.app.presentation.DetailRepositories
import cz.alldots.app.presentation.ItemDetailsViewModel
import cz.alldots.app.presentation.MeetingViewModel
import cz.alldots.app.presentation.MemberPickerViewModel
import cz.alldots.app.presentation.OverviewViewModel
import cz.alldots.app.presentation.OverviewViewModelFactory
import cz.alldots.app.presentation.PlayerSeats
import cz.alldots.app.presentation.ProjectChoices
import cz.alldots.app.presentation.ProjectMailThreadViewModel
import cz.alldots.app.presentation.ProjectMailViewModel
import cz.alldots.app.presentation.ProjectMailViewModelFactory
import cz.alldots.app.presentation.RecorderViewModel
import cz.alldots.app.presentation.RecordingsViewModel
import cz.alldots.app.presentation.SempProjectAgentViewModel
import cz.alldots.app.presentation.SempProjectAgentViewModelFactory
import cz.alldots.app.presentation.SempRunViewModel
import cz.alldots.app.presentation.SempSpace
import cz.alldots.app.presentation.SpaceRecordingsViewModelFactory
import cz.alldots.app.presentation.TasksStart
import cz.alldots.app.presentation.TasksViewModel
import cz.alldots.app.presentation.TranscriptViewModel
import cz.alldots.app.presentation.UndoCenter
import cz.alldots.app.presentation.WorkViewModelFactory
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge

/**
 * The content of one shared space: the screens of [HomeSDK] that a space has, over repositories bound to the space, so
 * what they request, keep, queue and reload on is the space's and no other tenant's. Its recordings, recorder and
 * transcripts, the page of an event and the agent of a project read and write the space's. [recorder] is the
 * device's microphone and [playerSeats] share its speaker with the other tenants. A route of a family that stays
 * personal (the calendar beyond what a space serves, mail, the Inbox, the chat with Semp, the journal and sleep) is not
 * sent from here; [HomeSDK.space] hands it out. The tasks routes are served in a space, and the habit of a series and
 * the habits are sent there.
 *
 * [lost] emits once when the person is no member of the space any more, after the device deleted what it kept of it;
 * the app closes the space's screens on it, those under a screen or a sheet of something else once that is gone.
 */
// The composition root hands over each part a space shares with the window, and builds each screen of the space.
@Suppress("LongParameterList", "TooManyFunctions")
class SpaceContentSDK internal constructor(
    val spaceId: String,
    internal val api: AuthenticatedApi,
    auth: AuthRepository,
    spaces: SpacesRepository,
    syncChanges: SyncChanges,
    pageChanges: PageChanges,
    undo: UndoCenter,
    lostSpaces: Flow<String>,
    calendarChanges: CalendarChanges,
    recorder: AudioRecorder,
    playerSeats: PlayerSeats,
    zones: SpaceZones,
    internal val shared: SharedContent,
    changeMarks: SempChangeMarks,
) {
    private val reads = HttpCollectionReads(api)
    private val work = WorkData(api)

    /** What the member may do in the space; a screen of it offers no edit while it can only read. */
    private val access = api.spaceAccess(spaceId)

    private val projectMail = HttpProjectMailRepository(api)

    /** Raised by what the server reports for the space and by the writes of its window. */
    private val projectMailChanges =
        merge(syncChanges.changes(SyncTopic.ITEMS, Tenant.Space(spaceId)), api.changes.events)

    private val currentUserId: () -> String? = {
        (auth.status.value as? SessionStatus.SignedIn)?.session?.user?.id
    }

    /** The members of the space, and who of them is signed in. */
    internal val directory = SpaceDirectory(spaceId, spaces) {
        (auth.status.value as? SessionStatus.SignedIn)?.session?.user?.id
    }

    /** Emits once when the space is gone from the person's spaces, after what the device kept of it was deleted. */
    val lost: Flow<Unit> = lostSpaces.filter { it == spaceId }.map { }

    /** The search of the space, which the personal overview's search merges with its own. */
    internal val search = SearchEverything(HttpSearchRepository(api))

    /** The repositories a task of the space is created and changed through from the person's own list and sheet. */
    internal val tasks: TaskRepository = work.tasks
    internal val items: ItemRepository = work.details

    /** The projects of the space, which a personal event picks one of when it moves into the space. */
    internal val catalog: CatalogRepository = work.catalog

    /** The approval requests of the space's runs, which the person's own list merges with theirs when they own it. */
    internal val approvals: SempApprovalRepository = HttpSempApprovalRepository(api)

    private val overviewViewModels = OverviewViewModelFactory(
        LoadOverview(HttpSpaceOverviewRepository(api)),
        SearchEverywhere(search),
        InMemoryRecentSearches(),
        auth,
        api.changes.events,
        inSpace = true,
    )

    private val projectChoices =
        ProjectChoices(Tenant.Space(spaceId), shared.catalog, shared.moves, shared.sharedCopies)

    private val workViewModels = WorkViewModelFactory(
        work.tasks,
        work.details,
        work.catalog,
        api.changes,
        DetailRepositories(work.attendance, HttpHabitsRepository(api)),
        merge(
            syncChanges.changes(SyncTopic.CALENDAR, Tenant.Space(spaceId)),
            syncChanges.changes(SyncTopic.INVITATIONS, Tenant.Space(spaceId)),
        ),
        calendarChanges,
        undo,
        api.enabledAppModules,
        access,
        directory,
        bindings = HttpEventBindingRepository(api),
        foreignZone = { zones.foreignZoneOf(spaceId) },
        choices = projectChoices,
        changeMarks = changeMarks,
    )

    /**
     * What the calendar of the window reads and writes of this space: its timeline, agenda and calendars, and the
     * writes of its entries, over the space's api. Writes raise [calendarChanges], which the window's calendar follows.
     */
    internal val calendars: SpaceCalendars = SpaceCalendars(
        HttpCalendarRepository(api, calendarChanges, decoding = Dispatchers.Default),
        HttpCalendarAgendaRepository(api),
        HttpCalendarCatalogRepository(api, calendarChanges),
    )

    private val mergedReads = MergedCollectionReads(Tenant.Space(spaceId), reads, shared)

    private val writes = HttpCollectionWrites(api, reads)

    private fun writesOf(tenant: Tenant): CollectionWrites =
        if (tenant == Tenant.Space(spaceId)) writes else shared.writesOf(tenant)

    /** The generic collection screens of the space: any of its databases' items, and one item of it. */
    val collections: CollectionSDK = CollectionSDK(
        CollectionViewModelFactory(
            mergedReads,
            MergedCollectionWrites(Tenant.Space(spaceId), ::writesOf, mergedReads, shared),
            api.changes.events,
            emptyFlow(),
            work.details,
            undo,
            access,
            directory,
            moves = shared.moves,
            tenants = shared.tenants,
            own = Tenant.Space(spaceId),
            personalLinks = shared.personalLinks,
            choices = projectChoices,
            changeMarks = changeMarks,
        ),
    )

    /** The note editor of the space's pages. */
    val noteEditor: NoteEditorSDK = NoteEditorSDK(api, pageChanges, undo, access, changeMarks)

    private val recordingsData = RecordingsData(api, work.details)

    private val recordingViewModels = SpaceRecordingsViewModelFactory(
        recordingsData.recordings,
        recordingsData.transcripts,
        recordingsData.meetings,
        work.details,
        recorder,
        playerSeats,
        api.changes.events,
        access,
        shared.catalog,
        shared.moves,
        Tenant.Space(spaceId),
        work.attendance,
        shared.sharedCopies,
    )

    private val agents = SempProjectAgentViewModelFactory(
        HttpSempProjectAgentRepository(api),
        HttpSempProjectTaskRepository(api),
        HttpSempRunRepository(api),
        SempSpace(access, HttpSempSpaceAgentRepository(api, spaceId)),
    )

    private val mailViewModels =
        ProjectMailViewModelFactory(spaceId, projectMail, currentUserId, access.readOnly, projectMailChanges, lost)

    /** The conversations in the mail of the project [projectId] of the space and of the projects below it. */
    fun projectMailViewModel(projectId: String): ProjectMailViewModel = mailViewModels.projectMailViewModel(projectId)

    /** A conversation of the mail of a project, by its thread or by its Threads item; [showsHtml] as in the mail. */
    fun projectMailThreadViewModel(threadId: String, showsHtml: Boolean = false): ProjectMailThreadViewModel =
        mailViewModels.projectMailThreadViewModel(threadId, showsHtml)

    /** The agent of the project [projectId] of the space. */
    fun projectAgentViewModel(projectId: String): SempProjectAgentViewModel = agents.projectAgentViewModel(projectId)

    /** The run [runId] of an agent of the space; [messageId] narrows it to one answer of a chat run. */
    fun runViewModel(runId: String, messageId: String?): SempRunViewModel = agents.runViewModel(runId, messageId)

    /** The overview of the space: its pinned projects and its collections. */
    fun overviewViewModel(): OverviewViewModel = overviewViewModels.overviewViewModel()

    /** The recordings of the space, newest first. */
    fun recordingsViewModel(): RecordingsViewModel = recordingViewModels.recordingsViewModel()

    /** A recorder whose recording is sent to the space, to the page of the event [eventId] of it when one is named. */
    fun recorderViewModel(eventId: String?): RecorderViewModel = recordingViewModels.recorderViewModel(eventId)

    /** The page of the event [eventId] of the space. */
    fun meetingViewModel(eventId: String): MeetingViewModel = recordingViewModels.meetingViewModel(eventId)

    /** The transcript of the recording [transcriptId] of the space. */
    fun transcriptViewModel(transcriptId: String): TranscriptViewModel =
        recordingViewModels.transcriptViewModel(transcriptId)

    /** The tasks of the space. [today] is `yyyy-MM-dd`, asked again whenever the screen groups its tasks. */
    fun tasksViewModel(today: () -> String, start: TasksStart): TasksViewModel =
        workViewModels.tasksViewModel(today, start)

    /** Picks members of the space; [chosen] are the user ids of the members that start marked. */
    fun memberPickerViewModel(chosen: List<String>): MemberPickerViewModel =
        workViewModels.memberPickerViewModel(directory, chosen)

    /** The Podrobnosti sheet of the task or event [itemId] of the space. */
    fun itemDetailsViewModel(kind: ItemKind, itemId: String): ItemDetailsViewModel =
        workViewModels.itemDetailsViewModel(kind, itemId)

    internal companion object {
        /** The changes of the space's screens: what its own writes announce and what the server reports for it. */
        fun changes(offlineChanges: Flow<Unit>, syncChanges: SyncChanges, spaceId: String): ItemChanges =
            ItemChanges(merge(offlineChanges, syncChanges.changes(SyncTopic.ITEMS, Tenant.Space(spaceId))))
    }
}
