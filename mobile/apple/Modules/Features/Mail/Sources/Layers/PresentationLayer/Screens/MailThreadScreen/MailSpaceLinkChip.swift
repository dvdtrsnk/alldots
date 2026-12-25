import CoreKit
import DesignSystem
import SwiftUI

/// The shared projects of the thread, as capsules beside the thread's own project: one for each project the thread is
/// linked to, with a menu that opens the project or removes the link, one that adds the suggested project, and one that
/// offers the choice to a person who may edit a shared project.
struct MailSpaceLinkChip: View {

    // MARK: - Dependencies
    let state: MailThreadSpaceState
    let send: (MailThreadAction) -> Void

    // MARK: - Body
    var body: some View {
        ForEach(state.links, id: \.project) { link in
            Menu { choices(link) } label: { label(link.title, symbol: symbol(link)) }
                .buttonStyle(.plain)
                .disabled(state.writingLink)
                .accessibilityLabel(Text(verbatim: link.accessibilityText))
                .accessibilityIdentifier(MailIdentifiers.spaceLink)
        }
        if let suggested = state.suggested {
            let project = suggested.project
            Button { send(.space(.link(spaceId: project.spaceId, projectId: project.projectId))) } label: {
                label(suggested.title, symbol: "person.2.badge.plus")
            }
            .buttonStyle(.plain)
            .disabled(state.writingLink)
            .accessibilityIdentifier(MailIdentifiers.spaceLinkSuggestion)
        }
        if state.canLink {
            Button { send(.space(.openPicker)) } label: {
                label(String(localized: "mail.space.link", bundle: .module), symbol: "plus")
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
        Button(role: .destructive) { send(.space(.unlink(link.project))) } label: {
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
