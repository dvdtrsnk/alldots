import CoreKit
import Foundation

/// Every page of the Mac app. A value names what the page shows and nothing else, so that a tab can keep it in its
/// history and restore it after a relaunch (`Codable`). The area that shows each page is the one whose
/// `MacAreaPages.view(for:models:)` answers for it. `spaceId` is the tenant of what the page shows: the id of a shared
/// project's space, or `nil` for the person's own.
public enum MacDestination: Hashable, Codable, Sendable {

    /// The page of a new tab: a greeting, the search and the pages visited lately (MacShell).
    case start
    /// The Inbox (MacInbox).
    case inbox
    /// The diary, on the page `page` or, without one, on today (MacJournal).
    case journal(JournalPageRef? = nil)
    /// The calendar (MacCalendar).
    case calendar(MacCalendarPlace = MacCalendarPlace())
    /// The invitations that wait for an answer (MacCalendar).
    case invitations

    // MARK: - Tasks
    /// The task lists, started as `TasksStart` says: today, or the tasks of a project (MacTasks).
    case tasks(TasksStart = TasksStart())
    /// The details of a task or an event: its title, dates, people, project and note (MacTasks).
    case item(kind: ItemKind, id: String, spaceId: String? = nil)
    /// The page of an event: its notes, recordings, transcripts and tasks (MacRecordings).
    case meeting(eventId: String, spaceId: String? = nil)

    // MARK: - Collections
    /// A collection of any database: all projects, people, the files of a project (MacCollections).
    case collection(CollectionTarget, spaceId: String? = nil)
    /// The page of an item of any database, a project among them. `databaseKey` is its database's canonical key, if the
    /// caller knows it (MacCollections).
    case collectionItem(id: String, databaseKey: String?, spaceId: String? = nil)
    /// The page of notes of an item. A subpage has the titles of the pages above it in `trail`, outermost first;
    /// `focusTitle` when it was just made from an empty block (MacNotes).
    case note(itemId: String, trail: [String] = [], focusTitle: Bool = false, spaceId: String? = nil)

    // MARK: - Mail
    /// The mail, on a list: everything, a project, a folder or a mailbox. `title` names the folder of a list that is
    /// one (MacMail).
    case mail(MailListStart = MailListStart(), title: String? = nil)
    /// One conversation on its own (MacMail).
    case mailThread(id: String)
    /// The editor of a message (MacMail).
    case mailCompose(MailComposeStart)
    /// Which people, domains and keywords mark the mail of a project (MacMail).
    case projectMailSignals(projectId: String)
    /// The mail of a shared project, with `thread` the conversation that is open in it (MacMail). `spaceId` is the
    /// tenant of the project.
    case projectMail(projectId: String, spaceId: String, thread: String? = nil)

    // MARK: - Semp
    /// A place of Semp: a conversation, the chats, a run, the requests or its health (MacSemp).
    case semp(MacSempPlace = .latest)
    /// The agent of a project: its instructions, tools, automatic tasks and runs (MacSemp).
    case projectAgent(projectId: String, spaceId: String? = nil)
    /// What the Semp reply `messageId` changed of the item `itemId`, drawn as the item's page (MacSemp).
    case aiChanges(messageId: String, itemId: String)

    // MARK: - Modules
    case habits
    /// One habit: its streaks, its year and how it goes on each weekday (MacHabits).
    case habit(seriesId: String)
    /// The sleep plan, or with `night` (the evening, `YYYY-MM-DD`) that night (MacSleep).
    case sleep(night: String? = nil)
    case recordings
    /// The transcript of a recording (MacRecordings).
    case transcript(recordingId: String, spaceId: String? = nil)

    // MARK: - Account
    /// The deleted items (MacSettings).
    case trash
    /// A page of the settings. It opens in the Settings window, never in a tab (MacSettings).
    case settings(MacSettingsPage = .profile)
    /// A part of the app that is not built, named so that its row is not a dead end (MacShell).
    case pending(MacPendingPart)
}

/// Where the calendar opens. A value left nil stays as the person last had it.
public struct MacCalendarPlace: Hashable, Codable, Sendable {

    // MARK: - Mode
    public enum Mode: String, Hashable, Codable, Sendable, CaseIterable {

        case day, week, month, year
    }

    // MARK: - Properties
    /// The day to show, `YYYY-MM-DD`; nil is today.
    public var day: String?
    public var mode: Mode?
    /// The event or task to select once the day shows.
    public var selectedItemId: String?
    /// Whether the search of the calendar opens at once.
    public var isSearching: Bool

    // MARK: - Init
    public init(day: String? = nil, mode: Mode? = nil, selectedItemId: String? = nil, isSearching: Bool = false) {
        self.day = day
        self.mode = mode
        self.selectedItemId = selectedItemId
        self.isSearching = isSearching
    }
}

/// A place of Semp. The full page and the panel at the side of the window show the same places.
public enum MacSempPlace: Hashable, Codable, Sendable {

    /// A conversation; the values are those of `ScreenModelFactory.makeSempThread`.
    case thread(start: SempThreadStart, threadId: String?, inboxItemId: String?, title: String?, meta: String?)
    case chats
    case approvals
    case status
    case run(id: String, messageId: String?, spaceId: String? = nil)

    /// The latest chat the person had.
    public static let latest = thread(start: .latest, threadId: nil, inboxItemId: nil, title: nil, meta: nil)
    /// A new, empty chat.
    public static let new = thread(start: .new, threadId: nil, inboxItemId: nil, title: nil, meta: nil)

    /// The thread `id` of the history; `title` is how the page that opens it names it.
    public static func thread(id: String, title: String? = nil) -> Self {
        thread(start: .existing, threadId: id, inboxItemId: nil, title: title, meta: nil)
    }

    /// The thread about the Inbox item `inboxItemId`.
    public static func item(inboxItemId: String, title: String, meta: String?) -> Self {
        thread(start: .item, threadId: nil, inboxItemId: inboxItemId, title: title, meta: meta)
    }
}

/// The pages of the Settings window.
public enum MacSettingsPage: Hashable, Codable, Sendable {

    case profile
    case internetAccounts
    /// One internet account; `id` is the id of its Mailboxes item.
    case internetAccount(id: String)
    case calendars
    /// The invitations to projects that wait for an answer.
    case projectInvitations
    case notifications
    case appearance
    case modules
    case devices
    case aiUsage
    case semp
    case appBlocking
    case trash
    case about
}

/// A part of the app that has a row but no page yet.
public enum MacPendingPart: String, Hashable, Codable, Sendable {

    case finance
}
