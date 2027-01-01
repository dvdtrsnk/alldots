@preconcurrency internal import SharedSDK

/// The Kotlin `SempReviewViewModel` as a `SempReviewScreenModel`. Releasing the bridge closes the Kotlin ViewModel.
@MainActor
final class SharedSempReviewScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.SempReviewViewModel
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.SempReviewViewModel) {
        self.viewModel = viewModel
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedSempReviewScreenModel: ScreenModel {

    var state: SempReviewState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<SempReviewState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    /// The bar asks nothing of its host.
    func effects() -> AsyncStream<Never> {
        AsyncStream { $0.finish() }
    }

    func send(_ action: SempReviewAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
extension SharedSempReviewScreenModel {

    static func state(_ state: SharedSDK.SempReviewState) -> SempReviewState {
        SempReviewState(
            phase: SempReviewPhase(state.phase, failure: state.failure),
            itemId: state.itemId,
            title: state.title,
            databaseKey: state.databaseKey,
            fields: state.fields.map {
                SempReviewField(key: $0.key, label: $0.label, before: $0.before, after: $0.after)
            },
            canRevert: state.canRevert,
            isReverting: state.reverting,
            isReverted: state.reverted,
            conflicts: Int(state.conflicts),
            revertFailed: state.revertFailed
        )
    }

    static func action(_ action: SempReviewAction) -> any SharedSDK.SempReviewAction {
        switch action {
        case .retry: SharedSDK.SempReviewActionRetry.shared
        case .revert: SharedSDK.SempReviewActionRevert.shared
        case .done: SharedSDK.SempReviewActionDone.shared
        case .left(let itemId): SharedSDK.SempReviewActionLeft(itemId: itemId)
        }
    }
}

// MARK: - SempReviewPhase
extension SempReviewPhase {

    init(_ phase: SharedSDK.SempReviewPhase, failure: SharedSDK.FailureKind?) {
        switch phase {
        case .hidden: self = .hidden
        case .loading: self = .loading
        case .ready: self = .ready
        case .error: self = .failure(failure.map(FailureKind.init))
        }
    }
}
