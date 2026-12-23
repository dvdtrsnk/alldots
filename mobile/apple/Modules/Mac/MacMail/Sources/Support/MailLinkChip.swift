import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The words of a chain: what a value is, where it comes from and when the link ends.
enum MailLinkTexts {

    static func title(_ link: MailLinkInfo) -> String {
        switch link.type {
        case .inherited: mailText("mail.link.inherited.title")
        case .broken: mailText("mail.link.broken.title")
        case .derived: mailText("mail.link.derived.title")
        }
    }

    static func text(_ link: MailLinkInfo) -> String {
        let source = link.sourceTitles.first ?? mailText("mail.link.unknownSource")
        return switch link.type {
        case .derived: mailText("mail.link.derived.text")
        case .inherited: mailText("mail.link.inherited.text", source)
        case .broken: mailText(link.brokenByAgent ? "mail.link.broken.semp" : "mail.link.broken.user", source)
        }
    }

    static func symbol(_ link: MailLinkInfo) -> String {
        switch link.type {
        case .inherited: "link"
        case .broken: "personalhotspot.slash"
        case .derived: "arrow.turn.down.right"
        }
    }
}

/// A value of a thread, a file or a task as a capsule. A value that follows another item shows its chain, and a click
/// says where the value comes from.
struct MailLinkChip: View {

    // MARK: - Dependencies
    let text: String
    let link: MailLinkInfo?
    @State private var isOpen = false

    // MARK: - Body
    var body: some View {
        if let link {
            Button { isOpen = true } label: { label(link) }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(verbatim: "\(text), \(MailLinkTexts.title(link))"))
                .macPopover(isPresented: $isOpen, width: 290) { explanation(link) }
        } else {
            label(nil)
        }
    }

    private func label(_ link: MailLinkInfo?) -> some View {
        let isFollowing = link?.type == .inherited
        return HStack(spacing: 4) {
            if let link { Image(systemName: MailLinkTexts.symbol(link)).font(.system(size: 9, weight: .semibold)) }
            Text(verbatim: text).font(MacTypography.caption.weight(.medium)).lineLimit(1)
        }
        .foregroundStyle(isFollowing ? Theme.Colors.appAccent : Theme.Colors.secondaryText)
        .padding(.horizontal, 8)
        .frame(height: 20)
        .background((isFollowing ? Theme.Colors.appAccent : Color.secondary).opacity(0.12), in: .capsule)
        .contentShape(.capsule)
        .help(text)
    }

    private func explanation(_ link: MailLinkInfo) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: MailLinkTexts.title(link)).font(MacTypography.bodyStrong)
            Text(verbatim: MailLinkTexts.text(link))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(MacMetrics.Spacing.medium)
    }
}
