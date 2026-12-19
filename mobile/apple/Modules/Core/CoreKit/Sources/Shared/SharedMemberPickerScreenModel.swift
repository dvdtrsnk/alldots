@preconcurrency internal import SharedSDK

/// The Kotlin `MemberPickerViewModel` as a `MemberPickerScreenModel`. Releasing the bridge closes the Kotlin
/// ViewModel.
@MainActor
final class SharedMemberPickerScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.MemberPickerViewModel
    private let effectQueue: EffectQueue<MemberPickerEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.MemberPickerViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedMemberPickerScreenModel: ScreenModel {

    var state: MemberPickerState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<MemberPickerState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<MemberPickerEffect> {
        effectQueue.stream()
    }

    func send(_ action: MemberPickerAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedMemberPickerScreenModel {

    static func state(_ state: SharedSDK.MemberPickerState) -> MemberPickerState {
        let phase: MemberPickerPhase
        switch state.phase {
        case .loading: phase = .loading
        case .content: phase = .content
        case .error: phase = .error
        }
        return MemberPickerState(
            phase: phase,
            failure: state.failure.map(FailureKind.init),
            rows: state.rows.map { MemberPickerRow(member: MemberView($0.member), chosen: $0.chosen) }
        )
    }

    static func action(_ action: MemberPickerAction) -> any SharedSDK.MemberPickerAction {
        switch action {
        case .retry: SharedSDK.MemberPickerActionRetry.shared
        case .toggle(let userId): SharedSDK.MemberPickerActionToggle(userId: userId)
        case .confirm: SharedSDK.MemberPickerActionConfirm.shared
        }
    }

    static func effect(_ effect: any SharedSDK.MemberPickerEffect) -> MemberPickerEffect {
        switch onEnum(of: effect) {
        case .confirmed(let confirmed): .confirmed(confirmed.userIds)
        }
    }
}
