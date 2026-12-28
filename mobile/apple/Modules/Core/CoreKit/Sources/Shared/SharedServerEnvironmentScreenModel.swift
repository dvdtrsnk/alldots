@preconcurrency internal import SharedSDK

/// The Kotlin `ServerEnvironmentViewModel` as a `ServerEnvironmentScreenModel`. Releasing the bridge closes the Kotlin
/// ViewModel.
@MainActor
final class SharedServerEnvironmentScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.ServerEnvironmentViewModel
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.ServerEnvironmentViewModel) {
        self.viewModel = viewModel
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedServerEnvironmentScreenModel: ScreenModel {

    var state: ServerEnvironmentState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<ServerEnvironmentState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    /// The Kotlin ViewModel's effect type is `Nothing`, so the stream has no elements.
    func effects() -> AsyncStream<Never> {
        AsyncStream { $0.finish() }
    }

    func send(_ action: ServerEnvironmentAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedServerEnvironmentScreenModel {

    static func state(_ state: SharedSDK.ServerEnvironmentState) -> ServerEnvironmentState {
        let isSwitching = switch state.phase {
        case .ready: false
        case .switching: true
        }
        return ServerEnvironmentState(selected: environment(state.selected), isSwitching: isSwitching)
    }

    static func action(_ action: ServerEnvironmentAction) -> any SharedSDK.ServerEnvironmentAction {
        switch action {
        case .select(let environment): SharedSDK.ServerEnvironmentActionSelect(environment: shared(environment))
        }
    }

    static func environment(_ environment: SharedSDK.ServerEnvironment) -> ServerEnvironment {
        switch environment {
        case .production: .production
        case .development: .development
        case .preview: .preview
        }
    }

    static func shared(_ environment: ServerEnvironment) -> SharedSDK.ServerEnvironment {
        switch environment {
        case .production: .production
        case .development: .development
        case .preview: .preview
        }
    }
}
