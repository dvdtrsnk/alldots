import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The shared projects of a conversation, as chips behind its own: one for each project it is linked to, with a menu
/// that opens the project or takes the conversation out of it, one that offers the suggested project, and the button
/// that opens the choice, for a person who may write to a shared project.
struct MailProjectLinks: View {

    // MARK: - Dependencies
    let state: MailThreadSpaceState
    let send: (MailThreadAction) -> Void
    let takeOut: (MailSpaceProjectView) -> Void
    /// Set while the choice is on screen: a question shown over a closing popover would be dropped.
    @Binding var isPickerOnScreen: Bool
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Body
    var body: some View {
        ForEach(state.links, id: \.project) { link in chip(link) }
        if let suggested = state.suggested { suggestion(suggested) }
        if state.canLink || state.picker != nil { add }
    }
}

// MARK: - Subviews
private extension MailProjectLinks {

    func chip(_ link: MailSpaceProjectView) -> some View {
        Menu {
            if link.usable {
                Button {
                    navigator.follow(.project(id: link.project.projectId, spaceId: link.project.spaceId))
                } label: { Text("mail.space.open", bundle: .module) }
                    .accessibilityIdentifier(identifier(MacMailIdentifiers.spaceLinkOpen, link))
            }
            Button(role: .destructive) { takeOut(link) } label: { Text("mail.space.remove", bundle: .module) }
                .accessibilityIdentifier(identifier(MacMailIdentifiers.spaceLinkRemove, link))
        } label: {
            HStack(spacing: 4) {
                if !link.usable {
                    Image(systemName: "exclamationmark.triangle").font(.system(size: 9, weight: .semibold))
                }
                Text(verbatim: link.title)
                if link.isRoot { SharedProjectMark() }
            }
            .foregroundStyle(Theme.Colors.secondaryText)
            .macChip()
            .contentShape(.capsule)
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .disabled(state.writingLink)
        .help(link.title)
        .accessibilityLabel(Text(verbatim: link.accessibilityText))
        .accessibilityIdentifier(identifier(MacMailIdentifiers.spaceLink, link))
    }

    func suggestion(_ suggested: MailSpaceProjectView) -> some View {
        let title = mailText("mail.space.suggested", suggested.title)
        return Button {
            send(.space(.link(spaceId: suggested.project.spaceId, projectId: suggested.project.projectId)))
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "person.2.badge.plus").font(.system(size: 9, weight: .semibold))
                Text(verbatim: title)
            }
            .font(MacTypography.caption)
            .foregroundStyle(Theme.Colors.secondaryText)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .overlay(Capsule().strokeBorder(.tertiary, style: StrokeStyle(lineWidth: 1, dash: [3, 2])))
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .disabled(state.writingLink)
        .help(title)
        .accessibilityIdentifier(identifier(MacMailIdentifiers.spaceLinkSuggestion, suggested))
    }

    var add: some View {
        Button { send(.space(.openPicker)) } label: {
            Label { Text("mail.space.link", bundle: .module) } icon: { Image(systemName: "plus") }
        }
        .macButton(.chip())
        .disabled(state.writingLink)
        .accessibilityIdentifier(MacMailIdentifiers.spaceLinkAdd)
        .macPopover(isPresented: isPicking, width: 340) {
            if let picker = state.picker {
                MailProjectPicker(picker: picker, links: state.links, isWriting: state.writingLink, send: send)
                    .onAppear { isPickerOnScreen = true }
                    .onDisappear { isPickerOnScreen = false }
            }
        }
    }

    var isPicking: Binding<Bool> {
        Binding(get: { state.picker != nil }, set: { if !$0 && state.picker != nil { send(.space(.closePicker)) } })
    }

    func identifier(_ prefix: String, _ link: MailSpaceProjectView) -> String {
        prefix + "." + link.project.projectId
    }
}

// MARK: - Preview
#Preview("Links and a suggestion") {
    MailFlow {
        MailProjectLinks(
            state: MailThreadSpaceState(
                canLink: true,
                links: [
                    MailSpaceProjectView(
                        project: MailSpaceProjectRef(spaceId: "s1", projectId: "p1"), phase: .ready,
                        projectName: "Cottage", spaceName: "Cottage"
                    ),
                    MailSpaceProjectView(
                        project: MailSpaceProjectRef(spaceId: "s2", projectId: "p2"), phase: .unavailable,
                        usable: false, spaceName: "Choir"
                    )
                ],
                suggested: MailSpaceProjectView(
                    project: MailSpaceProjectRef(spaceId: "s1", projectId: "p3"), phase: .ready,
                    projectName: "Roof", spaceName: "Cottage"
                )
            ),
            send: { _ in },
            takeOut: { _ in },
            isPickerOnScreen: .constant(false)
        )
    }
    .padding()
    .frame(width: 520)
}
