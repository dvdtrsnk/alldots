import CoreKit
import DesignSystem
import SwiftUI

/// One conversation of a project's mail: the sender, the time, the subject, two lines of the text and, below them, the
/// subproject it comes from and who added it.
struct ProjectMailRow: View {

    // MARK: - Dependencies
    let thread: ProjectMailThreadItem
    let open: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: open) {
            HStack(alignment: .top, spacing: Theme.Spacing.small + 2) {
                MailAvatar(name: thread.senderName, address: thread.senderAddress)
                VStack(alignment: .leading, spacing: 2) {
                    header
                    subject
                    if let preview = thread.preview, !preview.isEmpty {
                        Text(verbatim: preview)
                            .font(.subheadline)
                            .foregroundStyle(Theme.Colors.secondaryText)
                            .lineLimit(2)
                    }
                    if let project = thread.subprojectName {
                        SubprojectChip(name: project, tint: Theme.Colors.accent)
                            .accessibilityIdentifier(MailIdentifiers.subprojectChipPrefix + thread.id)
                    }
                    if let name = thread.addedByName {
                        Text(verbatim: ProjectMailText.addedBy([name]))
                            .font(.footnote)
                            .foregroundStyle(Theme.Colors.secondaryText)
                    }
                }
            }
            .foregroundStyle(.primary)
            .contentShape(Rectangle())
        }
        .listRowButton()
    }
}

// MARK: - Subviews
private extension ProjectMailRow {

    var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(verbatim: thread.senderName.isEmpty ? thread.senderAddress : thread.senderName)
                .font(.body.weight(.medium))
                .lineLimit(1)
            Spacer(minLength: 0)
            if thread.messageCount > 1 {
                Text(verbatim: String(thread.messageCount)).font(.footnote).foregroundStyle(.tertiary)
            }
            Text(verbatim: MailFormatting.listTime(thread.lastMessageAt))
                .font(.footnote)
                .foregroundStyle(Theme.Colors.secondaryText)
        }
    }

    var subject: some View {
        HStack(spacing: 6) {
            Text(verbatim: thread.subject).font(.subheadline).lineLimit(1)
            if thread.hasAttachment {
                Image(systemName: "paperclip").font(.caption).foregroundStyle(.tertiary)
            }
        }
    }
}
