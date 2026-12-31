import Foundation

/// Creates the screen models whose content a person's own space and a shared space have in common: one new model per
/// call, owned by the caller (a screen's ViewModel); releasing it closes the shared ViewModel behind it.
@MainActor
public protocol ContentScreenModelFactory: AnyObject, Sendable {

    func makeOverview() -> any OverviewScreenModel
    func makeTasks(start: TasksStart) -> any TasksScreenModel
    func makeItemDetails(kind: ItemKind, itemId: String) -> any ItemDetailsScreenModel
    func makeCollection(target: CollectionTarget) -> any CollectionScreenModel
    func makeItem(itemId: String, databaseKey: String?) -> any ItemScreenModel
    func makeNoteEditor(source: NoteEditorSource) -> any NoteEditorScreenModel
    /// Leads to the subpage `itemId` from its outermost item, the subpage itself last; empty for any other item, nil
    /// when the page could not be read.
    func pagePath(itemId: String) async -> [NoteEditorPathStep]?
    /// The agent of a project and one run of it; `messageId` narrows the run to one answer of a chat.
    func makeSempProjectAgent(projectId: String) -> any SempProjectAgentScreenModel
    func makeSempRun(runId: String, messageId: String?) -> any SempRunScreenModel
}

// MARK: - Content defaults
extension ContentScreenModelFactory {

    /// A factory with no pages of its own to read knows no page above another.
    public func pagePath(itemId: String) async -> [NoteEditorPathStep]? { [] }
}

/// The screen models of one shared space: the ones its content has in common with a person's own data, and the member
/// picker of its member properties, which a person's own data has no use for.
@MainActor
public protocol SpaceScreenModelFactory: ContentScreenModelFactory {

    /// Picks members of the space; `chosen` are the user ids that start marked.
    func makeMemberPicker(chosen: [String]) -> any MemberPickerScreenModel

    /// The space's recordings, the recorder of a recording that belongs to the event `eventId` of the space, or to
    /// none, the transcript of one, and the page of an event of the space.
    func makeRecordings() -> any RecordingsScreenModel
    func makeRecorder(eventId: String?) -> any RecorderScreenModel
    func makeTranscript(transcriptId: String) -> any TranscriptScreenModel
    func makeMeeting(eventId: String) -> any MeetingScreenModel

    /// The conversations in the mail of the space's project `projectId`, and one of them by its thread or its Threads
    /// item.
    func makeProjectMail(projectId: String) -> any ProjectMailScreenModel
    func makeProjectMailThread(threadId: String) -> any ProjectMailThreadScreenModel
}

/// Creates one new screen model per call. The caller (a screen's ViewModel) owns the result; releasing
/// it closes the shared ViewModel behind it. The factory itself creates the models of the person's own data; a shared
/// space has its own `makeSpace(spaceId:)`.
@MainActor
public protocol ScreenModelFactory: ContentScreenModelFactory {

    // MARK: - Windows
    /// The same screen models over the same data for one of several windows of an app that shares one factory: the
    /// objects given to Semp in one of them are not in the others. Such a window shows the overview all the time, so
    /// its overview follows the mail on the server too.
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
    func makeSearch() -> any SearchScreenModel
    /// The picker of whom to invite to an event; `invitesByMail` is the event's `ItemAttendance.invitesByMail`.
    func makeInviteePicker(invitesByMail: Bool) -> any InviteePickerScreenModel

    // Journal slice
    /// `initialDay` is the device's current day, `YYYY-MM-DD`; the server's answer names today.
    func makeJournal(initialDay: String) -> any JournalScreenModel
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

    // MARK: - Spaces
    /// The shared spaces of the person and the invitations waiting for an answer.
    func makeSpaces() -> any SpacesScreenModel
    /// One space: its profile, members and invitations; `spaceId` is the id of the space.
    func makeSpaceSettings(spaceId: String) -> any SpaceSettingsScreenModel
    /// The screens of the shared space `spaceId`: its overview, tasks, collections, items and pages, over the space's
    /// data only. `makeLostSpaces()` says when the person is no member of the space any more.
    func makeSpace(spaceId: String) -> any SpaceScreenModelFactory
    /// The ids of the spaces the person lost, each once, after the device deleted what it kept of the space.
    func makeLostSpaces() -> any LostSpacesModel

    // MARK: - Sharing
    /// The sharing of one project: who it is shared with, what sharing it would do, and its end.
    func makeProjectSharing(projectId: String) -> any ProjectSharingScreenModel
    /// The invitations to projects that wait for the person's answer.
    func makeProjectInvitations() -> any ProjectInvitationsScreenModel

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
    /// The bar over a page that shows what a reply changed in it.
    func makeSempReview() -> any SempReviewScreenModel
    func makeSempChats() -> any SempChatsScreenModel
    func makeSempStatus() -> any SempStatusScreenModel
    /// The approval requests, with the request `approvalId` of the space `spaceId` (nil for a personal one) on top when
    /// one is given.
    func makeSempApprovals(approvalId: String?, spaceId: String?) -> any SempApprovalsScreenModel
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
