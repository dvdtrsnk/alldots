import Foundation

/// One row of the thread list. The screen formats `lastMessageAt` and derives the avatar from the sender.
public struct MailThreadItem: Equatable, Sendable, Identifiable {

    public let threadId: String
    public let subject: String
    public let lastMessageAt: String
    public let senderName: String
    public let senderAddress: String
    public let senderRelationship: String?
    public let messageCount: Int
    public let preview: String?
    public let hasAttachment: Bool
    public let unread: Bool
    public let flagged: Bool
    public let mailboxNames: [String]
    public let projectName: String?
    public let companyName: String?
    public let hasSempDraft: Bool
    /// The thread belongs to a project below the one the list is of, whose name `projectName` is.
    public let fromSubproject: Bool

    public var id: String { threadId }

    public init(
        threadId: String,
        subject: String,
        lastMessageAt: String,
        senderName: String,
        senderAddress: String,
        senderRelationship: String? = nil,
        messageCount: Int = 1,
        preview: String? = nil,
        hasAttachment: Bool = false,
        unread: Bool = false,
        flagged: Bool = false,
        mailboxNames: [String] = [],
        projectName: String? = nil,
        companyName: String? = nil,
        hasSempDraft: Bool = false,
        fromSubproject: Bool = false
    ) {
        self.threadId = threadId
        self.subject = subject
        self.lastMessageAt = lastMessageAt
        self.senderName = senderName
        self.senderAddress = senderAddress
        self.senderRelationship = senderRelationship
        self.messageCount = messageCount
        self.preview = preview
        self.hasAttachment = hasAttachment
        self.unread = unread
        self.flagged = flagged
        self.mailboxNames = mailboxNames
        self.projectName = projectName
        self.companyName = companyName
        self.hasSempDraft = hasSempDraft
        self.fromSubproject = fromSubproject
    }
}

public struct MailMailboxChip: Equatable, Sendable, Identifiable {

    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// A mailbox that cannot sync until the person signs in again; `since` is when its sync first failed.
public struct MailAccountNotice: Equatable, Sendable, Identifiable {

    public let id: String
    public let name: String
    public let since: String?

    public init(id: String, name: String, since: String?) {
        self.id = id
        self.name = name
        self.since = since
    }
}

/// A project of the filter sheet with the number of threads it holds. `ancestors` are the names above it, the
/// top-level project's first, so two projects of one name under different parents are told apart by their path.
public struct MailFilterOption: Equatable, Sendable, Identifiable {

    public let id: String
    public let name: String
    public let color: String?
    public let count: Int
    public let ancestors: [String]

    /// The names from the top-level project down to this one, itself last.
    public var path: [String] { ancestors + [name] }

    public init(id: String, name: String, color: String?, count: Int, ancestors: [String] = []) {
        self.id = id
        self.name = name
        self.color = color
        self.count = count
        self.ancestors = ancestors
    }
}

/// What the provider search added to a search: `unindexed` hits the mail providers hold that the local index does not
/// have yet, and the mailboxes whose provider search failed (a chip's `name` is empty for a mailbox the list does not
/// know).
public struct MailRemoteSearchSummary: Equatable, Sendable {

    public let unindexed: Int
    public let failedAccounts: [MailMailboxChip]

    public init(unindexed: Int, failedAccounts: [MailMailboxChip] = []) {
        self.unindexed = unindexed
        self.failedAccounts = failedAccounts
    }
}

public enum MailFacetsPhase: Equatable, Sendable {

    case idle
    case loading
    case ready
    case error
}

public struct MailFacetsState: Equatable, Sendable {

    public var phase: MailFacetsPhase
    public var projectTotal: Int
    public var projects: [MailFilterOption]

    public init(phase: MailFacetsPhase = .idle, projectTotal: Int = 0, projects: [MailFilterOption] = []) {
        self.phase = phase
        self.projectTotal = projectTotal
        self.projects = projects
    }
}

/// The quick filter chips; a mailbox chip is chosen with `selectMailbox` instead.
public enum MailListFilter: Equatable, Sendable, CaseIterable {

    case all
    case unread
    case flagged
}

public enum MailThreadsPhase: Equatable, Sendable {

    case loading
    case content
    case failure(FailureKind?)
}

/// The thread list. `actionFailed` says a refresh, a page or a read mark did not go through; the list stays.
/// `actionRefusal` names the reason the server gave for refusing a read mark. While `search` is not empty the list is
/// the answer of the mail search, and `remoteSearch` says what the provider search added; it is `nil` otherwise.
/// `spaceProject` is the project of a space the list holds the linked threads of; such a list has no `projectId`.
public struct MailThreadsState: Equatable, Sendable {

    public var phase: MailThreadsPhase
    public var refreshing: Bool
    public var loadingMore: Bool
    public var hasMore: Bool
    public var threads: [MailThreadItem]
    public var search: String
    public var box: MailListBox
    public var filter: MailListFilter
    public var mailboxId: String?
    public var folderId: String?
    public var projectId: String?
    public var projectName: String?
    /// Whether the list of a project, and the counts of the filter sheet, include the threads of its subprojects.
    public var includeSubprojects: Bool
    public var spaceProject: MailSpaceProjectView?
    public var mailboxes: [MailMailboxChip]
    public var reauthorization: [MailAccountNotice]
    public var facets: MailFacetsState
    public var remoteSearch: MailRemoteSearchSummary?
    public var actionFailed: Bool
    public var actionRefusal: MailRefusal?

    public init(
        phase: MailThreadsPhase = .loading,
        refreshing: Bool = false,
        loadingMore: Bool = false,
        hasMore: Bool = false,
        threads: [MailThreadItem] = [],
        search: String = "",
        box: MailListBox = .inbox,
        filter: MailListFilter = .all,
        mailboxId: String? = nil,
        folderId: String? = nil,
        projectId: String? = nil,
        projectName: String? = nil,
        includeSubprojects: Bool = true,
        spaceProject: MailSpaceProjectView? = nil,
        mailboxes: [MailMailboxChip] = [],
        reauthorization: [MailAccountNotice] = [],
        facets: MailFacetsState = MailFacetsState(),
        remoteSearch: MailRemoteSearchSummary? = nil,
        actionFailed: Bool = false,
        actionRefusal: MailRefusal? = nil
    ) {
        self.phase = phase
        self.refreshing = refreshing
        self.loadingMore = loadingMore
        self.hasMore = hasMore
        self.threads = threads
        self.search = search
        self.box = box
        self.filter = filter
        self.mailboxId = mailboxId
        self.folderId = folderId
        self.projectId = projectId
        self.projectName = projectName
        self.includeSubprojects = includeSubprojects
        self.spaceProject = spaceProject
        self.mailboxes = mailboxes
        self.reauthorization = reauthorization
        self.facets = facets
        self.remoteSearch = remoteSearch
        self.actionFailed = actionFailed
        self.actionRefusal = actionRefusal
    }
}

/// Where a row or a button of the list leads; the app decides which screen shows it.
public enum MailThreadsEffect: Equatable, Sendable {

    case openThread(threadId: String)
    case openFolders
    case compose
    case openAccount(mailboxId: String)
}

public enum MailThreadsAction: Equatable, Sendable {

    case retry
    case refresh
    case loadMore
    case search(String)
    case selectFilter(MailListFilter)
    /// Chooses a mailbox, or clears it when it is the chosen one.
    case selectMailbox(String)
    /// `nil` is every project.
    case setProject(String?)
    /// Whether the list of a project, and the counts beside it, hold the threads of its subprojects (true) or only its
    /// own (false, "Only this project").
    case setIncludeSubprojects(Bool)
    case clearContext
    case toggleRead(threadId: String)
    case dismissFailure
    /// Marks the shown threads read or unread, as one change.
    case setRead(threadIds: [String], Bool)
    /// Flags or unflags the shown threads, as one change.
    case setFlagged(threadIds: [String], Bool)
    /// Moves the shown threads to the archive or the trash, or back to the inbox, as one change.
    case move(threadIds: [String], MailThreadMove)
    case open(MailThreadsEffect)
}

public typealias MailThreadsScreenModel = ScreenModel<MailThreadsState, MailThreadsAction, MailThreadsEffect>

/// Thread list screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedMailThreadsScreenModel =
    ScriptedScreenModel<MailThreadsState, MailThreadsAction, MailThreadsEffect>
