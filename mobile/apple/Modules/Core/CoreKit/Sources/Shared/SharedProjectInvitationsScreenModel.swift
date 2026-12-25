@preconcurrency internal import SharedSDK

/// The Kotlin `ProjectInvitationsViewModel` as a `ProjectInvitationsScreenModel`. Releasing the bridge closes the Kotlin
/// ViewModel.
@MainActor
final class SharedProjectInvitationsScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.ProjectInvitationsViewModel
    private let effectQueue: EffectQueue<ProjectInvitationsEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.ProjectInvitationsViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedProjectInvitationsScreenModel: ScreenModel {

    var state: ProjectInvitationsState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<ProjectInvitationsState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<ProjectInvitationsEffect> {
        effectQueue.stream()
    }

    func send(_ action: ProjectInvitationsAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedProjectInvitationsScreenModel {

    static func state(_ state: SharedSDK.ProjectInvitationsState) -> ProjectInvitationsState {
        ProjectInvitationsState(
            phase: phase(state.phase),
            failure: state.failure.map(FailureKind.init),
            invitations: state.invitations.map {
                ProjectInvitationRow(
                    id: $0.id,
                    projectId: $0.projectId,
                    projectName: $0.projectName,
                    inviterName: $0.inviterName,
                    role: $0.role.role
                )
            },
            answeringId: state.answeringId,
            writeFailure: state.writeFailure.map(ProjectSharingFailure.init)
        )
    }

    private static func phase(_ phase: SharedSDK.ProjectInvitationsPhase) -> ProjectInvitationsPhase {
        switch phase {
        case .loading: .loading
        case .content: .content
        case .error: .error
        }
    }

    static func action(_ action: ProjectInvitationsAction) -> any SharedSDK.ProjectInvitationsAction {
        switch action {
        case .retry:
            SharedSDK.ProjectInvitationsActionRetry.shared
        case .accept(let invitationId):
            SharedSDK.ProjectInvitationsActionAccept(invitationId: invitationId)
        case .decline(let invitationId):
            SharedSDK.ProjectInvitationsActionDecline(invitationId: invitationId)
        case .dismissFailure:
            SharedSDK.ProjectInvitationsActionDismissFailure.shared
        }
    }

    static func effect(_ effect: any SharedSDK.ProjectInvitationsEffect) -> ProjectInvitationsEffect {
        switch onEnum(of: effect) {
        case .openProject(let opened):
            .openProject(projectId: opened.projectId, spaceId: opened.spaceId, name: opened.name)
        }
    }
}
