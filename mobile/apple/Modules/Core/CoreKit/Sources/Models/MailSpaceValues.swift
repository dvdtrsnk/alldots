import Foundation

/// One project of a space, by its ids.
public struct MailSpaceProjectRef: Equatable, Hashable, Codable, Sendable {

    public let spaceId: String
    public let projectId: String

    public init(spaceId: String, projectId: String) {
        self.spaceId = spaceId
        self.projectId = projectId
    }
}

/// What is known of the project a thread is linked to: its names are being read, it can be opened, the space does not
/// have it any more, or the projects of the space could not be read.
public enum MailSpaceProjectPhase: Equatable, Sendable {

    case loading
    case ready
    case unavailable
    case error
}

/// A linked project as a screen names it; a name is `nil` until it is read and while it cannot be. `usable` says
/// whether it can be opened and get a task or a copy.
public struct MailSpaceProjectView: Equatable, Sendable {

    public let project: MailSpaceProjectRef
    public let phase: MailSpaceProjectPhase
    public let usable: Bool
    public let projectName: String?
    public let spaceName: String?

    public init(
        project: MailSpaceProjectRef,
        phase: MailSpaceProjectPhase = .loading,
        usable: Bool = true,
        projectName: String? = nil,
        spaceName: String? = nil
    ) {
        self.project = project
        self.phase = phase
        self.usable = usable
        self.projectName = projectName
        self.spaceName = spaceName
    }
}

/// Why the server refused a write that names a space.
public enum MailSpaceRefusal: CaseIterable, Equatable, Sendable {

    /// The thread, the attachment or the space is unknown, or the person is no member of the space any more.
    case notFound
    /// The person does not own the space.
    case notOwner
    /// The project is closed or in the trash, or the space does not have it.
    case projectUnavailable
    /// The thread is not linked to a project of a space any more.
    case notLinked
    /// The thread is linked to another project than the one the request names.
    case linkChanged
}

/// Why a write that names a space did not go through: a reason the person can read (`refusal`, or `unavailable` for an
/// attachment the server could not fetch from its provider), else `kind`, which is `nil` for a failure nobody expects.
public struct MailSpaceFailure: Equatable, Sendable {

    public let kind: FailureKind?
    public let refusal: MailSpaceRefusal?
    public let unavailable: MailContentUnavailable?

    public init(kind: FailureKind?, refusal: MailSpaceRefusal? = nil, unavailable: MailContentUnavailable? = nil) {
        self.kind = kind
        self.refusal = refusal
        self.unavailable = unavailable
    }
}

/// The sheet that links the thread to a shared project: the open projects the person can link. `failure` says why the
/// last link did not go through.
public struct MailSpacePicker: Equatable, Sendable {

    public let projects: [ProjectRef]
    public let projectsPhase: ChoicesPhase
    public let failure: MailSpaceFailure?

    public init(
        projects: [ProjectRef] = [],
        projectsPhase: ChoicesPhase = .idle,
        failure: MailSpaceFailure? = nil
    ) {
        self.projects = projects
        self.projectsPhase = projectsPhase
        self.failure = failure
    }
}

/// The sheet that makes a task in the linked `project`; it starts with `suggestedName`, the subject of the thread. It
/// stays open without a link while it has a `failure` to show.
public struct MailSpaceTaskForm: Equatable, Sendable {

    public let project: MailSpaceProjectView
    public let suggestedName: String
    public let failure: MailSpaceFailure?

    public init(project: MailSpaceProjectView, suggestedName: String, failure: MailSpaceFailure? = nil) {
        self.project = project
        self.suggestedName = suggestedName
        self.failure = failure
    }
}

/// What the members of a shared project would see of a conversation added to it. `attachmentsKnown` is false while
/// older messages were not read, so there may be more attachments than counted.
public struct MailSharePreview: Equatable, Sendable {

    public let messages: Int
    public let attachments: Int
    public let attachmentBytes: Int64
    public let attachmentsKnown: Bool

    public init(messages: Int, attachments: Int, attachmentBytes: Int64, attachmentsKnown: Bool) {
        self.messages = messages
        self.attachments = attachments
        self.attachmentBytes = attachmentBytes
        self.attachmentsKnown = attachmentsKnown
    }
}

/// Asks before the conversation is added to `project`: all its members will see it. `preview` counts what they will
/// see, nil until it is read and when it cannot be.
public struct MailShareQuestion: Equatable, Sendable {

    public let project: MailSpaceProjectView
    public let preview: MailSharePreview?

    public init(project: MailSpaceProjectView, preview: MailSharePreview? = nil) {
        self.project = project
        self.preview = preview
    }
}

public enum MailSpaceItemKind: Equatable, Sendable {

    case project
    case task
    case file
}

/// Something of a space the app can open.
public struct MailSpaceItem: Equatable, Sendable {

    public let kind: MailSpaceItemKind
    public let spaceId: String
    public let itemId: String

    public init(kind: MailSpaceItemKind, spaceId: String, itemId: String) {
        self.kind = kind
        self.spaceId = spaceId
        self.itemId = itemId
    }
}

/// The task made last in a space from the thread, which the screen offers to open until it is left.
public struct MailSpaceMadeTask: Equatable, Sendable {

    public let item: MailSpaceItem
    public let name: String
    public let spaceName: String?

    public init(item: MailSpaceItem, name: String, spaceName: String?) {
        self.item = item
        self.name = name
        self.spaceName = spaceName
    }
}

/// The thread's side of the shared projects the person may edit. `canLink` is true when there is one, else they are
/// offered nothing. `links` are the projects the thread is linked to, in the order of the server, and `suggested` one the
/// server proposes. `writingLink` and `creatingTask` are true while a link is written and while a task is made, also
/// after their sheet was closed. `picker`, `question` and `taskForm` are what is open. `failure` says next to
/// `MailThreadState.actionFailed` why a write whose sheet is closed, or that has none, did not go through.
public struct MailThreadSpaceState: Equatable, Sendable {

    public var canLink: Bool
    public var links: [MailSpaceProjectView]
    /// The linked projects a task or a copy can be made in.
    public var targets: [MailSpaceProjectView]
    public var suggested: MailSpaceProjectView?
    public var question: MailShareQuestion?
    public var writingLink: Bool
    public var picker: MailSpacePicker?
    public var creatingTask: Bool
    public var taskForm: MailSpaceTaskForm?
    public var madeTask: MailSpaceMadeTask?
    public var failure: MailSpaceFailure?

    public init(
        canLink: Bool = false,
        links: [MailSpaceProjectView] = [],
        targets: [MailSpaceProjectView] = [],
        suggested: MailSpaceProjectView? = nil,
        question: MailShareQuestion? = nil,
        writingLink: Bool = false,
        picker: MailSpacePicker? = nil,
        creatingTask: Bool = false,
        taskForm: MailSpaceTaskForm? = nil,
        madeTask: MailSpaceMadeTask? = nil,
        failure: MailSpaceFailure? = nil
    ) {
        self.canLink = canLink
        self.links = links
        self.targets = targets
        self.suggested = suggested
        self.question = question
        self.writingLink = writingLink
        self.picker = picker
        self.creatingTask = creatingTask
        self.taskForm = taskForm
        self.madeTask = madeTask
        self.failure = failure
    }
}

/// A copy of an attachment into the space its thread is linked to, apart from its save into the person's own Files.
/// `item` is the file of the space once it is there.
public struct MailAttachmentCopy: Equatable, Sendable {

    public let phase: MailAttachmentSavePhase
    public let item: MailSpaceItem?
    public let failure: MailSpaceFailure?

    public init(phase: MailAttachmentSavePhase = .idle, item: MailSpaceItem? = nil, failure: MailSpaceFailure? = nil) {
        self.phase = phase
        self.item = item
        self.failure = failure
    }
}

/// What the person does with the links of a thread, and the task they make through one.
public enum MailThreadSpaceAction: Equatable, Sendable {

    /// Opens the choice of a shared project.
    case openPicker
    /// Reads the projects of an open choice again.
    case retryProjects
    /// Asks whether to add the conversation to the project; nothing is sent that adds it.
    case link(spaceId: String, projectId: String)
    /// Adds the conversation to the project that was asked about.
    case confirmLink
    case dismissLink
    case closePicker
    case unlink(MailSpaceProjectRef)
    case openTaskForm(MailSpaceProjectRef)
    /// Makes a task in the project of the open form; `day` is `yyyy-MM-dd`, `nil` for none. A blank `name` sends
    /// nothing.
    case createTask(name: String, day: String?)
    case closeTaskForm
}
