@preconcurrency internal import SharedSDK

/// The Kotlin `ProjectSharingViewModel` as a `ProjectSharingScreenModel`. Releasing the bridge closes the Kotlin
/// ViewModel.
@MainActor
final class SharedProjectSharingScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.ProjectSharingViewModel
    private let effectQueue: EffectQueue<ProjectSharingEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.ProjectSharingViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedProjectSharingScreenModel: ScreenModel {

    var state: ProjectSharingState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<ProjectSharingState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<ProjectSharingEffect> {
        effectQueue.stream()
    }

    func send(_ action: ProjectSharingAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedProjectSharingScreenModel {

    static func state(_ state: SharedSDK.ProjectSharingState) -> ProjectSharingState {
        ProjectSharingState(
            phase: phase(state.phase),
            failure: state.failure.map(ProjectSharingFailure.init),
            projectName: state.projectName,
            isPartOfShared: state.isPartOfShared,
            role: state.role.role,
            spaceId: state.spaceId,
            failedTransfer: state.failedTransfer?.direction,
            obstacle: state.obstacle?.obstacle,
            obstacleBlock: state.obstacleBlock?.block,
            obstacleEvents: state.obstacleEvents.map(BlockingEvent.init),
            progress: state.progress.map(ProjectTransferProgress.init),
            invitees: state.invitees.map(ProjectInvitee.init),
            invalidAddress: state.invalidAddress,
            blocked: state.blocked?.block,
            contents: state.contents.map(ProjectSharingContents.init),
            blockedEvents: state.blockedEvents.map(BlockingEvent.init),
            calendarWriteThrough: state.calendarWriteThrough?.boolValue,
            people: state.people.map { ProjectPersonRow(userId: $0.userId, name: $0.name, role: $0.role.role) },
            invitations: state.invitations.map {
                ProjectPendingInvitationRow(id: $0.id, email: $0.email, role: $0.role.role)
            },
            invitationSent: state.invitationSent,
            feedLinkActive: state.feedLinkActive,
            feedLinkCreatedAt: state.feedLinkCreatedAt,
            feedLinkUrl: state.feedLinkUrl,
            working: state.working,
            writeFailure: state.writeFailure.map(ProjectSharingFailure.init),
            hasEventsInTheWay: state.hasEventsInTheWay
        )
    }

    private static func phase(_ phase: SharedSDK.ProjectSharingPhase) -> ProjectSharingPhase {
        switch phase {
        case .loading: .loading
        case .error: .error
        case .none: .none
        case .preview: .preview
        case .preparing: .preparing
        case .shared: .shared
        case .ending: .ending
        }
    }

    static func action(_ action: ProjectSharingAction) -> any SharedSDK.ProjectSharingAction {
        switch action {
        case .retry:
            SharedSDK.ProjectSharingActionRetry.shared
        case .continue(let invitees):
            SharedSDK.ProjectSharingActionContinue(invitees: invitees.map(\.shared))
        case .back:
            SharedSDK.ProjectSharingActionBack.shared
        case .confirm:
            SharedSDK.ProjectSharingActionConfirm.shared
        case .invite(let email, let role):
            SharedSDK.ProjectSharingActionInvite(email: email, role: role.shared)
        case .revoke(let invitationId):
            SharedSDK.ProjectSharingActionRevoke(invitationId: invitationId)
        case .changeRole(let userId, let role):
            SharedSDK.ProjectSharingActionChangeRole(userId: userId, role: role.shared)
        case .remove(let userId):
            SharedSDK.ProjectSharingActionRemove(userId: userId)
        case .handOver(let userId):
            SharedSDK.ProjectSharingActionHandOver(userId: userId)
        case .setCalendarWriteThrough(let isOn):
            SharedSDK.ProjectSharingActionSetCalendarWriteThrough(on: isOn)
        case .createFeedLink:
            SharedSDK.ProjectSharingActionCreateFeedLink.shared
        case .replaceFeedLink:
            SharedSDK.ProjectSharingActionReplaceFeedLink.shared
        case .revokeFeedLink:
            SharedSDK.ProjectSharingActionRevokeFeedLink.shared
        case .end(let trash):
            SharedSDK.ProjectSharingActionEnd(trash: trash)
        case .leave:
            SharedSDK.ProjectSharingActionLeave.shared
        case .dismissFailure:
            SharedSDK.ProjectSharingActionDismissFailure.shared
        }
    }

    static func effect(_ effect: any SharedSDK.ProjectSharingEffect) -> ProjectSharingEffect {
        switch onEnum(of: effect) {
        case .sharingEnded: .sharingEnded
        case .projectGone: .projectGone
        }
    }
}
