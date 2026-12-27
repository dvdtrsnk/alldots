import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The people of a shared project, the invitations that wait, the person's own calendar link and the end.
struct SharingPeople: View {

    // MARK: - Dependencies
    @ObservedObject var session: SharingSession

    // MARK: - State
    @FocusState private var isAddressFocused: Bool

    // MARK: - Body
    var body: some View {
        let state = session.state
        Form {
            if state.isPartOfShared {
                Section { SharingPartOfShared(name: state.projectName) }
            }
            if state.failedTransfer == .return {
                Section {
                    SharingNotice(Text("sharing.failed.return", bundle: .module))
                    SharingBlockedEvents(events: state.obstacleEvents)
                    // Only the owner can end the sharing, so only the owner can try it again.
                    if isOwner {
                        Button { session.ask(.end) } label: { Text("sharing.retry", bundle: .module) }
                            .disabled(state.hasEventsInTheWay)
                            .accessibilityIdentifier(MacSharingIdentifiers.retry)
                    }
                }
            }
            Section {
                ForEach(state.people) { person($0) }
                ForEach(state.invitations) { invitation($0) }
            }
            if isOwner { invite }
            if state.calendarWriteThrough != nil {
                Section { SharingCalendarSwitch(session: session) }
            }
            SharingFeedLink(session: session)
            end
        }
        .formStyle(.grouped)
    }
}

// MARK: - Subviews
private extension SharingPeople {

    var isOwner: Bool { session.state.role == .owner }

    func person(_ person: ProjectPersonRow) -> some View {
        HStack(spacing: 8) {
            HStack(spacing: 8) {
                PersonInitials(names: [person.name]).accessibilityHidden(true)
                // A person without a name is called by their address, which alone is cut.
                Text(verbatim: person.name)
                    .lineLimit(person.name.contains("@") ? 1 : nil)
                    .truncationMode(.middle)
                Spacer(minLength: 0)
                Text(verbatim: person.role.sharingTitle).foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(MacSharingIdentifiers.personPrefix + person.userId)
            if isOwner, person.role != .owner {
                actions(named: person.name) {
                    Section {
                        role(.editor, "sharing.role.editor", of: person)
                        role(.viewer, "sharing.role.viewer", of: person)
                    } header: {
                        Text("sharing.changeRole", bundle: .module)
                    }
                    Button { session.ask(.handOver(person)) } label: {
                        Text("sharing.handOver", bundle: .module)
                    }
                    Button(role: .destructive) { session.ask(.remove(person)) } label: {
                        Text("sharing.remove", bundle: .module)
                    }
                }
                .accessibilityIdentifier(MacSharingIdentifiers.personMenuPrefix + person.userId)
            }
        }
    }

    func role(_ role: SpaceRole, _ title: LocalizedStringKey, of person: ProjectPersonRow) -> some View {
        Toggle(isOn: Binding(
            get: { person.role == role },
            set: { if $0 { session.send(.changeRole(userId: person.userId, role: role)) } }
        )) {
            Text(title, bundle: .module)
        }
    }

    func invitation(_ invitation: ProjectPendingInvitationRow) -> some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: invitation.email).lineLimit(1).truncationMode(.middle)
                Text(String(
                    format: String(localized: "sharing.waiting", bundle: .module), invitation.role.sharingTitle
                ))
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(MacSharingIdentifiers.invitationPrefix + invitation.id)
            if isOwner {
                actions(named: invitation.email) {
                    Button(role: .destructive) { session.ask(.revoke(invitation)) } label: {
                        Text("sharing.revoke", bundle: .module)
                    }
                }
                .accessibilityIdentifier(MacSharingIdentifiers.invitationMenuPrefix + invitation.id)
            }
        }
    }

    func actions(named name: String, @ViewBuilder content: () -> some View) -> some View {
        Menu(content: content) { Image(systemName: "ellipsis") }
            .menuStyle(.button)
            .menuIndicator(.hidden)
            .fixedSize()
            .macHelp(Text(verbatim: String(
                format: String(localized: "sharing.actions", bundle: .module), locale: .current, name
            )))
    }

    @ViewBuilder var invite: some View {
        Section {
            if session.isInviting {
                SharingAddressFields(session: session, isFocused: $isAddressFocused) { send() }
                    .macInitialFocus($isAddressFocused)
                Button { session.invite() } label: { Text("sharing.send", bundle: .module) }
                    .keyboardShortcut(.defaultAction)
                    .disabled(session.trimmedAddress.isEmpty)
                    .accessibilityIdentifier(MacSharingIdentifiers.send)
            } else {
                Button { session.isInviting = true } label: { Text("sharing.invite", bundle: .module) }
                    .accessibilityIdentifier(MacSharingIdentifiers.invite)
            }
        } footer: {
            if session.state.invitationSent {
                Text("sharing.sent", bundle: .module)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// Return in the address field sends what the button would.
    func send() {
        if !session.trimmedAddress.isEmpty { session.invite() }
    }

    var end: some View {
        Section {
            if isOwner {
                Button(role: .destructive) { session.ask(.end) } label: { Text("sharing.end", bundle: .module) }
                    .disabled(session.state.hasEventsInTheWay)
                    .accessibilityIdentifier(MacSharingIdentifiers.end)
            } else {
                Button(role: .destructive) { session.ask(.leave) } label: { Text("sharing.leave", bundle: .module) }
                    .accessibilityIdentifier(MacSharingIdentifiers.leave)
            }
        }
    }
}
