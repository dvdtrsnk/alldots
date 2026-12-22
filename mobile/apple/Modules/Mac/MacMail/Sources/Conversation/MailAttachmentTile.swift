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

/// The type of a file on a small tile in the colour people know it by.
struct MailFileBadge: View {

    // MARK: - Dependencies
    let filename: String
    var size: CGFloat = 32

    // MARK: - Body
    var body: some View {
        Text(verbatim: type)
            .font(.system(size: size * 0.28, weight: .bold))
            .minimumScaleFactor(0.7)
            .lineLimit(1)
            .foregroundStyle(.white)
            .padding(.horizontal, 2)
            .frame(width: size, height: size)
            .background(color.gradient, in: .rect(cornerRadius: size * 0.2))
            .accessibilityHidden(true)
    }

    private var type: String { MailFormatting.fileExtension(filename) }

    private var color: Color {
        switch type {
        case "PDF": .red
        case "PNG", "JPG", "JPEG", "HEIC", "GIF", "WEBP": .teal
        case "XLS", "XLSX", "CSV", "NUMB": .green
        case "DOC", "DOCX", "PAGE", "TXT", "MD", "RTF": .blue
        case "PPT", "PPTX", "KEY": .orange
        case "M4A", "MP3", "WAV", "MP4", "MOV": .purple
        default: .gray
        }
    }
}
