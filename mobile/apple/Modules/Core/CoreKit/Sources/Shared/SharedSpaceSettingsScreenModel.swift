@preconcurrency internal import SharedSDK

/// The Kotlin `SpaceSettingsViewModel` as a `SpaceSettingsScreenModel`. Releasing the bridge closes the Kotlin
/// ViewModel.
@MainActor
final class SharedSpaceSettingsScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.SpaceSettingsViewModel
    private let effectQueue: EffectQueue<SpaceSettingsEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.SpaceSettingsViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedSpaceSettingsScreenModel: ScreenModel {

    var state: SpaceSettingsState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<SpaceSettingsState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<SpaceSettingsEffect> {
        effectQueue.stream()
    }

    func send(_ action: SpaceSettingsAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedSpaceSettingsScreenModel {

    static func state(_ state: SharedSDK.SpaceSettingsState) -> SpaceSettingsState {
        SpaceSettingsState(
            phase: phase(state.phase),
            failure: state.failure.map(SpaceFailure.init),
            role: state.role?.role,
            name: state.name,
            timezone: state.timezone,
            locale: state.locale,
            members: state.members.map { SpaceMemberRow(userId: $0.userId, name: $0.name, role: $0.role.role) },
            invitations: state.invitations.map { SpaceInvitationRow(id: $0.id, email: $0.email, role: $0.role.role) },
            working: state.working,
            writeFailure: state.writeFailure.map(SpaceFailure.init),
            invitationSent: state.invitationSent,
            feedLinkActive: state.feedLinkActive,
            feedLinkCreatedAt: state.feedLinkCreatedAt,
            feedLinkUrl: state.feedLinkUrl,
            writeThrough: state.writeThrough
        )
    }

    private static func phase(_ phase: SharedSDK.SpaceSettingsPhase) -> SpaceSettingsPhase {
        switch phase {
        case .loading: .loading
        case .content: .content
        case .error: .error
        }
    }

    static func action(_ action: SpaceSettingsAction) -> any SharedSDK.SpaceSettingsAction {
        switch action {
        case .retry:
            SharedSDK.SpaceSettingsActionRetry.shared
        case .saveProfile(let name, let timezone, let locale):
            SharedSDK.SpaceSettingsActionSaveProfile(name: name, timezone: timezone, locale: locale)
        case .invite(let email, let role):
            SharedSDK.SpaceSettingsActionInvite(email: email, role: role.shared)
        case .revoke(let invitationId):
            SharedSDK.SpaceSettingsActionRevoke(invitationId: invitationId)
        case .changeRole(let userId, let role):
            SharedSDK.SpaceSettingsActionChangeRole(userId: userId, role: role.shared)
        case .remove(let userId):
            SharedSDK.SpaceSettingsActionRemove(userId: userId)
        case .transferOwnership(let userId):
            SharedSDK.SpaceSettingsActionTransferOwnership(userId: userId)
        case .delete(let name):
            SharedSDK.SpaceSettingsActionDelete(name: name)
        case .leave:
            SharedSDK.SpaceSettingsActionLeave.shared
        case .createFeedLink:
            SharedSDK.SpaceSettingsActionCreateFeedLink.shared
        case .replaceFeedLink:
            SharedSDK.SpaceSettingsActionReplaceFeedLink.shared
        case .revokeFeedLink:
            SharedSDK.SpaceSettingsActionRevokeFeedLink.shared
        case .setWriteThrough(let isOn):
            SharedSDK.SpaceSettingsActionSetWriteThrough(on: isOn)
        case .dismissFailure:
            SharedSDK.SpaceSettingsActionDismissFailure.shared
        }
    }

    static func effect(_ effect: any SharedSDK.SpaceSettingsEffect) -> SpaceSettingsEffect {
        switch onEnum(of: effect) {
        case .close: .close
        }
    }
}
