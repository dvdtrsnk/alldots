import CoreKit
import MacKit
import SwiftUI

typealias ProjectInvitationsStore =
    ScreenStore<ProjectInvitationsState, ProjectInvitationsAction, ProjectInvitationsEffect>

/// The invitations to projects that wait for an answer.
struct ProjectInvitationsPage: View {

    // MARK: - Dependencies
    @ObservedObject var store: ProjectInvitationsStore

    // MARK: - Body
    var body: some View {
        content
            .settingsFailure(
                "projectInvitations.failed", message: store.state.writeFailure?.macMessage
            ) { store.send(.dismissFailure) }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSettingsIdentifiers.projectInvitationsScreen)
    }
}

// MARK: - Subviews
private extension ProjectInvitationsPage {

    /// The answer goes on when the Settings window is closed meanwhile.
    func answer(_ action: ProjectInvitationsAction) {
        store.send(action, keepingWhile: { $0.answeringId != nil })
    }

    @ViewBuilder var content: some View {
        let state = store.state
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .error: MacStatusView(.failure(state.failure) { store.send(.retry) })
        case .content where state.invitations.isEmpty:
            MacStatusView(.empty(
                title: Text("projectInvitations.none", bundle: .module),
                message: Text("projectInvitations.none.detail", bundle: .module),
                symbol: "person.2"
            ))
        case .content:
            SettingsForm {
                ForEach(state.invitations) { invitation in
                    Section {
                        MacInvitationView(
                            invitation,
                            isAnswering: state.answeringId == invitation.id,
                            isDisabled: state.answeringId != nil,
                            accept: { answer(.accept(invitationId: invitation.id)) },
                            decline: { answer(.decline(invitationId: invitation.id)) }
                        )
                    }
                }
            }
        }
    }
}

// MARK: - Preview
#Preview {
    ProjectInvitationsPage(store: ScreenStore(ScriptedProjectInvitationsScreenModel(state: ProjectInvitationsState(
        phase: .content,
        invitations: [
            ProjectInvitationRow(
                id: "i", projectId: "p", projectName: "Jarní oprava chalupy", inviterName: "David", role: .editor
            )
        ]
    ))))
    .frame(width: 600, height: 400)
}
