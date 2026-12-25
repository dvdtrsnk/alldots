import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The first waiting invitation to a project on top of the sidebar, and how many others wait. Without an invitation
/// there is nothing.
struct MacSidebarInvitations: View {

    // MARK: - Dependencies
    let window: MacWindowModel
    let shell: MacShellModel
    @ObservedObject private var store:
        ScreenStore<ProjectInvitationsState, ProjectInvitationsAction, ProjectInvitationsEffect>

    // MARK: - Init
    init(window: MacWindowModel, shell: MacShellModel) {
        self.window = window
        self.shell = shell
        store = shell.invitations
    }

    // MARK: - Body
    var body: some View {
        let state = store.state
        if state.phase == .content, let invitation = state.invitations.first {
            VStack(spacing: 4) {
                MacInvitationView(
                    invitation,
                    isAnswering: state.answeringId == invitation.id,
                    isDisabled: state.answeringId != nil,
                    accept: { shell.accept(invitation.id, in: window) },
                    decline: { store.send(.decline(invitationId: invitation.id)) }
                )
                .padding(10)
                // No glass inside the glass of the sidebar.
                .background(
                    Color.primary.opacity(MacMetrics.Fill.hover), in: .rect(cornerRadius: MacMetrics.Radius.medium)
                )
                if state.invitations.count > 1 { more(state.invitations.count - 1) }
            }
            .padding(.horizontal, 8)
            .padding(.bottom, 6)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacShellIdentifiers.sidebarInvitations)
        }
    }

    private func more(_ count: Int) -> some View {
        Button { window.open(.settings(.projectInvitations)) } label: {
            Text("sidebar.invitations.more \(count)", bundle: .module)
        }
        .macButton(.quiet)
        .accessibilityIdentifier(MacShellIdentifiers.moreInvitations)
    }
}
