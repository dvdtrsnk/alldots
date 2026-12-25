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
                Text(verbatim: target.title).font(.caption2).foregroundStyle(Theme.Colors.secondaryText).lineLimit(1)
                action
            }
            if spaceCopy.phase == .failed, let failure = spaceCopy.failure {
                Text(verbatim: failure.message)
                    .font(.caption)
                    .foregroundStyle(Theme.Colors.destructive)
                    .accessibilityIdentifier(MailIdentifiers.attachmentCopyFailurePrefix + file.attachmentId)
            }
        }
    }
}

// MARK: - Subviews
private extension MailAttachmentCopyRow {

    var spaceCopy: MailAttachmentCopy { file.spaceCopies[target.project] ?? MailAttachmentCopy() }

    @ViewBuilder var action: some View {
        if let item = spaceCopy.item {
            Label { Text("mail.space.copy.done", bundle: .module) } icon: { Image(systemName: "checkmark") }
                .font(.caption2)
                .foregroundStyle(Theme.Colors.secondaryText)
            Button { open(item) } label: { Text("mail.space.item.open", bundle: .module) }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .accessibilityIdentifier(MailIdentifiers.attachmentCopyOpenPrefix + file.attachmentId)
        } else if spaceCopy.phase == .saving {
            Text("mail.space.copy.running", bundle: .module)
                .font(.caption)
                .accessibilityIdentifier(MailIdentifiers.attachmentCopyingPrefix + file.attachmentId)
        } else {
            Button(action: copy) {
                Label { Text("mail.space.copy", bundle: .module) } icon: { Image(systemName: "person.2") }
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .accessibilityIdentifier(MailIdentifiers.attachmentCopyPrefix + file.attachmentId)
        }
    }
}
