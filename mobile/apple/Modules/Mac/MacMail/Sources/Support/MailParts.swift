import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The round avatar of a sender: initials on a color that stays the same for the same address.
struct MailAvatar: View {

    // MARK: - Dependencies
    let name: String
    let address: String
    var size: CGFloat = 30

    // MARK: - Body
    var body: some View {
        Text(verbatim: MailFormatting.initials(name: name, address: address))
            .font(.system(size: size * 0.37, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(MailFormatting.avatarColor(address).gradient, in: .circle)
            .accessibilityHidden(true)
    }
}

/// A small label capsule: the account, the sender's relationship and project, or Semp's draft.
struct MailTag: View {

    // MARK: - Style
    enum Style {

        case neutral
        case person
        case draft
    }

    // MARK: - Dependencies
    let text: String
    var symbol: String?
    var style = Style.neutral

    // MARK: - Body
    var body: some View {
        HStack(spacing: 3) {
            if let symbol { Image(systemName: symbol).font(.system(size: 8, weight: .semibold)) }
            Text(verbatim: text).font(.system(size: 10.5, weight: .medium)).lineLimit(1)
        }
        .foregroundStyle(foreground)
        .padding(.horizontal, 6)
        .padding(.vertical, 1.5)
        .background(background, in: .capsule)
        .help(text)
    }

    private var foreground: AnyShapeStyle {
        switch style {
        case .neutral: AnyShapeStyle(Theme.Colors.secondaryText)
        case .person: AnyShapeStyle(Color(light: 0x0F6B76, dark: 0x6FD3DE))
        case .draft: AnyShapeStyle(.background)
        }
    }

    private var background: Color {
        switch style {
        case .neutral: Color.secondary.opacity(0.13)
        case .person: Color.teal.opacity(0.14)
        case .draft: Theme.Colors.brand.opacity(0.85)
        }
    }
}

/// A line over a list or a message that says what went wrong or what the person can decide, with one action.
struct MailNotice: View {

    // MARK: - Dependencies
    let symbol: String
    var tint = Color.orange
    let text: String
    var detail: String?
    var action: Text?
    var actionIdentifier = MacMailIdentifiers.notice
    var perform: () -> Void = {}
    var dismiss: (() -> Void)?

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: MacMetrics.Spacing.small) {
            Image(systemName: symbol).foregroundStyle(tint).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: text).font(MacTypography.caption.weight(.medium))
                if let detail {
                    Text(verbatim: detail).font(MacTypography.caption).foregroundStyle(.secondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let action {
                Button(action: perform) { action }
                    .controlSize(.small)
                    .accessibilityIdentifier(actionIdentifier)
            }
            if let dismiss {
                Button(action: dismiss) { Image(systemName: "xmark").font(.system(size: 9, weight: .bold)) }
                    .buttonStyle(.plain)
                    .foregroundStyle(.secondary)
                    .macHelp(Text("mail.notice.dismiss", bundle: .module))
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(tint.opacity(0.11), in: .rect(cornerRadius: MacMetrics.Radius.medium))
    }
}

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

/// A button with a hairline around it, for the few actions that stand on the page itself.
struct MailOutlineButtonStyle: ButtonStyle {

    @Environment(\.isEnabled)
    private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(MacTypography.body)
            .padding(.horizontal, 10)
            .frame(height: 28)
            .macRow(isSelected: configuration.isPressed)
            .overlay { RoundedRectangle(cornerRadius: MacMetrics.Radius.small).strokeBorder(.separator) }
            .opacity(isEnabled ? 1 : 0.45)
    }
}

// MARK: - Style
extension ButtonStyle where Self == MailOutlineButtonStyle {

    static var mailOutline: MailOutlineButtonStyle { MailOutlineButtonStyle() }
}
