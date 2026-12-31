import CoreKit

/// The screen models of a test or a preview. A test scripts the ones it is about by setting the closure of their name;
/// every other one is the real, signed-out model over a session kept in memory, made only when it is asked for.
///
///     let models = ScriptedScreenModelFactory()
///     models.overview = { ScriptedOverviewScreenModel(state: .content(content)) }
@MainActor
public final class ScriptedScreenModelFactory: ScreenModelFactory {

    // MARK: - Scripts
    public var syncStatus: (@MainActor () -> any SyncStatusScreenModel)?
    public var undo: (@MainActor () -> any UndoModel)?
    public var session: (@MainActor () -> any SessionScreenModel)?
    public var login: (@MainActor () -> any LoginScreenModel)?
    public var serverEnvironment: (@MainActor () -> any ServerEnvironmentScreenModel)?
    public var passwordReset: (@MainActor (String, String) -> any PasswordResetScreenModel)?
    public var overview: (@MainActor () -> any OverviewScreenModel)?
    public var search: (@MainActor () -> any SearchScreenModel)?
    public var tasks: (@MainActor (TasksStart) -> any TasksScreenModel)?
    public var itemDetails: (@MainActor (ItemKind, String) -> any ItemDetailsScreenModel)?
    public var inviteePicker: (@MainActor (Bool) -> any InviteePickerScreenModel)?
    public var collection: (@MainActor (CollectionTarget) -> any CollectionScreenModel)?
    public var item: (@MainActor (String, String?) -> any ItemScreenModel)?
    public var journal: (@MainActor (String) -> any JournalScreenModel)?
    public var noteEditor: (@MainActor (NoteEditorSource) -> any NoteEditorScreenModel)?
    public var pagePath: (@MainActor (String) -> [NoteEditorPathStep]?)?
    public var inboxCapture: (@MainActor () -> any InboxCaptureScreenModel)?
    public var calendarAgenda: (@MainActor (String) -> any CalendarAgendaScreenModel)?
    public var sleep: (@MainActor (String?, Bool) -> any SleepScreenModel)?
    public var wakeSettings: (@MainActor () -> any WakeSettingsScreenModel)?
    public var wakeGuard: (@MainActor () -> any WakeGuardScreenModel)?
    public var debugAlarms: (@MainActor () -> any DebugAlarmScreenModel)?
    public var calendar: (@MainActor (String) -> any CalendarScreenModel)?
    public var calendarList: (@MainActor () -> any CalendarListScreenModel)?
    public var invitations: (@MainActor () -> any InvitationsScreenModel)?
    public var newItem: (@MainActor (String) -> any NewItemScreenModel)?
    public var profile: (@MainActor () -> any ProfileScreenModel)?
    public var devices: (@MainActor () -> any DevicesScreenModel)?
    public var notificationSettings: (@MainActor () -> any NotificationSettingsScreenModel)?
    public var appModulesSettings: (@MainActor () -> any AppModulesSettingsScreenModel)?
    public var aiUsage: (@MainActor () -> any AiUsageScreenModel)?
    public var trash: (@MainActor () -> any TrashScreenModel)?
    public var internetAccounts: (@MainActor () -> any InternetAccountsScreenModel)?
    public var internetAccount: (@MainActor (String) -> any InternetAccountScreenModel)?
    public var inbox: (@MainActor () -> any InboxScreenModel)?
    public var mailThreads: (@MainActor (MailListStart) -> any MailThreadsScreenModel)?
    public var mailThread: (@MainActor (String) -> any MailThreadScreenModel)?
    public var mailCompose: (@MainActor (MailComposeStart) -> any MailComposeScreenModel)?
    public var mailDrafts: (@MainActor () -> any MailDraftsScreenModel)?
    public var mailFolders: (@MainActor () -> any MailFoldersScreenModel)?
    public var projectMailSignals: (@MainActor (String) -> any ProjectMailSignalsScreenModel)?
    public var sempThread:
        (@MainActor (SempThreadStart, String?, String?, String?, String?) -> any SempThreadScreenModel)?
    public var sempReview: (@MainActor () -> any SempReviewScreenModel)?
    public var sempChats: (@MainActor () -> any SempChatsScreenModel)?
    public var sempStatus: (@MainActor () -> any SempStatusScreenModel)?
    public var sempRun: (@MainActor (String, String?) -> any SempRunScreenModel)?
    public var sempApprovals: (@MainActor () -> any SempApprovalsScreenModel)?
    public var sempProjectAgent: (@MainActor (String) -> any SempProjectAgentScreenModel)?
    public var sempBubble: (@MainActor () -> any SempBubbleScreenModel)?
    public var habits: (@MainActor () -> any HabitsScreenModel)?
    public var appBlockingSettings: (@MainActor () -> any AppBlockingSettingsScreenModel)?
    public var recordings: (@MainActor () -> any RecordingsScreenModel)?
    public var recorder: (@MainActor (String?) -> any RecorderScreenModel)?
    public var transcript: (@MainActor (String) -> any TranscriptScreenModel)?
    public var meeting: (@MainActor (String) -> any MeetingScreenModel)?
    public var projectSharing: (@MainActor (String) -> any ProjectSharingScreenModel)?
    public var projectInvitations: (@MainActor () -> any ProjectInvitationsScreenModel)?
    public var space: (@MainActor (String) -> any SpaceScreenModelFactory)?
    public var lostSpaces: (@MainActor () -> any LostSpacesModel)?

    // MARK: - Properties
    /// Every call of `startLiveUpdates()` (`true`) and `stopLiveUpdates()` (`false`), in order.
    public private(set) var liveUpdateCalls: [Bool] = []
    private lazy var real = SharedScreenModelFactory(
        sessionStore: .memory,
        deviceServices: SharedDeviceNotifications(sessionStore: .memory).deviceServices
    )

    // MARK: - Init
    public init() {}

    // MARK: - ScreenModelFactory
    public func startLiveUpdates() { liveUpdateCalls.append(true) }

    public func stopLiveUpdates() { liveUpdateCalls.append(false) }

    public func makeSyncStatus() -> any SyncStatusScreenModel {
        syncStatus?() ?? real.makeSyncStatus()
    }

    public func makeUndo() -> any UndoModel {
        undo?() ?? real.makeUndo()
    }

    public func makeSession() -> any SessionScreenModel {
        session?() ?? real.makeSession()
    }

    public func makeLogin() -> any LoginScreenModel {
        login?() ?? real.makeLogin()
    }

    public func makeServerEnvironment() -> any ServerEnvironmentScreenModel {
        serverEnvironment?() ?? real.makeServerEnvironment()
    }

    public func makePasswordReset(serverUrl: String, token: String) -> any PasswordResetScreenModel {
        passwordReset?(serverUrl, token) ?? real.makePasswordReset(serverUrl: serverUrl, token: token)
    }

    public func makeOverview() -> any OverviewScreenModel {
        overview?() ?? real.makeOverview()
    }

    public func makeSearch() -> any SearchScreenModel {
        search?() ?? real.makeSearch()
    }

    public func makeTasks(start: TasksStart) -> any TasksScreenModel {
        tasks?(start) ?? real.makeTasks(start: start)
    }

    public func makeItemDetails(kind: ItemKind, itemId: String) -> any ItemDetailsScreenModel {
        itemDetails?(kind, itemId) ?? real.makeItemDetails(kind: kind, itemId: itemId)
    }

    public func makeInviteePicker(invitesByMail: Bool) -> any InviteePickerScreenModel {
        inviteePicker?(invitesByMail) ?? real.makeInviteePicker(invitesByMail: invitesByMail)
    }

    public func makeCollection(target: CollectionTarget) -> any CollectionScreenModel {
        collection?(target) ?? real.makeCollection(target: target)
    }

    public func makeItem(itemId: String, databaseKey: String?) -> any ItemScreenModel {
        item?(itemId, databaseKey) ?? real.makeItem(itemId: itemId, databaseKey: databaseKey)
    }

    public func makeJournal(initialDay: String) -> any JournalScreenModel {
        journal?(initialDay) ?? real.makeJournal(initialDay: initialDay)
    }

    public func pagePath(itemId: String) async -> [NoteEditorPathStep]? {
        guard let pagePath else { return [] }
        return pagePath(itemId)
    }

    public func makeNoteEditor(source: NoteEditorSource) -> any NoteEditorScreenModel {
        noteEditor?(source) ?? real.makeNoteEditor(source: source)
    }

    public func makeInboxCapture() -> any InboxCaptureScreenModel {
        inboxCapture?() ?? real.makeInboxCapture()
    }

    public func makeCalendarAgenda(from day: String) -> any CalendarAgendaScreenModel {
        calendarAgenda?(day) ?? real.makeCalendarAgenda(from: day)
    }

    public func makeSleep(night: String?, startOnNight: Bool) -> any SleepScreenModel {
        sleep?(night, startOnNight) ?? real.makeSleep(night: night, startOnNight: startOnNight)
    }

    public func makeWakeSettings() -> any WakeSettingsScreenModel {
        wakeSettings?() ?? real.makeWakeSettings()
    }

    public func makeWakeGuard() -> any WakeGuardScreenModel {
        wakeGuard?() ?? real.makeWakeGuard()
    }

    public func makeDebugAlarms() -> any DebugAlarmScreenModel {
        debugAlarms?() ?? real.makeDebugAlarms()
    }

    public func makeCalendar(initialDay: String) -> any CalendarScreenModel {
        calendar?(initialDay) ?? real.makeCalendar(initialDay: initialDay)
    }

    public func makeCalendarList() -> any CalendarListScreenModel {
        calendarList?() ?? real.makeCalendarList()
    }

    public func makeInvitations() -> any InvitationsScreenModel {
        invitations?() ?? real.makeInvitations()
    }

    public func makeNewItem(day: String) -> any NewItemScreenModel {
        newItem?(day) ?? real.makeNewItem(day: day)
    }

    public func makeProfile() -> any ProfileScreenModel {
        profile?() ?? real.makeProfile()
    }

    public func makeDevices() -> any DevicesScreenModel {
        devices?() ?? real.makeDevices()
    }

    public func makeNotificationSettings() -> any NotificationSettingsScreenModel {
        notificationSettings?() ?? real.makeNotificationSettings()
    }

    public func makeAppModulesSettings() -> any AppModulesSettingsScreenModel {
        appModulesSettings?() ?? real.makeAppModulesSettings()
    }

    public func makeAiUsage() -> any AiUsageScreenModel {
        aiUsage?() ?? real.makeAiUsage()
    }

    public func makeTrash() -> any TrashScreenModel {
        trash?() ?? real.makeTrash()
    }

    public func makeInternetAccounts() -> any InternetAccountsScreenModel {
        internetAccounts?() ?? real.makeInternetAccounts()
    }

    public func makeInternetAccount(accountId: String) -> any InternetAccountScreenModel {
        internetAccount?(accountId) ?? real.makeInternetAccount(accountId: accountId)
    }

    public func makeInbox() -> any InboxScreenModel {
        inbox?() ?? real.makeInbox()
    }

    public func makeMailThreads(start: MailListStart) -> any MailThreadsScreenModel {
        mailThreads?(start) ?? real.makeMailThreads(start: start)
    }

    public func makeMailThread(threadId: String) -> any MailThreadScreenModel {
        mailThread?(threadId) ?? real.makeMailThread(threadId: threadId)
    }

    public func makeMailCompose(start: MailComposeStart) -> any MailComposeScreenModel {
        mailCompose?(start) ?? real.makeMailCompose(start: start)
    }

    public func makeMailDrafts() -> any MailDraftsScreenModel {
        mailDrafts?() ?? real.makeMailDrafts()
    }

    public func makeMailFolders() -> any MailFoldersScreenModel {
        mailFolders?() ?? real.makeMailFolders()
    }

    public func makeProjectMailSignals(projectId: String) -> any ProjectMailSignalsScreenModel {
        projectMailSignals?(projectId) ?? real.makeProjectMailSignals(projectId: projectId)
    }

    public func makeSempThread(
        start: SempThreadStart,
        threadId: String?,
        inboxItemId: String?,
        title: String?,
        meta: String?
    ) -> any SempThreadScreenModel {
        sempThread?(start, threadId, inboxItemId, title, meta)
            ?? real.makeSempThread(start: start, threadId: threadId, inboxItemId: inboxItemId, title: title, meta: meta)
    }

    public func makeSempReview() -> any SempReviewScreenModel {
        sempReview?() ?? real.makeSempReview()
    }

    public func makeSempChats() -> any SempChatsScreenModel {
        sempChats?() ?? real.makeSempChats()
    }

    public func makeSempStatus() -> any SempStatusScreenModel {
        sempStatus?() ?? real.makeSempStatus()
    }

    public func makeSempRun(runId: String, messageId: String?) -> any SempRunScreenModel {
        sempRun?(runId, messageId) ?? real.makeSempRun(runId: runId, messageId: messageId)
    }

    public func makeSempApprovals(approvalId: String?, spaceId: String?) -> any SempApprovalsScreenModel {
        sempApprovals?() ?? real.makeSempApprovals(approvalId: approvalId, spaceId: spaceId)
    }

    public func makeSempProjectAgent(projectId: String) -> any SempProjectAgentScreenModel {
        sempProjectAgent?(projectId) ?? real.makeSempProjectAgent(projectId: projectId)
    }

    public func makeSempBubble() -> any SempBubbleScreenModel {
        sempBubble?() ?? real.makeSempBubble()
    }

    public func makeHabits() -> any HabitsScreenModel {
        habits?() ?? real.makeHabits()
    }

    public func makeAppBlockingSettings() -> any AppBlockingSettingsScreenModel {
        appBlockingSettings?() ?? real.makeAppBlockingSettings()
    }

    public func makeRecordings() -> any RecordingsScreenModel {
        recordings?() ?? real.makeRecordings()
    }

    public func makeRecorder(eventId: String?) -> any RecorderScreenModel {
        recorder?(eventId) ?? real.makeRecorder(eventId: eventId)
    }

    public func makeTranscript(transcriptId: String) -> any TranscriptScreenModel {
        transcript?(transcriptId) ?? real.makeTranscript(transcriptId: transcriptId)
    }

    public func makeMeeting(eventId: String) -> any MeetingScreenModel {
        meeting?(eventId) ?? real.makeMeeting(eventId: eventId)
    }
}

// MARK: - Shared spaces
extension ScriptedScreenModelFactory {

    public func makeSpaces() -> any SpacesScreenModel { real.makeSpaces() }

    public func makeSpaceSettings(spaceId: String) -> any SpaceSettingsScreenModel {
        real.makeSpaceSettings(spaceId: spaceId)
    }

    public func makeSpace(spaceId: String) -> any SpaceScreenModelFactory {
        space?(spaceId) ?? real.makeSpace(spaceId: spaceId)
    }

    public func makeLostSpaces() -> any LostSpacesModel { lostSpaces?() ?? real.makeLostSpaces() }
}

// MARK: - Sharing
extension ScriptedScreenModelFactory {

    public func makeProjectSharing(projectId: String) -> any ProjectSharingScreenModel {
        projectSharing?(projectId) ?? real.makeProjectSharing(projectId: projectId)
    }

    public func makeProjectInvitations() -> any ProjectInvitationsScreenModel {
        projectInvitations?() ?? real.makeProjectInvitations()
    }
}
