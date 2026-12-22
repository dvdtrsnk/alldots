import Foundation

/// Creates one new screen model per call. The caller (a screen's ViewModel) owns the result; releasing
/// it closes the shared ViewModel behind it.
@MainActor
public protocol ScreenModelFactory: AnyObject, Sendable {

    // MARK: - Windows
    /// The same screen models over the same data for one of several windows of an app that shares one factory: the
    /// objects given to Semp in one of them are not in the others. Such a window shows the overview all the time, so its
    /// overview follows the mail on the server too.
    func forWindow() -> any ScreenModelFactory

    // MARK: - Live updates
    /// Connects the scene's sync socket with the signed-in session and keeps it connected, so the calendar, the
    /// invitations and the mailboxes show what the server changed; signed out, it does nothing. Calling it while the
    /// socket runs changes nothing.
    func startLiveUpdates()
    /// Closes the scene's sync socket until the next `startLiveUpdates()`.
    func stopLiveUpdates()
    /// Whether the scene is offline and how many of its changes wait to be sent or were refused.
    func makeSyncStatus() -> any SyncStatusScreenModel

    /// The changes of this scene that can be taken back and repeated; every call returns the scene's one list.
    func makeUndo() -> any UndoModel

    func makeSession() -> any SessionScreenModel
    func makeLogin() -> any LoginScreenModel
    /// The debug menu's choice of the deployment the app signs in to.
    func makeServerEnvironment() -> any ServerEnvironmentScreenModel
    /// The "Set a new password" form of a reset link: `token` is set at `serverUrl` (`https://host`), the server the
    /// link came from.
    func makePasswordReset(serverUrl: String, token: String) -> any PasswordResetScreenModel
    func makeOverview() -> any OverviewScreenModel
    func makeSearch() -> any SearchScreenModel
    func makeTasks(start: TasksStart) -> any TasksScreenModel
    func makeItemDetails(kind: ItemKind, itemId: String) -> any ItemDetailsScreenModel
    /// The picker of whom to invite to an event; `invitesByMail` is the event's `ItemAttendance.invitesByMail`.
    func makeInviteePicker(invitesByMail: Bool) -> any InviteePickerScreenModel

    // MARK: - Collections
    func makeCollection(target: CollectionTarget) -> any CollectionScreenModel
    func makeItem(itemId: String, databaseKey: String?) -> any ItemScreenModel

    // Journal slice
    /// `initialDay` is the device's current day, `YYYY-MM-DD`; the server's answer names today.
    func makeJournal(initialDay: String) -> any JournalScreenModel
    func makeNoteEditor(source: NoteEditorSource) -> any NoteEditorScreenModel
    /// The capture row of the diary's Inbox.
    func makeInboxCapture() -> any InboxCaptureScreenModel
    /// The calendar as a list from `day` (`YYYY-MM-DD`) on.
    func makeCalendarAgenda(from day: String) -> any CalendarAgendaScreenModel

    /// The sleep sheet for the evening `night` (`YYYY-MM-DD`, or nil); `startOnNight` opens it on that night.
    func makeSleep(night: String?, startOnNight: Bool) -> any SleepScreenModel
    /// The wake settings of this device: whether only a scanned code stops a sleep alarm, and the codes.
    func makeWakeSettings() -> any WakeSettingsScreenModel
    /// The guard of one window, which covers it while a wake mission rings.
    func makeWakeGuard() -> any WakeGuardScreenModel
    /// The debug tool of the device's alarms: the permission, ringing a test alarm or a mission, and the alarms held.
    func makeDebugAlarms() -> any DebugAlarmScreenModel

    // Calendar slice
    /// `initialDay` is the device's current day, `YYYY-MM-DD`; the server's answer names today.
    func makeCalendar(initialDay: String) -> any CalendarScreenModel
    func makeCalendarList() -> any CalendarListScreenModel
    func makeInvitations() -> any InvitationsScreenModel
    /// `day` is the day the new item sheet was opened for, `YYYY-MM-DD`.
    func makeNewItem(day: String) -> any NewItemScreenModel
    // MARK: - Account
    func makeProfile() -> any ProfileScreenModel
    func makeDevices() -> any DevicesScreenModel
    func makeNotificationSettings() -> any NotificationSettingsScreenModel
    /// The app modules and a switch for each; the shared ViewModel sends a change at once.
    func makeAppModulesSettings() -> any AppModulesSettingsScreenModel
    func makeAiUsage() -> any AiUsageScreenModel
    func makeTrash() -> any TrashScreenModel
    /// The internet accounts with their services, and one of them; an account is a mailbox, so `accountId` is the id
    /// of its Mailboxes item.
    func makeInternetAccounts() -> any InternetAccountsScreenModel
    func makeInternetAccount(accountId: String) -> any InternetAccountScreenModel

    // MARK: - Inbox
    func makeInbox() -> any InboxScreenModel
    // MARK: - Mail
    func makeMailThreads(start: MailListStart) -> any MailThreadsScreenModel
    func makeMailThread(threadId: String) -> any MailThreadScreenModel
    func makeMailCompose(start: MailComposeStart) -> any MailComposeScreenModel
    func makeMailFolders() -> any MailFoldersScreenModel
    /// The unsent drafts of every mailbox.
    func makeMailDrafts() -> any MailDraftsScreenModel
    /// The mail signals of a project: which people, domains and keywords mark its threads, with the threads they match.
    func makeProjectMailSignals(projectId: String) -> any ProjectMailSignalsScreenModel

    // Semp slice
    /// A conversation. `threadId` names the thread of `.existing`, `inboxItemId` the Inbox item of `.item`; `title`
    /// and `meta` name what the thread is about, as the screen that opened it knows.
    func makeSempThread(
        start: SempThreadStart,
        threadId: String?,
        inboxItemId: String?,
        title: String?,
        meta: String?
    ) -> any SempThreadScreenModel
    func makeSempChats() -> any SempChatsScreenModel
    func makeSempStatus() -> any SempStatusScreenModel
    func makeSempRun(runId: String, messageId: String?) -> any SempRunScreenModel
    func makeSempApprovals() -> any SempApprovalsScreenModel
    func makeSempProjectAgent(projectId: String) -> any SempProjectAgentScreenModel
    func makeSempBubble() -> any SempBubbleScreenModel

    // MARK: - Habits
    func makeHabits() -> any HabitsScreenModel

    // MARK: - App blocking
    /// The settings of App blocking: the landing page and the wait of a pause, and what the pauses add up to.
    func makeAppBlockingSettings() -> any AppBlockingSettingsScreenModel

    // MARK: - Recordings
    func makeRecordings() -> any RecordingsScreenModel
    /// The recorder of a recording that belongs to the event `eventId`, or to none.
    func makeRecorder(eventId: String?) -> any RecorderScreenModel
    func makeTranscript(transcriptId: String) -> any TranscriptScreenModel
    func makeMeeting(eventId: String) -> any MeetingScreenModel
}

// MARK: - Defaults
extension ScreenModelFactory {

    public func forWindow() -> any ScreenModelFactory { self }
}
