import Foundation

/// A pinned project row. `status` is the stored key (`inProgress`, `longTerm`, `done`, `archived`), and `closed` is
/// whether it is one of a project that is over.
public struct OverviewProject: Equatable, Sendable, Identifiable {

    public let id: String
    public let name: String
    public let color: String?
    public let status: String?
    public let closed: Bool
    /// The shared project it is in; nil for a personal one.
    public let spaceId: String?
    /// It is the root of a shared project.
    public let isShared: Bool

    public init(
        id: String,
        name: String,
        color: String?,
        status: String?,
        closed: Bool = false,
        spaceId: String? = nil,
        isShared: Bool = false
    ) {
        self.id = id
        self.name = name
        self.color = color
        self.status = status
        self.closed = closed
        self.spaceId = spaceId
        self.isShared = isShared
    }
}

/// A collection row; `ownerModuleId` says which collection it is, `icon` and `color` come from its database.
public struct OverviewCollection: Equatable, Sendable, Identifiable {

    public let databaseId: String
    public let ownerModuleId: String
    public let name: String
    public let icon: String?
    public let color: String?

    public var id: String { databaseId }

    public init(databaseId: String, ownerModuleId: String, name: String, icon: String?, color: String?) {
        self.databaseId = databaseId
        self.ownerModuleId = ownerModuleId
        self.name = name
        self.icon = icon
        self.color = color
    }
}

/// A shared space of the person, listed below the rows of the personal overview.
public struct OverviewSpace: Equatable, Sendable, Identifiable {

    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// What the overview shows once it is loaded. `refreshing` is true while a pull to refresh reloads it.
/// `transcriptsEnabled` is whether the Transcripts app module is switched on, which the Recordings row depends on.
/// `financeEnabled` is whether the Finance app module is switched on, which the Finance row depends on.
/// `habitsEnabled` and `appBlockingEnabled` are the same for the Habits and App blocking app modules and their rows.
/// `spaces` are the shared spaces below the rows of the personal overview; `inSpace` is whether this overview is the
/// one of a space, which has no Inbox, mail, search, habits, recordings or profile.
public struct OverviewContent: Equatable, Sendable {

    public var refreshing: Bool
    public var accountEmail: String?
    /// The display name of the account, nil when it has none.
    public var accountName: String?
    public var inboxPending: Int
    public var mailUnread: Int
    public var problemCount: Int
    /// How many habits are tracked, running or ended; the Habits row is shown from one on.
    public var habitCount: Int
    public var habitsScheduledToday: Int
    public var habitsDoneToday: Int
    public var projects: [OverviewProject]
    public var collections: [OverviewCollection]
    public var transcriptsEnabled: Bool
    public var financeEnabled: Bool
    public var habitsEnabled: Bool
    public var appBlockingEnabled: Bool
    public var spaces: [OverviewSpace]
    public var inSpace: Bool
    /// The names of the shared projects that could not be read.
    public var unavailableProjects: [String]

    public init(
        refreshing: Bool = false,
        accountEmail: String? = nil,
        accountName: String? = nil,
        inboxPending: Int = 0,
        mailUnread: Int = 0,
        problemCount: Int = 0,
        habitCount: Int = 0,
        habitsScheduledToday: Int = 0,
        habitsDoneToday: Int = 0,
        projects: [OverviewProject] = [],
        collections: [OverviewCollection] = [],
        transcriptsEnabled: Bool = false,
        financeEnabled: Bool = false,
        habitsEnabled: Bool = false,
        appBlockingEnabled: Bool = false,
        spaces: [OverviewSpace] = [],
        inSpace: Bool = false,
        unavailableProjects: [String] = []
    ) {
        self.refreshing = refreshing
        self.accountEmail = accountEmail
        self.accountName = accountName
        self.inboxPending = inboxPending
        self.mailUnread = mailUnread
        self.problemCount = problemCount
        self.habitCount = habitCount
        self.habitsScheduledToday = habitsScheduledToday
        self.habitsDoneToday = habitsDoneToday
        self.projects = projects
        self.collections = collections
        self.transcriptsEnabled = transcriptsEnabled
        self.financeEnabled = financeEnabled
        self.habitsEnabled = habitsEnabled
        self.appBlockingEnabled = appBlockingEnabled
        self.spaces = spaces
        self.inSpace = inSpace
        self.unavailableProjects = unavailableProjects
    }
}

public enum OverviewState: Equatable, Sendable {

    case loading
    case content(OverviewContent)
    case failure(FailureKind?)
}

/// Where a row of the overview leads; the app decides which screen shows it.
public enum OverviewTarget: Equatable, Sendable {

    case inbox
    case mail
    case recordings
    case tasks
    case habits
    case finance
    /// The settings of App blocking.
    case appBlocking
    case profile
    case allProjects
    case project(id: String, spaceId: String? = nil)
    case collection(ownerModuleId: String, databaseId: String)
    /// The overview of the shared space `id`.
    case space(id: String)
}

public enum OverviewAction: Equatable, Sendable {

    /// Loads again after a failure.
    case retry
    /// Reloads in place (pull to refresh).
    case refresh
    case open(OverviewTarget)
}

/// The overview screen model raises the target of the row the person opened.
public typealias OverviewScreenModel = ScreenModel<OverviewState, OverviewAction, OverviewTarget>

/// Overview screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedOverviewScreenModel = ScriptedScreenModel<OverviewState, OverviewAction, OverviewTarget>
