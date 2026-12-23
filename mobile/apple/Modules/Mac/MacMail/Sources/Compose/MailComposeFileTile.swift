import CoreKit
import DesignSystem
import MacKit
import SwiftUI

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
