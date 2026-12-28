import CoreKit
import DesignSystem
import SwiftUI

/// One space. The owner edits its profile, invites, revokes, changes roles, removes members, hands the space over and
/// deletes it; any other member reads the profile and the members and leaves. Every member manages their own calendar
/// feed link.
struct SpaceSettingsScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: SpaceSettingsViewModel

    // MARK: - State
    @State private var confirmation: SpaceConfirmation?
    @State private var isDeleting = false
    @State private var typedName = ""

    // MARK: - Init
    /// `viewModel` runs once per screen, when SwiftUI creates the state object.
    init(viewModel: @autoclosure @escaping () -> SpaceSettingsViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(Text(verbatim: viewModel.state.name))
            .inlineNavigationTitle()
            .confirmationDialog(
                Text(confirmation?.title ?? ""),
                isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }),
                titleVisibility: .visible
            ) {
                if let confirmation {
                    Button(role: confirmation.isDestructive ? .destructive : nil) {
                        perform(confirmation)
                    } label: {
                        Text(verbatim: confirmation.action)
                    }
                    .accessibilityIdentifier(SpacesIdentifiers.settingsConfirmAction)
                }
            }
            .alert(Text("spaceSettings.delete.title", bundle: .module), isPresented: $isDeleting) {
                TextField(text: $typedName) { Text("spaceSettings.delete.name", bundle: .module) }
                    .accessibilityIdentifier(SpacesIdentifiers.settingsDeleteName)
                Button(role: .destructive) {
                    viewModel.delete(typedName: typedName)
                    typedName = ""
                } label: {
                    Text("spaceSettings.delete.confirm", bundle: .module)
                }
                .accessibilityIdentifier(SpacesIdentifiers.settingsDeleteConfirm)
                Button(role: .cancel) { typedName = "" } label: { Text("common.cancel", bundle: .module) }
            } message: {
                Text(deleteMessage)
            }
            .alert(
                Text("spaceSettings.failed", bundle: .module),
                isPresented: Binding(
                    get: { viewModel.state.writeFailure != nil },
                    set: { _ in viewModel.dismissFailure() }
                )
            ) {
                Button(role: .cancel) {} label: { Text("common.ok", bundle: .module) }
            } message: {
                Text(viewModel.state.writeFailure?.message ?? "")
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(SpacesIdentifiers.settingsScreen)
            .task { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension SpaceSettingsScreen {

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .error:
            StatusView(
                .failure(
                    message: Text(viewModel.state.failure?.message ?? FailureKind.message(for: nil)),
                    retry: { viewModel.retry() }
                )
            )
        case .content:
            form
        }
    }

    var form: some View {
        Form {
            profile
            members
            SpaceCalendarFeedSection(
                viewModel: viewModel,
                replace: { confirmation = .replaceFeedLink },
                revoke: { confirmation = .revokeFeedLink }
            )
            if viewModel.offersWriteThrough { SpaceCalendarWriteThroughSection(viewModel: viewModel) }
            if viewModel.isOwner {
                invitations
                invite
                danger
            } else {
                leave
            }
        }
        .formStyle(.grouped)
        .disabled(viewModel.state.working)
    }

    var profile: some View {
        Section {
            if viewModel.isOwner {
                TextField(text: $viewModel.draftName) { Text("spaceSettings.name", bundle: .module) }
                    .accessibilityIdentifier(SpacesIdentifiers.settingsName)
                Picker(selection: $viewModel.draftTimezone) {
                    ForEach(Self.timezones(including: viewModel.draftTimezone), id: \.self) { identifier in
                        Text(verbatim: identifier).tag(identifier)
                    }
                } label: {
                    Text("spaceSettings.timezone", bundle: .module)
                }
                .accessibilityIdentifier(SpacesIdentifiers.settingsTimezone)
                Picker(selection: $viewModel.draftLocale) {
                    ForEach(Self.locales(including: viewModel.draftLocale), id: \.self) { code in
                        Text(Self.languageName(code)).tag(code)
                    }
                } label: {
                    Text("spaceSettings.locale", bundle: .module)
                }
                .accessibilityIdentifier(SpacesIdentifiers.settingsLocale)
                Button { viewModel.saveProfile() } label: { Text("spaceSettings.save", bundle: .module) }
                    .disabled(!viewModel.hasProfileChanges)
                    .accessibilityIdentifier(SpacesIdentifiers.settingsSave)
            } else {
                LabeledContent { Text(verbatim: viewModel.state.name) } label: {
                    Text("spaceSettings.name", bundle: .module)
                }
                LabeledContent { Text(verbatim: viewModel.state.timezone) } label: {
                    Text("spaceSettings.timezone", bundle: .module)
                }
                LabeledContent { Text(Self.languageName(viewModel.state.locale)) } label: {
                    Text("spaceSettings.locale", bundle: .module)
                }
            }
        } header: {
            Text("spaceSettings.profile", bundle: .module)
        }
    }

    var members: some View {
        Section {
            ForEach(viewModel.state.members) { member in
                memberRow(member)
            }
        } header: {
            Text("spaceSettings.members", bundle: .module)
        }
    }

    func memberRow(_ member: SpaceMemberRow) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: member.name).font(.body)
                Text(member.role.title).font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
            }
            Spacer(minLength: Theme.Spacing.small)
            if viewModel.isOwner && member.role != .owner {
                Menu {
                    ForEach(Self.assignableRoles.filter { $0 != member.role }, id: \.self) { role in
                        Button { viewModel.changeRole(of: member, to: role) } label: {
                            Text(Self.makeRole(role))
                        }
                    }
                    Button { confirmation = .transfer(member) } label: {
                        Text("spaceSettings.transfer", bundle: .module)
                    }
                    Button(role: .destructive) { confirmation = .remove(member) } label: {
                        Text("spaceSettings.remove", bundle: .module)
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .accessibilityLabel(Text("spaceSettings.memberActions", bundle: .module))
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SpacesIdentifiers.settingsMemberPrefix + member.userId)
    }

    var invitations: some View {
        Section {
            if viewModel.state.invitations.isEmpty {
                Text("spaceSettings.noInvitations", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
            }
            ForEach(viewModel.state.invitations) { invitation in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: invitation.email).font(.body)
                        Text(invitation.role.title).font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
                    }
                    Spacer(minLength: Theme.Spacing.small)
                    Button { viewModel.revoke(invitation) } label: {
                        Text("spaceSettings.revoke", bundle: .module)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier(SpacesIdentifiers.settingsRevokePrefix + invitation.id)
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(SpacesIdentifiers.settingsInvitationPrefix + invitation.id)
            }
        } header: {
            Text("spaceSettings.invitations", bundle: .module)
        }
    }

    var invite: some View {
        Section {
            TextField(text: $viewModel.inviteEmail) { Text("spaceSettings.invite.email", bundle: .module) }
                .autocorrectionDisabled()
                .accessibilityIdentifier(SpacesIdentifiers.settingsInviteEmail)
            Picker(selection: $viewModel.inviteRole) {
                ForEach(Self.assignableRoles, id: \.self) { role in
                    Text(role.title).tag(role)
                }
            } label: {
                Text("spaceSettings.invite.role", bundle: .module)
            }
            .accessibilityIdentifier(SpacesIdentifiers.settingsInviteRole)
            Button { viewModel.invite() } label: { Text("spaceSettings.invite.send", bundle: .module) }
                .disabled(!viewModel.canInvite)
                .accessibilityIdentifier(SpacesIdentifiers.settingsInviteSend)
        } header: {
            Text("spaceSettings.invite", bundle: .module)
        } footer: {
            if viewModel.state.invitationSent {
                Text("spaceSettings.invite.sent", bundle: .module)
                    .accessibilityIdentifier(SpacesIdentifiers.settingsInviteSent)
            }
        }
    }

    var danger: some View {
        Section {
            Button(role: .destructive) { isDeleting = true } label: {
                Text("spaceSettings.delete", bundle: .module).frame(maxWidth: .infinity)
            }
            .accessibilityIdentifier(SpacesIdentifiers.settingsDelete)
        }
    }

    var leave: some View {
        Section {
            Button(role: .destructive) { confirmation = .leave } label: {
                Text("spaceSettings.leave", bundle: .module).frame(maxWidth: .infinity)
            }
            .accessibilityIdentifier(SpacesIdentifiers.settingsLeave)
        }
    }

    var deleteMessage: String {
        String(
            format: String(localized: "spaceSettings.delete.message", bundle: .module),
            locale: .current,
            viewModel.state.name
        )
    }

    func perform(_ confirmation: SpaceConfirmation) {
        switch confirmation {
        case .remove(let member): viewModel.remove(member)
        case .transfer(let member): viewModel.transferOwnership(to: member)
        case .leave: viewModel.leave()
        case .replaceFeedLink: viewModel.replaceFeedLink()
        case .revokeFeedLink: viewModel.revokeFeedLink()
        }
    }

    /// The roles an owner gives to others: the owner role moves only by handing the space over.
    static var assignableRoles: [SpaceRole] {
        [.editor, .viewer]
    }

    /// Every time zone the system knows, with `current` first when the system does not know it.
    static func timezones(including current: String) -> [String] {
        let known = TimeZone.knownTimeZoneIdentifiers.sorted()
        return known.contains(current) ? known : [current] + known
    }

    static func locales(including current: String) -> [String] {
        ["cs", "en"].contains(current) ? ["cs", "en"] : [current, "cs", "en"]
    }

    static func makeRole(_ role: SpaceRole) -> String {
        String(format: String(localized: "spaceSettings.makeRole", bundle: .module), locale: .current, role.title)
    }

    static func languageName(_ code: String) -> String {
        Locale.current.localizedString(forLanguageCode: code) ?? code
    }
}

// MARK: - Confirmation
/// What the person is asked to confirm before it is sent.
private enum SpaceConfirmation {

    case remove(SpaceMemberRow)
    case transfer(SpaceMemberRow)
    case leave
    case replaceFeedLink
    case revokeFeedLink

    var isDestructive: Bool {
        switch self {
        case .remove, .leave, .revokeFeedLink: true
        case .transfer, .replaceFeedLink: false
        }
    }

    var title: String {
        switch self {
        case .remove(let member):
            String(
                format: String(localized: "spaceSettings.remove.confirm", bundle: .module),
                locale: .current,
                member.name
            )
        case .transfer(let member):
            String(
                format: String(localized: "spaceSettings.transfer.confirm", bundle: .module),
                locale: .current,
                member.name
            )
        case .leave:
            String(localized: "spaceSettings.leave.confirm", bundle: .module)
        case .replaceFeedLink:
            String(localized: "spaceSettings.feed.replace.confirm", bundle: .module)
        case .revokeFeedLink:
            String(localized: "spaceSettings.feed.revoke.confirm", bundle: .module)
        }
    }

    var action: String {
        switch self {
        case .remove: String(localized: "spaceSettings.remove", bundle: .module)
        case .transfer: String(localized: "spaceSettings.transfer", bundle: .module)
        case .leave: String(localized: "spaceSettings.leave", bundle: .module)
        case .replaceFeedLink: String(localized: "spaceSettings.feed.replace", bundle: .module)
        case .revokeFeedLink: String(localized: "spaceSettings.feed.revoke", bundle: .module)
        }
    }
}

// MARK: - Preview
#Preview {
    NavigationStack {
        SpaceSettingsScreen(
            viewModel: SpaceSettingsViewModel(
                model: ScriptedSpaceSettingsScreenModel(
                    state: SpaceSettingsState(
                        phase: .content,
                        role: .owner,
                        name: "Rodina",
                        timezone: "Europe/Prague",
                        locale: "cs",
                        members: [
                            SpaceMemberRow(userId: "u1", name: "Jana", role: .owner),
                            SpaceMemberRow(userId: "u2", name: "petr@example.com", role: .editor)
                        ],
                        invitations: [SpaceInvitationRow(id: "i1", email: "a@example.com", role: .viewer)]
                    )
                ),
                router: PreviewSpacesRouter()
            )
        )
    }
}
