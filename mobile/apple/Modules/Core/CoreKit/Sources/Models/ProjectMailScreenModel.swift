import Foundation

public enum ProjectMailPhase: Equatable, Sendable {

    case loading
    case content
    case empty
    case error
}

/// One conversation of a project's mail. `addedByName` is the member who added it, nil for the person themselves;
/// `subprojectName` names the project below the listed one that it belongs to.
public struct ProjectMailThreadItem: Equatable, Sendable, Identifiable {

    public let threadId: String
    public let subject: String
    public let senderName: String
    public let senderAddress: String
    public let lastMessageAt: String
    public let preview: String?
    public let messageCount: Int
    public let hasAttachment: Bool
    public let addedByName: String?
    public let subprojectName: String?

    public var id: String { threadId }

    public init(
        threadId: String,
        subject: String,
        senderName: String,
        senderAddress: String,
        lastMessageAt: String,
        preview: String? = nil,
        messageCount: Int = 1,
        hasAttachment: Bool = false,
        addedByName: String? = nil,
        subprojectName: String? = nil
    ) {
        self.threadId = threadId
        self.subject = subject
        self.senderName = senderName
        self.senderAddress = senderAddress
        self.lastMessageAt = lastMessageAt
        self.preview = preview
        self.messageCount = messageCount
        self.hasAttachment = hasAttachment
        self.addedByName = addedByName
        self.subprojectName = subprojectName
    }
}

/// The conversations of a project, newest first. A failed first load is `.error`; `failure` is also set while the list
/// is shown after a failed refresh or "more", which keep it.
public struct ProjectMailState: Equatable, Sendable {

    public var phase: ProjectMailPhase
    public var failure: FailureKind?
    public var refreshing: Bool
    public var loadingMore: Bool
    public var hasMore: Bool
    public var threads: [ProjectMailThreadItem]

    public init(
        phase: ProjectMailPhase = .loading,
        failure: FailureKind? = nil,
        refreshing: Bool = false,
        loadingMore: Bool = false,
        hasMore: Bool = false,
        threads: [ProjectMailThreadItem] = []
    ) {
        self.phase = phase
        self.failure = failure
        self.refreshing = refreshing
        self.loadingMore = loadingMore
        self.hasMore = hasMore
        self.threads = threads
    }
}

public enum ProjectMailAction: Equatable, Sendable {

    case retry
    case refresh
    case loadMore
    case open(threadId: String)
}

public enum ProjectMailEffect: Equatable, Sendable {

    case openThread(threadId: String, spaceId: String)
}

public typealias ProjectMailScreenModel = ScreenModel<ProjectMailState, ProjectMailAction, ProjectMailEffect>

/// Project mail screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedProjectMailScreenModel =
    ScriptedScreenModel<ProjectMailState, ProjectMailAction, ProjectMailEffect>
