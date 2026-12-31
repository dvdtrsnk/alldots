import CoreKit

/// The real screen models of a scene, except that the session is already signed in, so a test of the scene's tabs
/// does not stop at the sign-in form.
@MainActor
final class SignedInModels: ScreenModelFactory {

    // MARK: - Dependencies
    private let real: SharedScreenModelFactory

    /// The bar of changes of a test that scripts it.
    var sempReview: (any SempReviewScreenModel)?

    // MARK: - Init
    /// `deviceServices` are the ones the test's composition was given; the models share them as the real scenes do.
    init(deviceServices: DeviceServices = SharedDeviceNotifications(sessionStore: .memory).deviceServices) {
        real = SharedScreenModelFactory(sessionStore: .memory, deviceServices: deviceServices)
    }

    // MARK: - Properties
    /// Every call of `startLiveUpdates()` (`true`) and `stopLiveUpdates()` (`false`), in order.
    private(set) var liveUpdateCalls: [Bool] = []
    /// The days the calendar's and the diary's models were made for, in order.
    private(set) var calendarDays: [String] = []
    /// The days the new item sheets were made for, in order.
    private(set) var newItemDays: [String] = []
    private(set) var journalDays: [String] = []
    /// The tokens the "Set a new password" models were made for, in order.
    private(set) var passwordResetTokens: [String] = []
    /// How many debug menu models were made.
    private(set) var serverEnvironmentModels = 0
    /// When set, the scene's wake guard is this scripted model, so that a test decides when a mission rings.
    var scriptedWakeGuard: ScriptedWakeGuardScreenModel?
    /// The collections a test scripts by their target, so that it decides when one asks to leave; the others are real.
    var scriptedCollections: [CollectionTarget: ScriptedCollectionScreenModel] = [:]
    /// The items a test scripts by their id, and the notes by their source, for the same reason.
    var scriptedItems: [String: ScriptedItemScreenModel] = [:]
    var scriptedNotes: [NoteEditorSource: ScriptedNoteEditorScreenModel] = [:]
    /// The recordings, their recorder and the transcripts by their id, for the same reason.
    var scriptedRecordings: ScriptedRecordingsScreenModel?
    var scriptedRecorder: ScriptedRecorderScreenModel?
    var scriptedTranscripts: [String: ScriptedTranscriptScreenModel] = [:]
    /// When set, every item screen not scripted by its id is this scripted model, so that a test decides what the
    /// item raises.
    var scriptedItem: ScriptedItemScreenModel?
    /// When set, the Podrobnosti of the person's own items are this scripted model, so that a test decides what they
    /// raise.
    var scriptedItemDetails: ScriptedItemDetailsScreenModel?
    /// When set, every new item sheet is this scripted model, so that a test decides which calendars it offers.
    var scriptedNewItem: ScriptedNewItemScreenModel?
    /// When set, the scene's undo model is this scripted one, so that a test decides what fails to be taken back.
    var scriptedUndo: ScriptedUndoModel?
    /// When set, the scene's session is this scripted model, so that a test decides when the session ends.
    var scriptedSession: ScriptedSessionScreenModel?
    /// When set, the debug menu's model and the sign-in form's model are these scripted ones, so that a test decides
    /// which deployment is chosen and when a sign-in ends.
    var scriptedServerEnvironment: ScriptedServerEnvironmentScreenModel?
    var scriptedLogin: ScriptedLoginScreenModel?
    /// When set, the person's own overview is this scripted model, so that a test decides which spaces it lists.
    var scriptedOverview: ScriptedOverviewScreenModel?
    /// The factories of the shared spaces a test scripts by their id; the other spaces are real.
    var spaceModels: [String: any SpaceScreenModelFactory] = [:]
    /// The way to each subpage the app reads; any other item has none.
    var pagePaths: [String: [NoteEditorPathStep]] = [:]
    func pagePath(itemId: String) async -> [NoteEditorPathStep]? { pagePaths[itemId] ?? [] }
    /// When set, the scene's lost spaces are these scripted ones, so that a test decides when a space is lost.
    var scriptedLostSpaces: ScriptedLostSpaces?
    /// When set, the sharing of a project and the waiting invitations are these scripted models, so that a test decides
    /// what they show and raise.
    var scriptedProjectSharing: ScriptedProjectSharingScreenModel?
    var scriptedProjectInvitations: ScriptedProjectInvitationsScreenModel?
    /// The ids of the spaces whose factory was asked for, in order.
    private(set) var spaceIds: [String] = []
    /// The request and its space each approvals screen of Semp was made with, in order.
    private(set) var sempApprovals: [[String?]] = []
    /// The screen models of the person's own data that were made, by kind, in order: a screen of a space makes none.
    private(set) var ownContentModels: [String] = []

    // MARK: - Protocol conformance
    func startLiveUpdates() {
        liveUpdateCalls.append(true)
        real.startLiveUpdates()
    }

    func stopLiveUpdates() {
        liveUpdateCalls.append(false)
        real.stopLiveUpdates()
    }

    func makeSyncStatus() -> any SyncStatusScreenModel { real.makeSyncStatus() }

    func makeUndo() -> any UndoModel { scriptedUndo ?? real.makeUndo() }

    func makeLogin() -> any LoginScreenModel { scriptedLogin ?? real.makeLogin() }

    func makeServerEnvironment() -> any ServerEnvironmentScreenModel {
        serverEnvironmentModels += 1
        return scriptedServerEnvironment ?? real.makeServerEnvironment()
    }

    func makePasswordReset(serverUrl: String, token: String) -> any PasswordResetScreenModel {
        passwordResetTokens.append(token)
        return real.makePasswordReset(serverUrl: serverUrl, token: token)
    }

    func makeOverview() -> any OverviewScreenModel {
        ownContentModels.append("overview")
        return scriptedOverview ?? real.makeOverview()
    }

    func makeSpace(spaceId: String) -> any SpaceScreenModelFactory {
        spaceIds.append(spaceId)
        return spaceModels[spaceId] ?? real.makeSpace(spaceId: spaceId)
    }

    func makeLostSpaces() -> any LostSpacesModel { scriptedLostSpaces ?? real.makeLostSpaces() }

    func makeSearch() -> any SearchScreenModel { real.makeSearch() }

    func makeTasks(start: TasksStart) -> any TasksScreenModel {
        ownContentModels.append("tasks")
        return real.makeTasks(start: start)
    }

    func makeItemDetails(kind: ItemKind, itemId: String) -> any ItemDetailsScreenModel {
        ownContentModels.append("details")
        return scriptedItemDetails ?? real.makeItemDetails(kind: kind, itemId: itemId)
    }

    func makeInviteePicker(invitesByMail: Bool) -> any InviteePickerScreenModel {
        real.makeInviteePicker(invitesByMail: invitesByMail)
    }

    func makeCollection(target: CollectionTarget) -> any CollectionScreenModel {
        ownContentModels.append("collection")
        return scriptedCollections[target] ?? real.makeCollection(target: target)
    }

    func makeItem(itemId: String, databaseKey: String?) -> any ItemScreenModel {
        ownContentModels.append("item")
        return scriptedItems[itemId] ?? scriptedItem ?? real.makeItem(itemId: itemId, databaseKey: databaseKey)
    }

    func makeJournal(initialDay: String) -> any JournalScreenModel {
        journalDays.append(initialDay)
        return real.makeJournal(initialDay: initialDay)
    }

    func makeNoteEditor(source: NoteEditorSource) -> any NoteEditorScreenModel {
        ownContentModels.append("note")
        return scriptedNotes[source] ?? real.makeNoteEditor(source: source)
    }

    func makeInboxCapture() -> any InboxCaptureScreenModel { real.makeInboxCapture() }

    func makeCalendarAgenda(from day: String) -> any CalendarAgendaScreenModel { real.makeCalendarAgenda(from: day) }

    func makeSleep(night: String?, startOnNight: Bool) -> any SleepScreenModel {
        real.makeSleep(night: night, startOnNight: startOnNight)
    }

    func makeWakeSettings() -> any WakeSettingsScreenModel {
        real.makeWakeSettings()
    }

    func makeWakeGuard() -> any WakeGuardScreenModel {
        scriptedWakeGuard ?? real.makeWakeGuard()
    }

    func makeDebugAlarms() -> any DebugAlarmScreenModel {
        real.makeDebugAlarms()
    }

    func makeCalendar(initialDay: String) -> any CalendarScreenModel {
        calendarDays.append(initialDay)
        return real.makeCalendar(initialDay: initialDay)
    }

    func makeCalendarList() -> any CalendarListScreenModel { real.makeCalendarList() }

    func makeInvitations() -> any InvitationsScreenModel { real.makeInvitations() }

    func makeNewItem(day: String) -> any NewItemScreenModel {
        newItemDays.append(day)
        return scriptedNewItem ?? real.makeNewItem(day: day)
    }
    // MARK: - Account
    func makeProfile() -> any ProfileScreenModel { real.makeProfile() }

    func makeDevices() -> any DevicesScreenModel { real.makeDevices() }

    func makeNotificationSettings() -> any NotificationSettingsScreenModel { real.makeNotificationSettings() }

    func makeAppModulesSettings() -> any AppModulesSettingsScreenModel { real.makeAppModulesSettings() }

    func makeAiUsage() -> any AiUsageScreenModel { real.makeAiUsage() }

    func makeTrash() -> any TrashScreenModel { real.makeTrash() }

    func makeInternetAccounts() -> any InternetAccountsScreenModel { real.makeInternetAccounts() }

    func makeSpaces() -> any SpacesScreenModel { real.makeSpaces() }

    func makeSpaceSettings(spaceId: String) -> any SpaceSettingsScreenModel {
        real.makeSpaceSettings(spaceId: spaceId)
    }

    func makeProjectSharing(projectId: String) -> any ProjectSharingScreenModel {
        scriptedProjectSharing ?? real.makeProjectSharing(projectId: projectId)
    }

    func makeProjectInvitations() -> any ProjectInvitationsScreenModel {
        scriptedProjectInvitations ?? real.makeProjectInvitations()
    }

    func makeInternetAccount(accountId: String) -> any InternetAccountScreenModel {
        real.makeInternetAccount(accountId: accountId)
    }

    func makeInbox() -> any InboxScreenModel { real.makeInbox() }
    // MARK: - Mail
    func makeMailThreads(start: MailListStart) -> any MailThreadsScreenModel { real.makeMailThreads(start: start) }

    func makeMailThread(threadId: String) -> any MailThreadScreenModel { real.makeMailThread(threadId: threadId) }

    func makeMailCompose(start: MailComposeStart) -> any MailComposeScreenModel { real.makeMailCompose(start: start) }

    func makeMailDrafts() -> any MailDraftsScreenModel { real.makeMailDrafts() }

    func makeMailFolders() -> any MailFoldersScreenModel { real.makeMailFolders() }

    func makeProjectMailSignals(projectId: String) -> any ProjectMailSignalsScreenModel {
        real.makeProjectMailSignals(projectId: projectId)
    }

    func makeSempThread(
        start: SempThreadStart,
        threadId: String?,
        inboxItemId: String?,
        title: String?,
        meta: String?
    ) -> any SempThreadScreenModel {
        real.makeSempThread(start: start, threadId: threadId, inboxItemId: inboxItemId, title: title, meta: meta)
    }

    func makeSempReview() -> any SempReviewScreenModel {
        sempReview ?? real.makeSempReview()
    }

    func makeSempChats() -> any SempChatsScreenModel { real.makeSempChats() }

    func makeSempStatus() -> any SempStatusScreenModel { real.makeSempStatus() }

    func makeSempRun(runId: String, messageId: String?) -> any SempRunScreenModel {
        real.makeSempRun(runId: runId, messageId: messageId)
    }

    func makeSempApprovals(approvalId: String?, spaceId: String?) -> any SempApprovalsScreenModel {
        sempApprovals.append([approvalId, spaceId])
        return real.makeSempApprovals(approvalId: approvalId, spaceId: spaceId)
    }

    func makeSempProjectAgent(projectId: String) -> any SempProjectAgentScreenModel {
        real.makeSempProjectAgent(projectId: projectId)
    }

    func makeSempBubble() -> any SempBubbleScreenModel { real.makeSempBubble() }

    func makeHabits() -> any HabitsScreenModel { real.makeHabits() }

    func makeAppBlockingSettings() -> any AppBlockingSettingsScreenModel { real.makeAppBlockingSettings() }

    func makeRecordings() -> any RecordingsScreenModel {
        ownContentModels.append("recordings")
        return scriptedRecordings ?? real.makeRecordings()
    }
    func makeRecorder(eventId: String?) -> any RecorderScreenModel {
        ownContentModels.append("recorder")
        return scriptedRecorder ?? real.makeRecorder(eventId: eventId)
    }
    func makeTranscript(transcriptId: String) -> any TranscriptScreenModel {
        ownContentModels.append("transcript")
        return scriptedTranscripts[transcriptId] ?? real.makeTranscript(transcriptId: transcriptId)
    }
    func makeMeeting(eventId: String) -> any MeetingScreenModel { real.makeMeeting(eventId: eventId) }

    func makeSession() -> any SessionScreenModel {
        scriptedSession ?? ScriptedSessionScreenModel(
            state: .signedIn(SessionUser(email: "a@b.cz", role: "member", serverUrl: "https://s.example"))
        )
    }
}
