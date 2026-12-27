import CoreKit
import Foundation

/// The sentences of the mail of a shared project that are made from names.
enum ProjectMailText {

    static func addedBy(_ names: [String], bundle: Bundle = .module) -> String {
        String(
            format: String(localized: "projectMail.addedBy %@", bundle: bundle),
            locale: .current,
            names.formatted(.list(type: .and))
        )
    }

    static func takeOutTitle(_ question: ProjectMailTakeOut, bundle: Bundle = .module) -> String {
        String(
            format: String(localized: "projectMail.takeOut.title %@", bundle: bundle),
            locale: .current,
            question.projectName
        )
    }

    /// What taking the conversation out does, and, when somebody else added it, that the person may not have it.
    static func takeOutMessage(_ question: ProjectMailTakeOut, bundle: Bundle = .module) -> String {
        var sentences = [String(localized: "projectMail.takeOut.message", bundle: bundle)]
        if question.others {
            sentences.append(String(localized: "projectMail.takeOut.message.others", bundle: bundle))
        }
        return sentences.joined(separator: " ")
    }

    /// Why a message has no text in the project, case by case, so that a new reason fails the build here.
    static func missing(_ reason: ProjectMailMissing, bundle: Bundle = .module) -> String {
        switch reason {
        case .pending: String(localized: "projectMail.missing.pending", bundle: bundle)
        case .mailboxUnavailable, .reauthorizationRequired:
            String(localized: "projectMail.missing.mailbox", bundle: bundle)
        case .messageNotFound: String(localized: "projectMail.missing.notFound", bundle: bundle)
        case .providerUnreachable: String(localized: "projectMail.missing.unreachable", bundle: bundle)
        case .attachmentTooLarge: String(localized: "projectMail.missing.tooLarge", bundle: bundle)
        }
    }

    /// The line over an answer that the members of `projects` will read too; nil when nobody else will.
    static func seenIn(_ projects: [String], bundle: Bundle = .module) -> String? {
        guard !projects.isEmpty else { return nil }
        let format = projects.count == 1
            ? String(localized: "compose.seenIn %@", bundle: bundle)
            : String(localized: "compose.seenIn.several %@", bundle: bundle)
        return String(format: format, locale: .current, projects.formatted(.list(type: .and)))
    }
}
