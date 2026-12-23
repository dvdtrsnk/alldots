import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The name of a field in front of it, in one column for all of them.
struct MailComposeLabel<Content: View>: View {

    // MARK: - Dependencies
    private let title: LocalizedStringKey
    private let content: Content

    // MARK: - Init
    init(_ title: LocalizedStringKey, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(title, bundle: .module)
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
                .frame(width: 62, alignment: .leading)
            content
        }
        .frame(minHeight: 34)
    }
}

/// One line about the message: it is being saved or sent, it is, or why it is not.
struct MailComposeStatus: View {

    let state: MailComposeState
    /// Whether something the person attached could not be read.
    let missesFile: Bool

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
        return missesFile ? mailText("mail.compose.file.unreadable") : nil
    }

    private var progress: LocalizedStringKey? {
        if state.sendPhase == .sending { return "mail.draft.sending" }
        if state.attachments.contains(where: { $0.phase == .uploading }) { return "mail.compose.file.uploading" }
        return switch state.savePhase {
        case .saving: "mail.attachment.saving"
        case .saved: "mail.compose.saved"
        case .idle, .failed: nil
        }
    }
}

/// A file of the message with its progress and the button that takes it off.
struct MailComposeFileTile: View {

    let file: MailComposeAttachment
    let remove: () -> Void

    var body: some View {
        HStack(spacing: 7) {
            MailFileBadge(filename: file.filename, size: 24).opacity(file.phase == .uploading ? 0.5 : 1)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: file.filename)
                    .font(MacTypography.caption.weight(.medium))
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .frame(maxWidth: 180, alignment: .leading)
                    .fixedSize()
                Text(verbatim: detail)
                    .font(.system(size: 10.5))
                    .foregroundStyle(file.phase == .failed ? Theme.Colors.destructive : Theme.Colors.secondaryText)
                    .lineLimit(1)
            }
            if file.phase == .uploading { ProgressView().controlSize(.mini) }
            Button(action: remove) { Image(systemName: "xmark").font(.system(size: 8, weight: .bold)) }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .macHelp(Text(verbatim: mailText("mail.compose.to.remove", file.filename)))
        }
        .padding(.leading, 6)
        .padding(.trailing, 9)
        .frame(height: 36)
        .background(Color.primary.opacity(0.05), in: .rect(cornerRadius: MacMetrics.Radius.medium))
        .help(detail)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacMailIdentifiers.composeFilePrefix + file.filename)
    }

    private var detail: String {
        file.phase == .failed
            ? file.failure.draftMessage(refusal: file.refusal)
            : MailFormatting.fileSize(file.byteSize)
    }
}
