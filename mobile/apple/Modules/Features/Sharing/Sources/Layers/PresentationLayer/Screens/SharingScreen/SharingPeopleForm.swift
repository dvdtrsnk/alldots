import CoreKit
import DesignSystem
import SwiftUI

/// A shared project: its people with what the owner does with them, the person's own calendar switch and feed link, and
/// the end of the sharing.
struct SharingPeopleForm: View {

    // MARK: - Dependencies
    @ObservedObject var viewModel: SharingViewModel

    // MARK: - Body
    var body: some View {
        SharingForm(isWorking: viewModel.state.working) {
            if viewModel.state.isPartOfShared {
                PartOfSharedRow(projectName: viewModel.state.projectName)
            }
            if viewModel.state.failedTransfer == .return {
                Section {
                    WarningRow(
                        text: Text("sharing.failed.return", bundle: .module),
                        identifier: SharingIdentifiers.failedReturn
                    )
                    SharingBlockedEvents(events: viewModel.state.obstacleEvents)
                }
            }
            people
            if viewModel.state.calendarWriteThrough != nil {
                SharingCalendarSwitch(viewModel: viewModel)
            }
            SharingFeedSection(viewModel: viewModel)
            ending
        }
    }
}

// MARK: - Subviews
private extension SharingPeopleForm {

    var people: some View {
        Section {
            ForEach(viewModel.state.people) { person in
                personRow(person)
            }
            ForEach(viewModel.state.invitations) { invitation in
                invitationRow(invitation)
            }
            if viewModel.isOwner {
                if viewModel.isInviting {
                    inviteFields
                } else {
                    Button { viewModel.startInviting() } label: { Text("sharing.invite", bundle: .module) }
                        .accessibilityIdentifier(SharingIdentifiers.invite)
                }
            }
        } header: {
            Text("sharing.people", bundle: .module)
        } footer: {
            if viewModel.state.invitationSent {
                Text("sharing.invite.sent", bundle: .module)
            } else if viewModel.isInviting && viewModel.isOwner {
                Text("sharing.invite.footer", bundle: .module)
            }
        }
    }

    @ViewBuilder var inviteFields: some View {
        InvitationFields(viewModel: viewModel)
        Button { viewModel.invite() } label: {
            BusyLabel(title: Text("sharing.invite.send", bundle: .module), isBusy: viewModel.isBusy(.invite))
        }
        .disabled(!viewModel.canSendInvitation)
        .accessibilityIdentifier(SharingIdentifiers.inviteSend)
        Button { viewModel.cancelInviting() } label: { Text("common.cancel", bundle: .module) }
            .accessibilityIdentifier(SharingIdentifiers.inviteCancel)
    }

    func personRow(_ person: ProjectPersonRow) -> some View {
        row(name: person.name, detail: person.role.title(), id: person.userId) {
            if viewModel.isOwner && person.role != .owner {
                menu(name: person.name, id: person.userId) {
                    let other: SpaceRole = person.role == .editor ? .viewer : .editor
                    Button { viewModel.changeRole(of: person, to: other) } label: {
                        Text(other == .editor ? "sharing.role.make.editor" : "sharing.role.make.viewer",
                             bundle: .module)
                    }
                    .accessibilityIdentifier(SharingIdentifiers.changeRole)
                    Button { viewModel.confirmation = .handOver(person) } label: {
                        Text("sharing.handOver", bundle: .module)
                    }
                    .accessibilityIdentifier(SharingIdentifiers.handOver)
                    Button(role: .destructive) { viewModel.confirmation = .remove(person) } label: {
                        Text("sharing.remove", bundle: .module)
                    }
                    .accessibilityIdentifier(SharingIdentifiers.remove)
                }
            }
        }
        .accessibilityIdentifier(SharingIdentifiers.personPrefix + person.userId)
    }

    func invitationRow(_ invitation: ProjectPendingInvitationRow) -> some View {
        let waiting = String(localized: "sharing.waiting \(invitation.role.title())", bundle: .module)
        return row(name: invitation.email, detail: waiting, id: invitation.id) {
            menu(name: invitation.email, id: invitation.id) {
                Button(role: .destructive) { viewModel.revoke(invitation) } label: {
                    Text("sharing.revoke", bundle: .module)
                }
                .accessibilityIdentifier(SharingIdentifiers.revoke)
            }
        }
        .accessibilityIdentifier(SharingIdentifiers.invitationPrefix + invitation.id)
    }

    func row<Trailing: View>(
        name: String,
        detail: String,
        id: String,
        @ViewBuilder trailing: () -> Trailing
    ) -> some View {
        HStack(spacing: Theme.Spacing.medium) {
            HStack(spacing: Theme.Spacing.medium) {
                PersonInitials(names: [name], size: 32)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: name)
                    Text(verbatim: detail).font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
                }
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: Theme.Spacing.small)
            trailing()
        }
        .accessibilityElement(children: .contain)
    }

    func menu<Items: View>(name: String, id: String, @ViewBuilder items: () -> Items) -> some View {
        Menu {
            items()
        } label: {
            if viewModel.isBusy(.person(id)) {
                ProgressView()
            } else {
                Image(systemName: "ellipsis.circle").imageScale(.large)
            }
        }
        .accessibilityLabel(Text("sharing.person.actions \(name)", bundle: .module))
        .accessibilityIdentifier(SharingIdentifiers.actionsPrefix + id)
    }

    var ending: some View {
        Section {
            if viewModel.isOwner {
                destructive("sharing.end", button: .end, identifier: SharingIdentifiers.end) { .end }
                    .disabled(viewModel.state.hasEventsInTheWay)
                destructive("sharing.trash", button: .trash, identifier: SharingIdentifiers.trash) { .trash }
                    .disabled(viewModel.state.hasEventsInTheWay)
            } else {
                destructive("sharing.leave", button: .leave, identifier: SharingIdentifiers.leave) { .leave }
            }
        }
    }

    func destructive(
        _ title: LocalizedStringKey,
        button: SharingButton,
        identifier: String,
        confirmation: @escaping () -> SharingConfirmation
    ) -> some View {
        Button(role: .destructive) { viewModel.confirmation = confirmation() } label: {
            BusyLabel(title: Text(title, bundle: .module), isBusy: viewModel.isBusy(button))
                .frame(maxWidth: .infinity)
        }
        .accessibilityIdentifier(identifier)
    }
}
