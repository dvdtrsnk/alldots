import CoreKit
import DesignSystem
import SwiftUI

/// The waiting invitations as rows of a list: on top of a list as a card, or in a form as a titled section.
struct ProjectInvitationsSection: View {

    // MARK: - Dependencies
    @ObservedObject var viewModel: ProjectInvitationsViewModel
    let style: ProjectInvitationsStyle

    // MARK: - Body
    var body: some View {
        switch style {
        case .card: card
        case .section: section
        }
    }
}

// MARK: - Subviews
private extension ProjectInvitationsSection {

    @ViewBuilder var card: some View {
        if !viewModel.cardRows.isEmpty {
            Section {
                ForEach(viewModel.cardRows) { row($0) }
                if viewModel.hiddenCount > 0 {
                    Button { viewModel.showAll() } label: {
                        Text("invitations.more \(viewModel.hiddenCount)", bundle: .module)
                    }
                    .accessibilityIdentifier(SharingIdentifiers.more)
                }
            }
        }
    }

    @ViewBuilder var section: some View {
        if viewModel.state.phase == .error {
            Section {
                // One row of the form: the message and, under it, the retry.
                VStack(alignment: .leading, spacing: Theme.Spacing.small) {
                    Text(verbatim: FailureKind.message(for: viewModel.state.failure))
                        .foregroundStyle(Theme.Colors.secondaryText)
                    Button { viewModel.retry() } label: { Text("common.retry", bundle: .module) }
                        .accessibilityIdentifier(SharingIdentifiers.invitationsRetry)
                }
            } header: {
                Text("invitations.title", bundle: .module)
            }
        } else if viewModel.state.phase == .content && !viewModel.state.invitations.isEmpty {
            Section {
                ForEach(viewModel.state.invitations) { row($0) }
            } header: {
                Text("invitations.title", bundle: .module)
            }
        }
    }

    func row(_ invitation: ProjectInvitationRow) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            VStack(alignment: .leading, spacing: 2) {
                Text("invitations.invitedBy \(invitation.inviterName)", bundle: .module)
                Text(verbatim: detail(invitation))
                    .font(.footnote)
                    .foregroundStyle(Theme.Colors.secondaryText)
            }
            .accessibilityElement(children: .combine)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: Theme.Spacing.small) { buttons(invitation) }
                VStack(alignment: .leading, spacing: Theme.Spacing.small) { buttons(invitation) }
            }
        }
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    func buttons(_ invitation: ProjectInvitationRow) -> some View {
        let isAnswering = viewModel.state.answeringId == invitation.id
        Button { viewModel.decline(invitation) } label: {
            BusyLabel(title: Text("invitations.decline", bundle: .module), isBusy: isAnswering)
        }
        .buttonStyle(.bordered)
        .disabled(viewModel.state.answeringId != nil)
        .accessibilityLabel(Text("invitations.decline.label \(invitation.projectName)", bundle: .module))
        .accessibilityIdentifier(SharingIdentifiers.declinePrefix + invitation.id)
        Button { viewModel.accept(invitation) } label: {
            BusyLabel(title: Text("invitations.accept", bundle: .module), isBusy: isAnswering)
        }
        .buttonStyle(.borderedProminent)
        .disabled(viewModel.state.answeringId != nil)
        .accessibilityLabel(Text("invitations.accept.label \(invitation.projectName)", bundle: .module))
        .accessibilityIdentifier(SharingIdentifiers.acceptPrefix + invitation.id)
    }

    func detail(_ invitation: ProjectInvitationRow) -> String {
        let name = invitation.projectName
        return invitation.role == .viewer
            ? String(localized: "invitations.detail.viewer \(name)", bundle: .module)
            : String(localized: "invitations.detail.editor \(name)", bundle: .module)
    }
}
