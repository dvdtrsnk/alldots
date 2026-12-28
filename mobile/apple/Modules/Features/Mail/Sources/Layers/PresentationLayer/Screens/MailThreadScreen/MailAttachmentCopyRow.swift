import CoreKit
import DesignSystem
import SwiftUI

/// The copy of a message's file in one project its thread is linked to, under what the row says of its save into Files:
/// Copy to the space, the copy in progress, and Open in the space once it is there. A failed copy says why and can be
/// asked for again.
struct MailAttachmentCopyRow: View {

    // MARK: - Dependencies
    let file: MailAttachmentItem
    let target: MailSpaceProjectView
    let copy: () -> Void
    let open: (MailSpaceItem) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small / 2) {
            HStack(spacing: Theme.Spacing.small) {
                Spacer(minLength: 0)
                action
            }
            if spaceCopy.phase == .failed, let failure = spaceCopy.failure {
                Text(verbatim: failure.message)
                    .font(.caption)
                    .foregroundStyle(Theme.Colors.destructive)
                    .accessibilityIdentifier(identifier(MailIdentifiers.attachmentCopyFailurePrefix))
            }
        }
    }
}

// MARK: - Subviews
private extension MailAttachmentCopyRow {

    var spaceCopy: MailAttachmentCopy { file.spaceCopies[target.project] ?? MailAttachmentCopy() }

    func named(_ key: String.LocalizationValue) -> String {
        String(format: String(localized: key, bundle: .module), locale: .current, target.title)
    }

    func identifier(_ prefix: String) -> String {
        prefix + file.attachmentId + "." + target.project.projectId
    }

    @ViewBuilder var action: some View {
        if let item = spaceCopy.item {
            Label { Text(verbatim: named("mail.space.copy.done")) } icon: { Image(systemName: "checkmark") }
                .font(.caption2)
                .foregroundStyle(Theme.Colors.secondaryText)
            Button { open(item) } label: { Text("mail.space.item.open", bundle: .module) }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .accessibilityIdentifier(identifier(MailIdentifiers.attachmentCopyOpenPrefix))
        } else if spaceCopy.phase == .saving {
            Text(verbatim: named("mail.space.copy.running"))
                .font(.caption)
                .accessibilityIdentifier(identifier(MailIdentifiers.attachmentCopyingPrefix))
        } else {
            Button(action: copy) {
                Label { Text(verbatim: named("mail.space.copy")) } icon: { Image(systemName: "person.2.fill") }
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .accessibilityIdentifier(identifier(MailIdentifiers.attachmentCopyPrefix))
        }
    }
}
