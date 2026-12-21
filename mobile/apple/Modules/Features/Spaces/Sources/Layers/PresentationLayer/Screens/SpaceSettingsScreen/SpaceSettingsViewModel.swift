import Combine
import CoreKit
import Foundation

/// Thin adapter between the space settings screen and its shared screen model: republishes the state, keeps the
/// drafts of the profile and of the invitation the person is typing, forwards intents and closes the screen through the
/// router when the space is gone. It owns the model; releasing it closes the shared ViewModel behind the model.
@MainActor
final class SpaceSettingsViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any SpaceSettingsScreenModel
    private let router: any SpacesRouting
    private let copyToPasteboard: @MainActor (String) -> Void

    // MARK: - Published Properties
    @Published private(set) var state: SpaceSettingsState
    @Published var draftName: String
    @Published var draftTimezone: String
    @Published var draftLocale: String
    @Published var inviteEmail = ""
    @Published var inviteRole: SpaceRole = .editor

    // MARK: - Init
    init(
        model: any SpaceSettingsScreenModel,
        router: any SpacesRouting,
        copyToPasteboard: @escaping @MainActor (String) -> Void = FeedLinkPasteboard.copy
    ) {
        self.model = model
        self.router = router
        self.copyToPasteboard = copyToPasteboard
        state = model.state
        draftName = model.state.name
        draftTimezone = model.state.timezone
        draftLocale = model.state.locale
    }

    // MARK: - Methods
    /// Applies shared state and routes shared effects until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.apply($0) },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    /// Whether the person is the owner, who changes the profile and manages the space.
    var isOwner: Bool {
        state.role == .owner
    }

    /// Whether the person has a switch for writing members' changes to their calendar: an owner and an editor do.
    var offersWriteThrough: Bool {
        state.role == .owner || state.role == .editor
    }

    /// Whether a draft of the profile differs from the profile shown.
    var hasProfileChanges: Bool {
        draftName != state.name || draftTimezone != state.timezone || draftLocale != state.locale
    }

    /// Whether the invitation typed can be sent.
    var canInvite: Bool {
        !inviteEmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !state.working
    }

    /// When the member's active feed link was made; `nil` without a link or with a time that cannot be read.
    var feedLinkSince: Date? {
        guard state.feedLinkActive, let created = state.feedLinkCreatedAt else { return nil }
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return withFraction.date(from: created) ?? ISO8601DateFormatter().date(from: created)
    }

    /// The address of the link just made with the `webcal` scheme, which opens the Calendar app's subscription.
    var feedLinkSubscribeUrl: URL? {
        guard let address = state.feedLinkUrl, var components = URLComponents(string: address) else { return nil }
        components.scheme = "webcal"
        return components.url
    }

    func retry() {
        model.send(.retry)
    }

    func saveProfile() {
        model.send(.saveProfile(name: draftName, timezone: draftTimezone, locale: draftLocale))
    }

    func invite() {
        model.send(.invite(email: inviteEmail.trimmingCharacters(in: .whitespacesAndNewlines), role: inviteRole))
    }

    func revoke(_ invitation: SpaceInvitationRow) {
        model.send(.revoke(invitationId: invitation.id))
    }

    func changeRole(of member: SpaceMemberRow, to role: SpaceRole) {
        model.send(.changeRole(userId: member.userId, role: role))
    }

    func remove(_ member: SpaceMemberRow) {
        model.send(.remove(userId: member.userId))
    }

    func transferOwnership(to member: SpaceMemberRow) {
        model.send(.transferOwnership(userId: member.userId))
    }

    func delete(typedName: String) {
        model.send(.delete(name: typedName))
    }

    func leave() {
        model.send(.leave)
    }

    func createFeedLink() {
        model.send(.createFeedLink)
    }

    func replaceFeedLink() {
        model.send(.replaceFeedLink)
    }

    func revokeFeedLink() {
        model.send(.revokeFeedLink)
    }

    func setWriteThrough(_ isOn: Bool) {
        model.send(.setWriteThrough(isOn))
    }

    /// Puts the address of the link just made on the pasteboard.
    func copyFeedLink() {
        if let address = state.feedLinkUrl { copyToPasteboard(address) }
    }

    func dismissFailure() {
        model.send(.dismissFailure)
    }
}

// MARK: - Private
private extension SpaceSettingsViewModel {

    /// Shows `new`; the drafts follow the profile when the shared state changes it, and the address of an invitation
    /// that was sent is cleared.
    func apply(_ new: SpaceSettingsState) {
        let old = state
        state = new
        if new.name != old.name { draftName = new.name }
        if new.timezone != old.timezone { draftTimezone = new.timezone }
        if new.locale != old.locale { draftLocale = new.locale }
        if new.invitationSent && !old.invitationSent { inviteEmail = "" }
    }

    func route(_ effect: SpaceSettingsEffect) {
        switch effect {
        case .close: router.closeSettings()
        }
    }
}
