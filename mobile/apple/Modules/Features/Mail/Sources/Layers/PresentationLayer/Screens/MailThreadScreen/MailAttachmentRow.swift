import CoreKit
import DesignSystem
import SwiftUI

/// A file of a message: the type, the name, the size and the project it is stored under, with Save to Files while it
/// has no Files item and Open once it has one. A save in progress shows its progress, a failed one says why and can be
/// asked for again. On a linked thread the copy into the space has a line of its own under them.
struct MailAttachmentRow: View {

    // MARK: - Dependencies
    let file: MailAttachmentItem
    /// The linked projects the file can be copied into.
    let copyTargets: [MailSpaceProjectView]
    /// Nil for a person who may not save the file to Files.
    let save: (() -> Void)?
    let copy: (MailSpaceProjectRef) -> Void
    let open: (MailThreadTarget) -> Void
    /// Whether the chip with the file's project is shown.
    var showsProject = true
    /// Shows the file in the system's preview when its name is tapped.
    var preview: (() -> Void)?

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small / 2) {
            HStack(spacing: Theme.Spacing.small + 4) {
                Text(verbatim: MailFormatting.fileExtension(file.filename))
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
                    .background(Color.red.opacity(0.85), in: RoundedRectangle(cornerRadius: 8))
                if let preview {
                    Button(action: preview) { description.contentShape(Rectangle()) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier(MailIdentifiers.attachmentPreviewPrefix + file.attachmentId)
                } else {
                    description
                }
                Spacer(minLength: 0)
                action
            }
            if file.savePhase == .failed {
                Text(verbatim: MailContentUnavailable.message(for: file.saveFailure, unavailable: file.saveUnavailable))
                    .font(.caption)
                    .foregroundStyle(Theme.Colors.destructive)
                    .accessibilityIdentifier(MailIdentifiers.attachmentFailurePrefix + file.attachmentId)
            }
            ForEach(copyTargets, id: \.project) { target in
                MailAttachmentCopyRow(
                    file: file,
                    target: target,
                    copy: { copy(target.project) },
                    open: { open(.inSpace($0)) }
                )
            }
        }
        .padding(Theme.Spacing.small)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .contain)
    }
}

// MARK: - Subviews
private extension MailAttachmentRow {

    var description: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: file.filename).font(.subheadline.weight(.medium)).lineLimit(1)
            HStack(spacing: 6) {
                Text(verbatim: MailFormatting.fileSize(file.byteSize)).font(.caption)
                    .foregroundStyle(Theme.Colors.secondaryText)
                if showsProject { MailLinkChip(text: projectText, link: file.project.link) }
            }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder var action: some View {
        if let fileItemId = file.fileItemId {
            VStack(alignment: .trailing, spacing: 2) {
                Button { open(.file(fileItemId: fileItemId)) } label: { Text("mail.attachment.open", bundle: .module) }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .accessibilityIdentifier(MailIdentifiers.attachmentOpenPrefix + file.attachmentId)
                if file.savePhase == .saved {
                    Label { Text("mail.attachment.saved", bundle: .module) } icon: { Image(systemName: "checkmark") }
                        .font(.caption2)
                        .foregroundStyle(Theme.Colors.secondaryText)
                }
            }
        } else if file.savePhase == .saving {
            HStack(spacing: Theme.Spacing.small / 2) {
                Text("mail.attachment.saving", bundle: .module).font(.caption)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(MailIdentifiers.attachmentSavingPrefix + file.attachmentId)
        } else if let save {
            Button(action: save) {
                Label { Text("mail.attachment.save", bundle: .module) } icon: {
                    Image(systemName: "square.and.arrow.down")
                }
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .accessibilityIdentifier(MailIdentifiers.attachmentSavePrefix + file.attachmentId)
        }
    }

    var projectText: String {
        file.project.text ?? String(localized: "mail.thread.noProject", bundle: .module)
    }
}
