import CoreKit
import DesignSystem
import SwiftUI

/// The project of a space the thread is linked to, as a capsule beside the thread's own project. A tap on it opens the
/// project in its space, links the thread to another project or removes the link. A thread without a link has a capsule
/// that offers one, to a person who owns a space.
struct MailSpaceLinkChip: View {

    // MARK: - Dependencies
    let state: MailThreadSpaceState
    let send: (MailThreadAction) -> Void

    // MARK: - Body
    var body: some View {
        if let link = state.link {
            Menu { choices(link) } label: { label(link.title, symbol: symbol(link)) }
                .buttonStyle(.plain)
                .disabled(state.writingLink)
                .accessibilityLabel(Text(verbatim: accessibilityText(link)))
                .accessibilityIdentifier(MailIdentifiers.spaceLink)
        } else if !state.spaces.isEmpty {
            Button { send(.space(.openPicker)) } label: {
                label(String(localized: "mail.space.link", bundle: .module), symbol: "person.2.badge.plus")
            }
            .buttonStyle(.plain)
            .disabled(state.writingLink)
            .accessibilityIdentifier(MailIdentifiers.spaceLinkAdd)
        }
    }
}

// MARK: - Subviews
private extension MailSpaceLinkChip {

    @ViewBuilder
    func choices(_ link: MailSpaceProjectView) -> some View {
        if let item = link.item {
            Button { send(.open(.inSpace(item))) } label: {
                Label { Text("mail.space.open", bundle: .module) } icon: { Image(systemName: "arrow.up.forward") }
            }
            .accessibilityIdentifier(MailIdentifiers.spaceLinkOpen)
        }
        if !state.spaces.isEmpty {
            Button { send(.space(.openPicker)) } label: {
                Label { Text("mail.space.change", bundle: .module) } icon: { Image(systemName: "pencil") }
            }
            .accessibilityIdentifier(MailIdentifiers.spaceLinkChange)
        }
        Button(role: .destructive) { send(.space(.unlink)) } label: {
            Label { Text("mail.space.remove", bundle: .module) } icon: { Image(systemName: "xmark") }
        }
        .accessibilityIdentifier(MailIdentifiers.spaceLinkRemove)
    }

    func label(_ text: String, symbol: String) -> some View {
        HStack(spacing: 4) {
            Image(systemName: symbol).font(.caption2)
            Text(verbatim: text).font(.caption.weight(.medium)).lineLimit(1)
        }
        .foregroundStyle(Theme.Colors.accent)
        .padding(.horizontal, Theme.Spacing.small)
        .padding(.vertical, 4)
        .background(Theme.Colors.accent.opacity(0.12), in: Capsule())
        .opacity(state.writingLink ? Theme.Opacity.dimmed : 1)
        .contentShape(Capsule())
    }

    func symbol(_ link: MailSpaceProjectView) -> String {
        link.phase == .unavailable ? "exclamationmark.triangle" : "person.2"
    }

    func accessibilityText(_ link: MailSpaceProjectView) -> String {
        String(format: String(localized: "mail.space.linked", bundle: .module), locale: .current, link.title)
    }
}

// MARK: - Preview
#Preview {
    VStack {
        MailSpaceLinkChip(state: PreviewMail.linked, send: { _ in })
        MailSpaceLinkChip(state: PreviewMail.linkedToAnUnavailableProject, send: { _ in })
        MailSpaceLinkChip(state: PreviewMail.unlinked, send: { _ in })
    }
    .padding()
}
