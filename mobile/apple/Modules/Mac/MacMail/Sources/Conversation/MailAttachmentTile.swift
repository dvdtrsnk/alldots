import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A file of a message: the type, the name, the size and the project it is stored under, with Save to Files while it
/// has no Files item and Open once it has one. A failed save says why and can be asked for again.
struct MailAttachmentTile: View {

    // MARK: - Dependencies
    let file: MailAttachmentItem
    let save: () -> Void
    let open: (String) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 9) {
                MailFileBadge(filename: file.filename)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: file.filename)
                        .font(MacTypography.bodyStrong)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .help(file.filename)
                    HStack(spacing: 6) {
                        Text(verbatim: MailFormatting.fileSize(file.byteSize))
                            .font(MacTypography.caption)
                            .foregroundStyle(.secondary)
                            .fixedSize()
                        MailLinkChip(
                            text: file.project.text ?? mailText("mail.thread.noProject"), link: file.project.link
                        )
                    }
                }
                Spacer(minLength: 0)
                action
            }
            if file.savePhase == .failed {
                Text(verbatim: MailContentUnavailable.message(for: file.saveFailure, unavailable: file.saveUnavailable))
                    .font(MacTypography.caption)
                    .foregroundStyle(Theme.Colors.destructive)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(MacMailIdentifiers.attachmentFailurePrefix + file.id)
            }
        }
        .padding(8)
        .background(Color.primary.opacity(0.045), in: .rect(cornerRadius: MacMetrics.Radius.medium))
        .contentShape(.rect)
        .onTapGesture(count: 2) { file.fileItemId.map(open) }
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var action: some View {
        if let fileItemId = file.fileItemId {
            Button { open(fileItemId) } label: { Text("mail.attachment.open", bundle: .module) }
                .controlSize(.small)
                .accessibilityIdentifier(MacMailIdentifiers.attachmentOpenPrefix + file.id)
        } else if file.savePhase == .saving {
            Text("mail.attachment.saving", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier(MacMailIdentifiers.attachmentSavingPrefix + file.id)
        } else {
            Button(action: save) { Image(systemName: "square.and.arrow.down") }
                .buttonStyle(.macIcon)
                .macHelp(Text("mail.attachment.save", bundle: .module))
                .accessibilityIdentifier(MacMailIdentifiers.attachmentSavePrefix + file.id)
        }
    }
}
