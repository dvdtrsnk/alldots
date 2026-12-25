import Foundation

/// Why a message of a project's mail has no text in the project.
public enum ProjectMailMissing: CaseIterable, Equatable, Sendable {

    case pending
    case mailboxUnavailable
    case reauthorizationRequired
    case messageNotFound
    case providerUnreachable
    case attachmentTooLarge
}

/// A message of a shared project's mail that an answer is made from.
public struct SharedMailRef: Equatable, Hashable, Codable, Sendable {

    public let spaceId: String
    public let emailId: String

    public init(spaceId: String, emailId: String) {
        self.spaceId = spaceId
        self.emailId = emailId
    }
}

public enum ProjectMailThreadPhase: Equatable, Sendable {

    case loading
    case content
    case error
}

/// A project the conversation is in.
public struct ProjectMailProject: Equatable, Sendable, Identifiable {

    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// The question before a conversation is taken out of the project `projectName`; `others` when somebody else added it
/// too or instead of the person.
public struct ProjectMailTakeOut: Equatable, Sendable {

    public let projectId: String
    public let projectName: String
    public let others: Bool

    public init(projectId: String, projectName: String, others: Bool) {
        self.projectId = projectId
        self.projectName = projectName
        self.others = others
    }
}

/// A conversation of a shared project's mail, as the shared ViewModel decides it.
public struct ProjectMailThreadState: Equatable, Sendable {

    public var phase: ProjectMailThreadPhase
    public var failure: FailureKind?
    public var refreshing: Bool
    public var subject: String
    public var projects: [ProjectMailProject]
    public var addedBy: [String]
    public var messages: [MailMessageItem]
    public var tasks: [MailTaskItem]
    public var canEdit: Bool
    public var canRemove: Bool
    public var canReply: Bool
    public var hasOwn: Bool
    public var creatingTask: Bool
    public var takeOutFrom: [ProjectMailProject]
    public var question: ProjectMailTakeOut?
    public var takingOut: Bool
    public var actionFailed: Bool
    public var sempTarget: SempTarget?

    public init(
        phase: ProjectMailThreadPhase = .loading,
        failure: FailureKind? = nil,
        refreshing: Bool = false,
        subject: String = "",
        projects: [ProjectMailProject] = [],
        addedBy: [String] = [],
        messages: [MailMessageItem] = [],
        tasks: [MailTaskItem] = [],
        canEdit: Bool = false,
        canRemove: Bool = false,
        canReply: Bool = false,
        hasOwn: Bool = false,
        creatingTask: Bool = false,
        takeOutFrom: [ProjectMailProject] = [],
        question: ProjectMailTakeOut? = nil,
        takingOut: Bool = false,
        actionFailed: Bool = false,
        sempTarget: SempTarget? = nil
    ) {
        self.phase = phase
        self.failure = failure
        self.refreshing = refreshing
        self.subject = subject
        self.projects = projects
        self.addedBy = addedBy
        self.messages = messages
        self.tasks = tasks
        self.canEdit = canEdit
        self.canRemove = canRemove
        self.canReply = canReply
        self.hasOwn = hasOwn
        self.creatingTask = creatingTask
        self.takeOutFrom = takeOutFrom
        self.question = question
        self.takingOut = takingOut
        self.actionFailed = actionFailed
        self.sempTarget = sempTarget
    }
}

public enum ProjectMailThreadAction: Equatable, Sendable {

    case retry
    case refresh
    case toggleMessage(emailId: String)
    case showImages(emailId: String)
    case preview(emailId: String, attachmentId: String)
    case saveAttachment(emailId: String, attachmentId: String)
    case open(fileItemId: String)
    case addTask
    case openTask(taskId: String)
    case reply(mode: MailReplyMode)
    case openOwn
    case takeOut(projectId: String?)
    case confirmTakeOut
    case dismissTakeOut
    case dismissFailure
}

public enum ProjectMailThreadEffect: Equatable, Sendable {

    case close
    case preview(filename: String, contentType: String, data: Data)
    case openFile(fileItemId: String, spaceId: String)
    case openTask(taskId: String, spaceId: String)
    case compose(MailComposeStart)
    case openOwnThread(threadId: String)
}

public typealias ProjectMailThreadScreenModel =
    ScreenModel<ProjectMailThreadState, ProjectMailThreadAction, ProjectMailThreadEffect>

/// Project conversation screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedProjectMailThreadScreenModel =
    ScriptedScreenModel<ProjectMailThreadState, ProjectMailThreadAction, ProjectMailThreadEffect>
