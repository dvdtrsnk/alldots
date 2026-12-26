import Foundation

/// Saving an attachment into Files: not asked for, on its way, done on this screen, or failed and possible again.
public enum MailAttachmentSavePhase: Equatable, Sendable {

    case idle
    case saving
    case saved
    case failed
}

/// A file attached to a message; the project it is stored under follows the thread's until somebody changes it.
/// `fileItemId` is the Files item it is saved as, which opens it; without one it can be saved. `saveFailure` and
/// `saveUnavailable` say why the last save failed. `spaceCopies` are its copies into the projects the thread is linked to,
/// by project; a project without an entry has none.
public struct MailAttachmentItem: Equatable, Sendable, Identifiable {

    public let attachmentId: String
    public let filename: String
    public let contentType: String
    public let byteSize: Int64
    public let project: MailLinkedValue
    public let fileItemId: String?
    public let savePhase: MailAttachmentSavePhase
    public let saveFailure: FailureKind?
    public let saveUnavailable: MailContentUnavailable?
    public let spaceCopies: [MailSpaceProjectRef: MailAttachmentCopy]

    public var id: String { attachmentId }

    public init(
        attachmentId: String,
        filename: String,
        contentType: String,
        byteSize: Int64,
        project: MailLinkedValue,
        fileItemId: String? = nil,
        savePhase: MailAttachmentSavePhase = .idle,
        saveFailure: FailureKind? = nil,
        saveUnavailable: MailContentUnavailable? = nil,
        spaceCopies: [MailSpaceProjectRef: MailAttachmentCopy] = [:]
    ) {
        self.attachmentId = attachmentId
        self.filename = filename
        self.contentType = contentType
        self.byteSize = byteSize
        self.project = project
        self.fileItemId = fileItemId
        self.savePhase = savePhase
        self.saveFailure = saveFailure
        self.saveUnavailable = saveUnavailable
        self.spaceCopies = spaceCopies
    }
}

/// Where the body of a message is: shown, only at the mail provider and not asked for yet, being fetched from it, or
/// not fetched and possible to ask for again.
public enum MailBodyPhase: Equatable, Sendable {

    case ready
    case remote
    case loading
    case failed
}

/// The images of a message that lie on other servers, which learn from a request that the message was opened: there are
/// none, `bodyHtml` leaves them out until the person asks for them, they are being asked for, `bodyHtml` names them, or
/// they could not be asked for.
public enum MailRemoteImages: Equatable, Sendable {

    case none
    case blocked
    case loading
    case shown
    case failed
}

/// One message of the thread. `bodyText` is the body while `bodyPhase` is `.ready`, else empty; `preview` is the short
/// snippet the server keeps for every message. `bodyHtml` is the same body as sanitized HTML, nil for plain text.
/// `bodyFailure` and `bodyUnavailable` say why the body was not fetched.
public struct MailMessageItem: Equatable, Sendable, Identifiable {

    public let emailId: String
    public let fromName: String
    public let fromAddress: String
    public let own: Bool
    public let toNames: [String]
    public let date: String?
    public let bodyText: String
    public let preview: String?
    public let bodyPhase: MailBodyPhase
    public let bodyFailure: FailureKind?
    public let bodyUnavailable: MailContentUnavailable?
    public let attachments: [MailAttachmentItem]
    public let expanded: Bool
    public let ccNames: [String]
    public let bodyHtml: String?
    public let remoteImages: MailRemoteImages
    /// Why a message of a project's mail has no text there; nil for one that has and for personal mail.
    public let missing: ProjectMailMissing?

    public var id: String { emailId }

    public init(
        emailId: String,
        fromName: String,
        fromAddress: String,
        own: Bool = false,
        toNames: [String] = [],
        date: String? = nil,
        bodyText: String = "",
        preview: String? = nil,
        bodyPhase: MailBodyPhase = .ready,
        bodyFailure: FailureKind? = nil,
        bodyUnavailable: MailContentUnavailable? = nil,
        attachments: [MailAttachmentItem] = [],
        expanded: Bool = false,
        ccNames: [String] = [],
        bodyHtml: String? = nil,
        remoteImages: MailRemoteImages = .none,
        missing: ProjectMailMissing? = nil
    ) {
        self.emailId = emailId
        self.fromName = fromName
        self.fromAddress = fromAddress
        self.own = own
        self.toNames = toNames
        self.date = date
        self.bodyText = bodyText
        self.preview = preview
        self.bodyPhase = bodyPhase
        self.bodyFailure = bodyFailure
        self.bodyUnavailable = bodyUnavailable
        self.attachments = attachments
        self.expanded = expanded
        self.ccNames = ccNames
        self.bodyHtml = bodyHtml
        self.remoteImages = remoteImages
        self.missing = missing
    }
}

/// A task made from the thread.
public struct MailTaskItem: Equatable, Sendable, Identifiable {

    public let id: String
    public let name: String
    public let date: String?
    public let done: Bool
    public let project: MailLinkedValue
    public let peopleNames: [String]
    public let peopleLink: MailLinkInfo?

    public init(
        id: String,
        name: String,
        date: String? = nil,
        done: Bool = false,
        project: MailLinkedValue = MailLinkedValue(text: nil, link: nil),
        peopleNames: [String] = [],
        peopleLink: MailLinkInfo? = nil
    ) {
        self.id = id
        self.name = name
        self.date = date
        self.done = done
        self.project = project
        self.peopleNames = peopleNames
        self.peopleLink = peopleLink
    }
}

/// The reply Semp prepared as a draft of the thread; `body` is its text, which the person may change before sending.
public struct MailSempDraft: Equatable, Sendable {

    public let id: String
    public let body: String
    public let recipients: [String]

    public init(id: String, body: String, recipients: [String]) {
        self.id = id
        self.body = body
        self.recipients = recipients
    }
}

/// An unsent draft of the thread other than Semp's reply, to go on writing in the editor.
public struct MailThreadDraft: Equatable, Sendable, Identifiable {

    public let id: String
    public let date: String?
    public let toNames: [String]
    public let preview: String

    public init(id: String, date: String?, toNames: [String], preview: String) {
        self.id = id
        self.date = date
        self.toNames = toNames
        self.preview = preview
    }
}

public enum MailThreadPhase: Equatable, Sendable {

    case loading
    case content
    case failure(FailureKind?)
}

/// One thread. `archivedOrTrashed` is true when the toolbar offers to restore it; `actionFailed` says a flag, move,
/// task, reload or a write of `space` whose sheet is closed did not go through. `sendRefusal` and `actionRefusal` name
/// the reason the server gave for refusing the send or the flag or move. `space` is the thread's links to shared projects
/// with what the person does through them.
public struct MailThreadState: Equatable, Sendable {

    public var phase: MailThreadPhase
    public var refreshing: Bool
    public var subject: String
    public var senderName: String
    public var senderAddress: String
    public var senderRelationship: String?
    public var mailboxNames: [String]
    public var messageCount: Int
    public var flagged: Bool
    public var company: MailLinkedValue
    public var project: MailLinkedValue
    public var messages: [MailMessageItem]
    public var tasks: [MailTaskItem]
    public var draft: MailSempDraft?
    public var sendPhase: MailSendPhase
    public var sendFailure: FailureKind?
    public var sendRefusal: MailRefusal?
    public var sentFrom: String?
    public var archivedOrTrashed: Bool
    public var canReply: Bool
    public var acting: Bool
    public var creatingTask: Bool
    public var actionFailed: Bool
    public var actionRefusal: MailRefusal?
    public var space: MailThreadSpaceState
    /// The drafts of the thread besides `draft`, oldest first.
    public var otherDrafts: [MailThreadDraft]
    /// The shared projects whose members will read `draft` once it is sent; a send that finds more of them shows them
    /// and waits to be asked again.
    public var seenIn: [String]

    public init(
        phase: MailThreadPhase = .loading,
        refreshing: Bool = false,
        subject: String = "",
        senderName: String = "",
        senderAddress: String = "",
        senderRelationship: String? = nil,
        mailboxNames: [String] = [],
        messageCount: Int = 0,
        flagged: Bool = false,
        company: MailLinkedValue = MailLinkedValue(text: nil, link: nil),
        project: MailLinkedValue = MailLinkedValue(text: nil, link: nil),
        messages: [MailMessageItem] = [],
        tasks: [MailTaskItem] = [],
        draft: MailSempDraft? = nil,
        sendPhase: MailSendPhase = .idle,
        sendFailure: FailureKind? = nil,
        sendRefusal: MailRefusal? = nil,
        sentFrom: String? = nil,
        archivedOrTrashed: Bool = false,
        canReply: Bool = false,
        acting: Bool = false,
        creatingTask: Bool = false,
        actionFailed: Bool = false,
        actionRefusal: MailRefusal? = nil,
        space: MailThreadSpaceState = MailThreadSpaceState(),
        otherDrafts: [MailThreadDraft] = [],
        seenIn: [String] = []
    ) {
        self.phase = phase
        self.refreshing = refreshing
        self.subject = subject
        self.senderName = senderName
        self.senderAddress = senderAddress
        self.senderRelationship = senderRelationship
        self.mailboxNames = mailboxNames
        self.messageCount = messageCount
        self.flagged = flagged
        self.company = company
        self.project = project
        self.messages = messages
        self.tasks = tasks
        self.draft = draft
        self.sendPhase = sendPhase
        self.sendFailure = sendFailure
        self.sendRefusal = sendRefusal
        self.sentFrom = sentFrom
        self.archivedOrTrashed = archivedOrTrashed
        self.canReply = canReply
        self.acting = acting
        self.creatingTask = creatingTask
        self.actionFailed = actionFailed
        self.actionRefusal = actionRefusal
        self.space = space
        self.otherDrafts = otherDrafts
        self.seenIn = seenIn
    }
}

public enum MailThreadMove: Equatable, Sendable {

    case archive
    case trash
    case restore
}

/// What the thread screen asks the app to show: a reply in the editor, a task of the thread, the Files item of a saved
/// attachment, or the linked project, the task made last or a copied attachment in its space.
public enum MailThreadTarget: Equatable, Sendable {

    case reply(MailReplyMode)
    case task(taskId: String)
    case file(fileItemId: String)
    case inSpace(MailSpaceItem)
}

public enum MailThreadAction: Equatable, Sendable {

    case retry
    case refresh
    /// Reads the thread again without marking it read, for a change nobody has seen yet.
    case reload
    /// Opens or closes a message; opening one whose body is only at the mail provider fetches it.
    case toggleMessage(emailId: String)
    /// Fetches the body of a message that is only at the mail provider again, after it failed; `remoteImages` reads any
    /// message again with the images that lie on other servers.
    case loadBody(emailId: String, remoteImages: Bool = false)
    /// Marks the thread unread and closes the screen, whose opening had marked it read.
    case markUnread
    /// Saves an attachment of a message into Files.
    case saveAttachment(emailId: String, attachmentId: String)
    /// Copies an attachment of a message into a project the thread is linked to.
    case copyAttachment(emailId: String, attachmentId: String, project: MailSpaceProjectRef)
    case space(MailThreadSpaceAction)
    case toggleFlag
    case move(MailThreadMove)
    /// Offers the draft as Semp's reply, for one the thread does not name itself: the mail provider has not got it yet.
    /// A draft of another thread or of the person's own is not offered, and one that is gone leaves the thread.
    case showDraft(draftId: String)
    /// Sends Semp's draft with `body` as its text; a text other than the stored one is saved first.
    case sendDraft(body: String)
    case addTask
    /// Opens Semp's draft in the editor; a `body` other than the stored text is saved first.
    case editDraft(body: String)
    case open(MailThreadTarget)
    case dismissFailure
}

public enum MailThreadEffect: Equatable, Sendable {

    /// The thread was moved away or is gone; the screen goes back.
    case close
    case compose(MailComposeStart)
    case openTask(taskId: String)
    /// Shows the Files item of a saved attachment, which previews the file and hands it to other apps.
    case openFile(fileItemId: String)
    case openInSpace(MailSpaceItem)
}

public typealias MailThreadScreenModel = ScreenModel<MailThreadState, MailThreadAction, MailThreadEffect>

/// Thread screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedMailThreadScreenModel =
    ScriptedScreenModel<MailThreadState, MailThreadAction, MailThreadEffect>
