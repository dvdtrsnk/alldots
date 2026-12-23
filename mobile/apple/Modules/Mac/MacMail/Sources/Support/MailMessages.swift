import CoreKit
import Foundation
import MacKit

// MARK: - Refusals
extension MailRefusal {

    /// The localized text that says why the server refused the draft, the send or the thread action.
    var message: String {
        switch self {
        case .draftsFolderMissing: String(localized: "mail.refusal.draftsFolderMissing", bundle: .module)
        case .sentFolderMissing: String(localized: "mail.refusal.sentFolderMissing", bundle: .module)
        case .archiveFolderMissing: String(localized: "mail.refusal.archiveFolderMissing", bundle: .module)
        case .trashFolderMissing: String(localized: "mail.refusal.trashFolderMissing", bundle: .module)
        case .inboxFolderMissing: String(localized: "mail.refusal.inboxFolderMissing", bundle: .module)
        case .reauthorizationRequired: String(localized: "mail.refusal.reauthorizationRequired", bundle: .module)
        case .mailDisabled: String(localized: "mail.refusal.mailDisabled", bundle: .module)
        case .recipientRejected: String(localized: "mail.refusal.recipientRejected", bundle: .module)
        case .loginRejected: String(localized: "mail.refusal.loginRejected", bundle: .module)
        case .serverUnreachable: String(localized: "mail.refusal.serverUnreachable", bundle: .module)
        case .attachmentTooLarge: String(localized: "mail.refusal.attachmentTooLarge", bundle: .module)
        case .draftAlreadySent: String(localized: "mail.refusal.draftAlreadySent", bundle: .module)
        case .draftNotEditable: String(localized: "mail.refusal.draftNotEditable", bundle: .module)
        case .noReceivedMessage: String(localized: "mail.refusal.noReceivedMessage", bundle: .module)
        case .moveSourceUnverified: String(localized: "mail.refusal.moveSourceUnverified", bundle: .module)
        case .alreadyTrashed: String(localized: "mail.refusal.alreadyTrashed", bundle: .module)
        case .notArchivedOrTrashed: String(localized: "mail.refusal.notArchivedOrTrashed", bundle: .module)
        }
    }

    /// The text of a thread action's alert: the refusal's when the server named one, else the generic one.
    static func actionMessage(for refusal: MailRefusal?) -> String {
        refusal?.message ?? String(localized: "mail.failure.message", bundle: .module)
    }
}

// MARK: - Provider
extension MailContentUnavailable {

    /// The localized text that says why the body or the attachment could not be fetched from the mail provider.
    var message: String {
        switch self {
        case .reauthorizationRequired: String(localized: "mail.content.reauthorizationRequired", bundle: .module)
        case .providerUnreachable: String(localized: "mail.content.providerUnreachable", bundle: .module)
        case .messageNotFound: String(localized: "mail.content.messageNotFound", bundle: .module)
        case .mailboxUnavailable: String(localized: "mail.content.mailboxUnavailable", bundle: .module)
        case .attachmentTooLarge: String(localized: "mail.content.attachmentTooLarge", bundle: .module)
        case .rateLimited: String(localized: "mail.content.rateLimited", bundle: .module)
        }
    }

    /// The text of a body or a save that failed: the reason the server named, else the failure's.
    static func message(for failure: FailureKind?, unavailable: MailContentUnavailable?) -> String {
        unavailable?.message ?? failure.macMessage
    }
}

// MARK: - Sending
extension FailureKind? {

    /// The localized message for a message that was not sent or not saved: the server refused it, or could not be
    /// reached; a `refusal` the server named is said instead.
    func sendMessage(refusal: MailRefusal?) -> String {
        if let refusal { return refusal.message }
        return switch self {
        case .rejected: String(localized: "mail.send.rejected", bundle: .module)
        case .unavailable: String(localized: "mail.send.unavailable", bundle: .module)
        case .invalidData, .unauthorized, .notFound, nil: String(localized: "mail.send.failed", bundle: .module)
        }
    }

    /// The same for a file that was not attached or a draft that was not saved.
    func draftMessage(refusal: MailRefusal?) -> String {
        refusal?.message ?? macMessage
    }
}
