import Foundation

/// Why the server refused a request about the sharing of a project, for the screen to say instead of a generic failure.
public enum ProjectSharingRefusal: CaseIterable, Equatable, Sendable {

    /// The project is unknown or the person has no part in it; also an invitation that was answered, expired or
    /// addressed to someone else.
    case notFound
    /// The action is the owner's.
    case ownerRequired
    /// The owner has to hand the project over before leaving it.
    case ownerCannotLeave
    /// The person is the owner, whose role and membership cannot be changed.
    case memberIsOwner
    case rateLimited
    /// A value the server does not accept.
    case validationFailed
    /// The project cannot be shared.
    case notShareable
    /// The project is being moved.
    case transferRunning
    /// The project is shared already, or is part of a shared one.
    case alreadyShared
    case notShared
}

/// Why a project cannot be shared now; with `eventsNotSaved` and `calendarSignIn` the preview names the events that
/// stand in the way.
public enum ProjectSharingBlock: CaseIterable, Equatable, Sendable {

    case transferRunning
    case systemProject
    case partOfShared
    case accountInactive
    case eventsNotSaved
    case calendarSignIn
}

/// What made a move of a project fail: events a connected calendar does not have (`eventsNotSaved`) or cannot save
/// before the person signs in to its account again (`calendarSignIn`), or no room on the server for a copy of the files
/// (`storageFull`). While events stand in the way a new try would end the same way.
public enum ProjectTransferObstacle: CaseIterable, Equatable, Sendable {

    case eventsNotSaved
    case calendarSignIn
    case storageFull
}

/// An event that stands in the way; `date` is its local day and `account` the address of its calendar's account.
public struct BlockingEvent: Equatable, Sendable {

    public let id: String
    public let name: String?
    public let date: String?
    public let account: String?

    public init(id: String, name: String? = nil, date: String? = nil, account: String? = nil) {
        self.id = id
        self.name = name
        self.date = date
        self.account = account
    }
}

/// Which way a project is being moved: to its shared form (`share`) or back to its owner (`return`).
public enum ProjectTransferDirection: Equatable, Sendable {

    case share
    case `return`
}

/// How far the files of a project being moved are copied; both are `0` when it has none.
public struct ProjectTransferProgress: Equatable, Sendable {

    public let bytesDone: Int64
    public let bytesTotal: Int64

    public init(bytesDone: Int64 = 0, bytesTotal: Int64 = 0) {
        self.bytesDone = bytesDone
        self.bytesTotal = bytesTotal
    }
}

/// A person to invite to a project, as an editor or a viewer.
public struct ProjectInvitee: Equatable, Sendable {

    public let email: String
    public let role: SpaceRole

    public init(email: String, role: SpaceRole) {
        self.email = email
        self.role = role
    }
}

/// What sharing a project does with its content: what the others will see (`shared`), the people and companies that are
/// copied to them (`copied`), what stays the owner's (`staysYours`) and what is not shared (`notShared`).
/// `connectedCalendarEvents` are the events among `shared.events` that stay in a calendar of the owner's connected
/// account.
public struct ProjectSharingContents: Equatable, Sendable {

    public let shared: ProjectSharedParts
    public let copied: ProjectCopiedParts
    public let staysYours: ProjectKeptParts
    public let notShared: ProjectUnsharedParts
    public let connectedCalendarEvents: Int

    public init(
        shared: ProjectSharedParts = ProjectSharedParts(),
        copied: ProjectCopiedParts = ProjectCopiedParts(),
        staysYours: ProjectKeptParts = ProjectKeptParts(),
        notShared: ProjectUnsharedParts = ProjectUnsharedParts(),
        connectedCalendarEvents: Int = 0
    ) {
        self.shared = shared
        self.copied = copied
        self.staysYours = staysYours
        self.notShared = notShared
        self.connectedCalendarEvents = connectedCalendarEvents
    }
}

/// What the others will see; `fileBytes` is the size of the `files`. `mailThreads` are the conversations that go along,
/// whole and with their later messages; `lockedEvents` are those of the `events` whose title, time, place, repetition,
/// guests and deletion only the calendar they come from can change.
public struct ProjectSharedParts: Equatable, Sendable {

    public let subprojects: Int
    public let tasks: Int
    public let pages: Int
    public let files: Int
    public let fileBytes: Int64
    public let events: Int
    public let recordings: Int
    public let transcripts: Int
    public let databases: Int
    public let heartbeats: Int
    public let mailThreads: Int
    public let lockedEvents: Int
    public let hasAgentInstructions: Bool

    public init(
        subprojects: Int = 0,
        tasks: Int = 0,
        pages: Int = 0,
        files: Int = 0,
        fileBytes: Int64 = 0,
        events: Int = 0,
        recordings: Int = 0,
        transcripts: Int = 0,
        databases: Int = 0,
        heartbeats: Int = 0,
        mailThreads: Int = 0,
        lockedEvents: Int = 0,
        hasAgentInstructions: Bool = false
    ) {
        self.subprojects = subprojects
        self.tasks = tasks
        self.pages = pages
        self.files = files
        self.fileBytes = fileBytes
        self.events = events
        self.recordings = recordings
        self.transcripts = transcripts
        self.databases = databases
        self.heartbeats = heartbeats
        self.mailThreads = mailThreads
        self.lockedEvents = lockedEvents
        self.hasAgentInstructions = hasAgentInstructions
    }
}

/// The people, companies and health records linked to the project, which are copied; the first two with their contacts.
public struct ProjectCopiedParts: Equatable, Sendable {

    public let people: Int
    public let companies: Int
    public let healthRecords: Int

    public init(people: Int = 0, companies: Int = 0, healthRecords: Int = 0) {
        self.people = people
        self.companies = companies
        self.healthRecords = healthRecords
    }
}

/// What stays the owner's: the links to their own things, and what the move leaves behind.
public struct ProjectKeptParts: Equatable, Sendable {

    public let links: [ProjectKeptLinks]
    public let trashedItems: Int
    public let hasOlderPageVersions: Bool
    public let agentRuns: Int
    public let mcpTools: Int

    public init(
        links: [ProjectKeptLinks] = [],
        trashedItems: Int = 0,
        hasOlderPageVersions: Bool = false,
        agentRuns: Int = 0,
        mcpTools: Int = 0
    ) {
        self.links = links
        self.trashedItems = trashedItems
        self.hasOlderPageVersions = hasOlderPageVersions
        self.agentRuns = agentRuns
        self.mcpTools = mcpTools
    }
}

/// `count` links of the owner from one of their databases: `databaseKey` for a system database, else `databaseName` for
/// one they made.
public struct ProjectKeptLinks: Equatable, Sendable {

    public let databaseKey: String?
    public let databaseName: String?
    public let count: Int

    public init(databaseKey: String? = nil, databaseName: String? = nil, count: Int = 0) {
        self.databaseKey = databaseKey
        self.databaseName = databaseName
        self.count = count
    }
}

/// What is not shared at all; `sharedSubprojects` were shared on their own before and keep their own people.
public struct ProjectUnsharedParts: Equatable, Sendable {

    public let sharedSubprojects: [ProjectSharedApart]

    public init(sharedSubprojects: [ProjectSharedApart] = []) {
        self.sharedSubprojects = sharedSubprojects
    }
}

/// A subproject that is shared on its own.
public struct ProjectSharedApart: Equatable, Sendable, Identifiable {

    public let projectId: String
    public let name: String

    public var id: String { projectId }

    public init(projectId: String, name: String) {
        self.projectId = projectId
        self.name = name
    }
}

/// A request about the sharing or the members of a project that did not go through: `refusal` is the reason the server
/// gave, otherwise `kind` is the expected failure, or nil for an unexpected one.
public struct ProjectSharingFailure: Equatable, Sendable {

    public let kind: FailureKind?
    public let refusal: ProjectSharingRefusal?

    public init(kind: FailureKind?, refusal: ProjectSharingRefusal? = nil) {
        self.kind = kind
        self.refusal = refusal
    }
}
