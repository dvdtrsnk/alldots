import Foundation

public struct MailRecipient: Equatable, Sendable, Identifiable {

    public let name: String
    public let address: String

    public var id: String { address }

    public init(name: String, address: String) {
        self.name = name
        self.address = address
    }
}

/// A mailbox the message can be sent from, with the address it is sent as.
public struct MailSender: Equatable, Sendable, Identifiable {

    public let mailboxId: String
    public let name: String
    public let address: String

    public var id: String { mailboxId }

    public init(mailboxId: String, name: String, address: String) {
        self.mailboxId = mailboxId
        self.name = name
        self.address = address
    }
}

public struct MailSuggestion: Equatable, Sendable, Identifiable {

    public let name: String
    public let address: String
    public let relationship: String?

    public var id: String { address }

    public init(name: String, address: String, relationship: String?) {
        self.name = name
        self.address = address
        self.relationship = relationship
    }
}

/// The header a recipient is in.
public enum MailRecipientField: Equatable, Sendable, CaseIterable {

    case primary
    case copy
    case blindCopy
}

/// Saving the message as a draft to go on with later; `failed` can be asked for again.
public enum MailDraftSavePhase: Equatable, Sendable {

    case idle
    case saving
    case saved
    case failed
}

public enum MailComposeAttachmentPhase: Equatable, Sendable {

    case uploading
    case ready
    case failed
}

/// A file of the message. `id` stays the same while it is uploaded and after; `failure` and `refusal` say why it was
/// not attached.
public struct MailComposeAttachment: Equatable, Sendable, Identifiable {

    public let id: String
    public let filename: String
    public let byteSize: Int64
    public let phase: MailComposeAttachmentPhase
    public let failure: FailureKind?
    public let refusal: MailRefusal?

    public init(
        id: String,
        filename: String,
        byteSize: Int64,
        phase: MailComposeAttachmentPhase = .ready,
        failure: FailureKind? = nil,
        refusal: MailRefusal? = nil
    ) {
        self.id = id
        self.filename = filename
        self.byteSize = byteSize
        self.phase = phase
        self.failure = failure
        self.refusal = refusal
    }
}

/// A file of the device to attach.
public struct MailComposeFile: Equatable, Sendable {

    public let filename: String
    public let mimeType: String
    public let content: Data

    public init(filename: String, mimeType: String, content: Data) {
        self.filename = filename
        self.mimeType = mimeType
        self.content = content
    }
}

public enum MailComposePhase: Equatable, Sendable {

    case loading
    case editing
    case failure(FailureKind?)
}

/// A message being written. The subject and the text belong to the screen's fields: `initialSubject` and
/// `initialBody` seed them once when the draft is ready, and the fields come back with `send`. `refusal` and
/// `sendRefusal` name the reason the server gave for refusing the reply's draft or the send. `seenIn` names the shared
/// projects whose members will read what is sent; a send that finds more of them shows them and waits to be asked again.
public struct MailComposeState: Equatable, Sendable {

    public var phase: MailComposePhase
    public var refusal: MailRefusal?
    public var senders: [MailSender]
    public var senderId: String?
    public var toRecipients: [MailRecipient]
    public var ccRecipients: [MailRecipient]
    public var initialSubject: String
    public var initialBody: String
    public var suggestions: [MailSuggestion]
    public var invalidAddress: Bool
    public var sendPhase: MailSendPhase
    public var sendFailure: FailureKind?
    public var sendRefusal: MailRefusal?
    public var sentFrom: String?
    public var discardFailed: Bool
    public var bccRecipients: [MailRecipient]
    public var attachments: [MailComposeAttachment]
    public var savePhase: MailDraftSavePhase
    public var saveFailure: FailureKind?
    public var saveRefusal: MailRefusal?
    public var seenIn: [String]

    public init(
        phase: MailComposePhase = .loading,
        refusal: MailRefusal? = nil,
        senders: [MailSender] = [],
        senderId: String? = nil,
        toRecipients: [MailRecipient] = [],
        ccRecipients: [MailRecipient] = [],
        initialSubject: String = "",
        initialBody: String = "",
        suggestions: [MailSuggestion] = [],
        invalidAddress: Bool = false,
        sendPhase: MailSendPhase = .idle,
        sendFailure: FailureKind? = nil,
        sendRefusal: MailRefusal? = nil,
        sentFrom: String? = nil,
        discardFailed: Bool = false,
        bccRecipients: [MailRecipient] = [],
        attachments: [MailComposeAttachment] = [],
        savePhase: MailDraftSavePhase = .idle,
        saveFailure: FailureKind? = nil,
        saveRefusal: MailRefusal? = nil,
        seenIn: [String] = []
    ) {
        self.phase = phase
        self.refusal = refusal
        self.senders = senders
        self.senderId = senderId
        self.toRecipients = toRecipients
        self.ccRecipients = ccRecipients
        self.initialSubject = initialSubject
        self.initialBody = initialBody
        self.suggestions = suggestions
        self.invalidAddress = invalidAddress
        self.sendPhase = sendPhase
        self.sendFailure = sendFailure
        self.sendRefusal = sendRefusal
        self.sentFrom = sentFrom
        self.discardFailed = discardFailed
        self.bccRecipients = bccRecipients
        self.attachments = attachments
        self.savePhase = savePhase
        self.saveFailure = saveFailure
        self.saveRefusal = saveRefusal
        self.seenIn = seenIn
    }
}

public enum MailComposeAction: Equatable, Sendable {

    case retry
    case searchContacts(String)
    case addRecipient(name: String, address: String, field: MailRecipientField = .primary)
    /// A typed address; text that is no address raises `invalidAddress`.
    case addAddress(String, field: MailRecipientField = .primary)
    /// Without a field the address leaves the recipients and the copies, not the blind copies.
    case removeRecipient(address: String, field: MailRecipientField? = nil)
    case selectSender(mailboxId: String)
    case send(subject: String, body: String)
    /// Attaches the files one after the other. The server keeps them with the draft, so a message without one is saved
    /// first, with the subject and the body as they are now.
    case attachFiles([MailComposeFile], subject: String, body: String)
    case removeAttachment(id: String)
    /// Saves the message as a draft that stays when the screen is left; `close` leaves once it is saved.
    case saveDraft(subject: String, body: String, close: Bool)
    /// Deletes the draft, also one that was there before, and leaves.
    case discard
    /// Leaves; a draft that was made only for this message is discarded first.
    case cancel
}

public enum MailComposeEffect: Equatable, Sendable {

    case close
}

public typealias MailComposeScreenModel = ScreenModel<MailComposeState, MailComposeAction, MailComposeEffect>

/// Compose screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedMailComposeScreenModel =
    ScriptedScreenModel<MailComposeState, MailComposeAction, MailComposeEffect>
