import CoreKit
import DesignSystem
import SwiftUI

/// The shared projects of the thread, as capsules beside the thread's own project: one for each project the thread is
/// linked to, with a menu that opens the project or takes the conversation out of it, one that adds the suggested
/// project, and one that offers the choice to a person who may edit a shared project.
struct MailSpaceLinkChip: View {

    // MARK: - Dependencies
    let state: MailThreadSpaceState
    let send: (MailThreadAction) -> Void

    // MARK: - Body
    var body: some View {
        ForEach(state.links, id: \.project) { link in
            MailSpaceLinkedChip(link: link, isWriting: state.writingLink, send: send)
        }
        if let suggested = state.suggested {
            suggestion(suggested)
        }
        if state.canLink {
            Button { send(.space(.openPicker)) } label: {
                MailSpaceCapsule(isDimmed: state.writingLink) {
                    Image(systemName: "plus").font(.caption2)
                    Text("mail.space.link", bundle: .module)
                }
            }
            .buttonStyle(.plain)
            .disabled(state.writingLink)
            .accessibilityIdentifier(MailIdentifiers.spaceLinkAdd)
        }
    }
}

// MARK: - Subviews
private extension MailSpaceLinkChip {

    func suggestion(_ suggested: MailSpaceProjectView) -> some View {
        let project = suggested.project
        let format = String(localized: "mail.space.suggested", bundle: .module)
        return Button { send(.space(.link(spaceId: project.spaceId, projectId: project.projectId))) } label: {
            MailSpaceCapsule(isDimmed: state.writingLink, isDashed: true) {
                Image(systemName: "person.2.badge.plus").font(.caption2)
                Text(verbatim: String(format: format, locale: .current, suggested.title))
            }
        }
        .buttonStyle(.plain)
        .disabled(state.writingLink)
        .accessibilityIdentifier(MailIdentifiers.spaceSuggested)
    }
}

/// The chip of one project the thread is linked to. Taking the conversation out asks first.
private struct MailSpaceLinkedChip: View {

    // MARK: - Dependencies
    let link: MailSpaceProjectView
    let isWriting: Bool
    let send: (MailThreadAction) -> Void

    // MARK: - State
    @State private var asksToTakeOut = false

    // MARK: - Body
    var body: some View {
        Menu {
            if let item = link.item {
                Button { send(.open(.inSpace(item))) } label: {
                    Label { Text("mail.space.open", bundle: .module) } icon: { Image(systemName: "arrow.up.forward") }
                }
                .accessibilityIdentifier(MailIdentifiers.spaceLinkOpen)
            }
            Button(role: .destructive) { asksToTakeOut = true } label: {
                Label { Text("mail.space.remove", bundle: .module) } icon: { Image(systemName: "xmark") }
            }
            .accessibilityIdentifier(MailIdentifiers.spaceLinkRemove)
        } label: {
            MailSpaceCapsule(isDimmed: isWriting) {
                if link.phase == .unavailable {
                    Image(systemName: "exclamationmark.triangle").font(.caption2).accessibilityHidden(true)
                }
                Text(verbatim: link.title).accessibilityLabel(Text(verbatim: link.accessibilityText))
                if link.isRoot { SharedProjectMark() }
            }
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
        .disabled(isWriting)
        .accessibilityIdentifier(MailIdentifiers.spaceLink + "." + link.project.projectId)
        .alert(Text(verbatim: takeOutTitle), isPresented: $asksToTakeOut) {
            Button(role: .destructive) { send(.space(.unlink(link.project))) } label: {
                Text("mail.space.remove", bundle: .module)
            }
            Button(role: .cancel) {} label: { Text("common.cancel", bundle: .module) }
        } message: {
            Text("projectMail.takeOut.message", bundle: .module)
        }
    }

    private var takeOutTitle: String {
        String(localized: "projectMail.takeOut.title \(link.title)", bundle: .module)
    }
}

/// The capsule of a chip of the row, on one line at every text size; a suggestion has a dashed border and no fill.
private struct MailSpaceCapsule<Content: View>: View {

    // MARK: - Dependencies
    let isDimmed: Bool
    var isDashed = false
    @ViewBuilder let content: Content

    // MARK: - Body
    var body: some View {
        HStack(spacing: 4) { content }
            .font(.caption.weight(.medium))
            .lineLimit(1)
            .foregroundStyle(Theme.Colors.accent)
            .padding(.horizontal, Theme.Spacing.small)
            .padding(.vertical, 4)
            .background(isDashed ? Color.clear : Theme.Colors.accent.opacity(0.12), in: Capsule())
            .overlay {
                if isDashed {
                    Capsule().strokeBorder(Theme.Colors.accent, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
                }
            }
            .opacity(isDimmed ? Theme.Opacity.dimmed : 1)
            .contentShape(Capsule())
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
