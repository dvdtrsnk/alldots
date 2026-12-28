@preconcurrency internal import SharedSDK

/// The Kotlin `SpacesViewModel` as a `SpacesScreenModel`. Releasing the bridge closes the Kotlin ViewModel.
@MainActor
final class SharedSpacesScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.SpacesViewModel
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.SpacesViewModel) {
        self.viewModel = viewModel
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedSpacesScreenModel: ScreenModel {

    var state: SpacesState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<SpacesState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    /// The Kotlin ViewModel's effect type is `Nothing`, so the stream has no elements.
    func effects() -> AsyncStream<Never> {
        AsyncStream { $0.finish() }
    }

    func send(_ action: SpacesAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedSpacesScreenModel {

    static func state(_ state: SharedSDK.SpacesState) -> SpacesState {
        SpacesState(
            phase: phase(state.phase),
            failure: state.failure.map(FailureKind.init),
            spaces: state.spaces.map { SpaceRow(id: $0.id, name: $0.name, role: $0.role.role) },
            invitations: state.invitations.map {
                SpaceInvitationOfferRow(
                    id: $0.id,
                    spaceName: $0.spaceName,
                    inviterName: $0.inviterName,
                    role: $0.role.role
                )
            },
            working: state.working,
            writeFailure: state.writeFailure.map(SpaceFailure.init)
        )
    }

    private static func phase(_ phase: SharedSDK.SpacesPhase) -> SpacesPhase {
        switch phase {
        case .loading: .loading
        case .content: .content
        case .error: .error
        }
    }

    static func action(_ action: SpacesAction) -> any SharedSDK.SpacesAction {
        switch action {
        case .retry: SharedSDK.SpacesActionRetry.shared
        case .accept(let invitationId): SharedSDK.SpacesActionAccept(invitationId: invitationId)
        case .decline(let invitationId): SharedSDK.SpacesActionDecline(invitationId: invitationId)
        case .create(let name): SharedSDK.SpacesActionCreate(name: name)
        case .dismissFailure: SharedSDK.SpacesActionDismissFailure.shared
        }
    }
}
