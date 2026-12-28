import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// One thread of the list: the unread dot, the avatar, the sender, the time, the subject, two lines of the text and the
/// tags that say where it is from and what Semp prepared.
struct MailThreadRow: View {

    // MARK: - Dependencies
    let thread: MailThreadItem
    let isSelected: Bool

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: 7) {
            Circle()
                .fill(thread.unread ? Theme.Colors.accent : Color.clear)
                .frame(width: 8, height: 8)
                .padding(.top, 13)
            MailAvatar(name: thread.senderName, address: thread.senderAddress)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 1) {
                header
                subject
                if let preview = thread.preview, !preview.isEmpty {
                    Text(verbatim: preview)
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                tags
            }
        }
        .padding(.leading, 6)
        .padding(.trailing, 10)
        .padding(.vertical, 7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .macRow(isSelected: isSelected, radius: MacMetrics.Radius.medium)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: label))
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
    }
}

// MARK: - Subviews
private extension MailThreadRow {

    var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Text(verbatim: thread.sender)
                .font(MacTypography.body.weight(thread.unread ? .bold : .medium))
                .lineLimit(1)
            if thread.messageCount > 1 {
                Text(verbatim: String(thread.messageCount))
                    .font(MacTypography.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 4)
                    .background(Color.primary.opacity(MacMetrics.Fill.selected), in: .capsule)
            }
            Spacer(minLength: 0)
            Text(verbatim: MailFormatting.listTime(thread.lastMessageAt))
                .font(MacTypography.caption.monospacedDigit())
                .foregroundStyle(.secondary)
                .fixedSize()
        }
    }

    var subject: some View {
        HStack(spacing: 5) {
            Text(verbatim: thread.subject)
                .font(MacTypography.body.weight(thread.unread ? .semibold : .regular))
                .lineLimit(1)
            Spacer(minLength: 0)
            if thread.hasAttachment {
                Image(systemName: "paperclip").font(.system(size: 10.5)).foregroundStyle(.secondary)
            }
            if thread.flagged {
                Image(systemName: "flag.fill").font(.system(size: 10.5)).foregroundStyle(.orange)
            }
        }
    }

    /// The account gives way to the names that say what the thread is about, and these to what Semp prepared where only
    /// their first letters would be left.
    var tags: some View {
        Group {
            if thread.hasSempDraft || person != nil || thread.fromSubproject {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 4) {
                        draftTag
                        aboutTags
                        accountTags
                    }
                    HStack(spacing: 4) {
                        draftTag
                        aboutTags
                    }
                    HStack(spacing: 4) {
                        draftTag
                        HStack(spacing: 4) { aboutTags }
                            .frame(idealWidth: 60, maxWidth: .infinity, alignment: .leading)
                    }
                    draftTag
                }
            } else {
                HStack(spacing: 4) { accountTags }
            }
        }
        .padding(.top, 3)
    }

    @ViewBuilder var draftTag: some View {
        if thread.hasSempDraft {
            MailTag(text: mailText("mail.row.sempDraft"), symbol: "bubble.left", style: .draft).layoutPriority(1)
        }
    }

    @ViewBuilder var aboutTags: some View {
        if let person { MailTag(text: person, style: .person) }
        if thread.fromSubproject, let project = thread.projectName {
            SubprojectChip(name: project, tint: Theme.Colors.appAccent)
                .help(mailText("mail.row.fromSubproject", project))
        }
    }

    @ViewBuilder var accountTags: some View {
        if !thread.fromSubproject {
            ForEach(thread.mailboxNames, id: \.self) { MailTag(text: $0) }
        }
    }

    /// The sender's relationship and the project (or the company) of the thread, as one tag.
    var person: String? {
        MailFormatting.personTag(
            relationship: thread.senderRelationship.map(MailFormatting.relationship),
            project: thread.projectName,
            company: thread.companyName,
            fromSubproject: thread.fromSubproject
        )
    }

    var label: String {
        [
            thread.unread ? mailText("mail.row.unread") : nil,
            thread.sender,
            thread.subject,
            MailFormatting.listTime(thread.lastMessageAt),
            thread.flagged ? mailText("mail.row.flagged") : nil,
            thread.hasAttachment ? mailText("mail.row.attachment") : nil,
            thread.hasSempDraft ? mailText("mail.row.sempDraft") : nil
        ]
        .compactMap(\.self).filter { !$0.isEmpty }.joined(separator: ", ")
    }
}
