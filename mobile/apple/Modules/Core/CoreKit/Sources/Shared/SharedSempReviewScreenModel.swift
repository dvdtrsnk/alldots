@preconcurrency internal import SharedSDK

/// The Kotlin `SempReviewViewModel` as a `SempReviewScreenModel`. Releasing the bridge closes the Kotlin ViewModel.
@MainActor
final class SharedSempReviewScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.SempReviewViewModel
    private let effectQueue: EffectQueue<SempReviewEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.SempReviewViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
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

    func effects() -> AsyncStream<SempReviewEffect> {
        effectQueue.stream()
    }

    func send(_ action: SempReviewAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
extension SharedSempReviewScreenModel {

    static func state(_ state: SharedSDK.SempReviewState) -> SempReviewState {
        SempReviewState(
            phase: SempPhase(state.phase, failure: state.failure),
            title: state.title,
            databaseKey: state.databaseKey,
            kind: SempTargetKind(state.kind),
            change: state.change.map(SempChangeType.init),
            fields: state.fields.map {
                SempReviewField(key: $0.key, label: $0.label, before: $0.before, after: $0.after)
            },
            blocks: state.blocks.map {
                SempReviewBlock(mark: SempReviewBlockMark($0.mark), block: NoteEditorBlock($0.block))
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
        }
    }

    static func effect(_ effect: any SharedSDK.SempReviewEffect) -> SempReviewEffect {
        switch onEnum(of: effect) {
        case .close(let close):
            .close(
                itemId: close.itemId,
                databaseKey: close.databaseKey,
                spaceId: close.spaceId,
                itemExists: close.itemExists
            )
        }
    }
}

// MARK: - SempReviewBlockMark
extension SempReviewBlockMark {

    init(_ mark: SharedSDK.SempReviewBlockMark) {
        switch mark {
        case .same: self = .same
        case .added: self = .added
        case .changed: self = .changed
        case .removed: self = .removed
        }
    }
}
