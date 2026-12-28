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
    var projects: [MailSpaceProjectView] = []
    var copy: (MailSpaceProjectRef) -> Void = { _ in }
    var openCopy: (MailSpaceItem) -> Void = { _ in }
    /// Set for a file of a project's mail: it opens in Quick Look and is not saved to Files.
    var preview: (() -> Void)?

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
                        if preview == nil {
                            MailLinkChip(
                                text: file.project.text ?? mailText("mail.thread.noProject"), link: file.project.link
                            )
                        }
                    }
                }
                Spacer(minLength: 0)
                if !projects.isEmpty { copyMenu }
                action
            }
            ForEach(projects, id: \.project) { copyLine($0) }
            if file.savePhase == .failed {
                Text(verbatim: MailContentUnavailable.message(for: file.saveFailure, unavailable: file.saveUnavailable))
                    .font(MacTypography.caption)
                    .foregroundStyle(Theme.Colors.destructive)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(MacMailIdentifiers.attachmentFailurePrefix + file.id)
            }
        }
        .padding(8)
        .macCard()
        .contentShape(.rect)
        .onTapGesture(count: 2) {
            if let preview { preview() } else { file.fileItemId.map(open) }
        }
        .accessibilityElement(children: .contain)
    }

    private var copyMenu: some View {
        Menu {
            ForEach(projects, id: \.project) { project in
                Button { copy(project.project) } label: {
                    Text(verbatim: mailText("mail.space.copy", project.title))
                }
                .disabled(spaceCopy(project).item != nil || spaceCopy(project).phase == .saving)
                .accessibilityIdentifier(identifier(MacMailIdentifiers.attachmentCopyPrefix, project))
            }
        } label: { Image(systemName: "person.2") }
            .menuStyle(.button)
            .menuIndicator(.hidden)
            .macButton(.icon)
            .macHelp(Text("mail.space.copy.menu", bundle: .module))
            .accessibilityIdentifier(MacMailIdentifiers.attachmentCopyMenuPrefix + file.id)
    }

    @ViewBuilder private func copyLine(_ project: MailSpaceProjectView) -> some View {
        let copy = spaceCopy(project)
        if let item = copy.item {
            HStack(spacing: 6) {
                Image(systemName: "checkmark")
                Text(verbatim: mailText("mail.space.copy.done", project.title)).lineLimit(1)
                Spacer(minLength: 0)
                Button { openCopy(item) } label: { Text("mail.space.item.open", bundle: .module) }
                    .macButton(.chip())
                    .accessibilityIdentifier(identifier(MacMailIdentifiers.attachmentCopyOpenPrefix, project))
            }
            .font(MacTypography.caption)
            .foregroundStyle(.secondary)
        } else if copy.phase == .saving {
            Text(verbatim: mailText("mail.space.copy.running", project.title))
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier(identifier(MacMailIdentifiers.attachmentCopyingPrefix, project))
        } else if copy.phase == .failed, let failure = copy.failure {
            Text(verbatim: failure.message)
                .font(MacTypography.caption)
                .foregroundStyle(Theme.Colors.destructive)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(identifier(MacMailIdentifiers.attachmentCopyFailurePrefix, project))
        }
    }

    private func spaceCopy(_ project: MailSpaceProjectView) -> MailAttachmentCopy {
        file.spaceCopies[project.project] ?? MailAttachmentCopy()
    }

    private func identifier(_ prefix: String, _ project: MailSpaceProjectView) -> String {
        prefix + file.id + "." + project.project.projectId
    }

    @ViewBuilder private var action: some View {
        if let preview {
            Button(action: preview) { Text("mail.attachment.open", bundle: .module) }
                .macButton(.chip())
                .disabled(file.savePhase == .saving)
                .accessibilityIdentifier(MacMailIdentifiers.attachmentOpenPrefix + file.id)
        } else if let fileItemId = file.fileItemId {
            Button { open(fileItemId) } label: { Text("mail.attachment.open", bundle: .module) }
                .macButton(.chip())
                .accessibilityIdentifier(MacMailIdentifiers.attachmentOpenPrefix + file.id)
        } else if file.savePhase == .saving {
            Text("mail.attachment.saving", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier(MacMailIdentifiers.attachmentSavingPrefix + file.id)
        } else {
            Button(action: save) { Image(systemName: "square.and.arrow.down") }
                .macButton(.icon)
                .macHelp(Text("mail.attachment.save", bundle: .module))
                .accessibilityIdentifier(MacMailIdentifiers.attachmentSavePrefix + file.id)
        }
    }
}
