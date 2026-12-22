import Foundation

/// An unsent draft: `threadId` is the thread it answers, if any, `bySemp` says an agent wrote it. `preview` is the
/// beginning of its text without the quote.
public struct MailDraftItem: Equatable, Sendable, Identifiable {

    public let id: String
    public let mailboxId: String
    public let threadId: String?
    public let subject: String
    public let recipients: [String]
    public let preview: String
    public let updatedAt: String
    public let hasAttachment: Bool
    public let bySemp: Bool

    public init(
        id: String,
        mailboxId: String,
        threadId: String? = nil,
        subject: String,
        recipients: [String] = [],
        preview: String = "",
        updatedAt: String = "",
        hasAttachment: Bool = false,
        bySemp: Bool = false
    ) {
        self.id = id
        self.mailboxId = mailboxId
        self.threadId = threadId
        self.subject = subject
        self.recipients = recipients
        self.preview = preview
        self.updatedAt = updatedAt
        self.hasAttachment = hasAttachment
        self.bySemp = bySemp
    }
}

public enum MailDraftsPhase: Equatable, Sendable {

    case loading
    case content
    case failure(FailureKind?)
}

/// The unsent drafts, the one written last first. `actionFailed` says a refresh or a discard did not go through.
public struct MailDraftsState: Equatable, Sendable {

    public var phase: MailDraftsPhase
    public var drafts: [MailDraftItem]
    public var actionFailed: Bool

    public init(phase: MailDraftsPhase = .loading, drafts: [MailDraftItem] = [], actionFailed: Bool = false) {
        self.phase = phase
        self.drafts = drafts
        self.actionFailed = actionFailed
    }
}

public enum MailDraftsAction: Equatable, Sendable {

    case retry
    case refresh
    /// Deletes a draft for good; the server cannot bring one back that can be written.
    case discard(draftId: String)
    case dismissFailure
}

public typealias MailDraftsScreenModel = ScreenModel<MailDraftsState, MailDraftsAction, Never>

/// Drafts screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedMailDraftsScreenModel = ScriptedScreenModel<MailDraftsState, MailDraftsAction, Never>
