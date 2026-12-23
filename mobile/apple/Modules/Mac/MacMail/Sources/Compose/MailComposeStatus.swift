import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// One line about the message: it is being saved or sent, it is, or why it is not.
struct MailComposeStatus: View {

    let state: MailComposeState
    /// Whether files are being read to be attached.
    let isReading: Bool
    /// Why something the person attached last is missing.
    let fileProblem: MailFileProblem?

    var body: some View {
        Group {
            if state.sendPhase == .sent {
                Label { Text(verbatim: mailText("mail.compose.sent", state.sentFrom ?? "")) } icon: {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                }
            } else if let failure {
                Text(verbatim: failure).foregroundStyle(Theme.Colors.destructive).help(failure)
            } else if let progress {
                Text(progress, bundle: .module).foregroundStyle(.secondary)
            }
        }
        .font(MacTypography.caption)
        .lineLimit(2)
    }

    private var failure: String? {
        if state.sendPhase == .failed { return state.sendFailure.sendMessage(refusal: state.sendRefusal) }
        if state.savePhase == .failed { return state.saveRefusal?.message ?? mailText("mail.compose.saveFailed") }
        if state.discardFailed { return mailText("mail.compose.discardFailed") }
        if state.invalidAddress { return mailText("mail.compose.to.invalid") }
        if state.attachments.contains(where: { $0.phase == .failed }) { return mailText("mail.compose.file.failed") }
        return switch fileProblem {
        case .unreadable: mailText("mail.compose.file.unreadable")
        case .tooLarge: mailText("mail.compose.file.tooLarge", limit)
        case nil: nil
        }
    }

    private var limit: String {
        Int64(MailComposeFile.maximumTotalByteSize).formatted(.byteCount(style: .memory))
    }

    private var progress: LocalizedStringKey? {
        if state.sendPhase == .sending { return "mail.draft.sending" }
        if isReading || state.attachments.contains(where: { $0.phase == .uploading }) {
            return "mail.compose.file.uploading"
        }
        return switch state.savePhase {
        case .saving: "mail.attachment.saving"
        case .saved: "mail.compose.saved"
        case .idle, .failed: nil
        }
    }
}
