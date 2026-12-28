@preconcurrency internal import SharedSDK

/// The Kotlin `AppModulesSettingsViewModel` as an `AppModulesSettingsScreenModel`. Releasing the bridge closes the
/// Kotlin ViewModel.
@MainActor
final class SharedAppModulesSettingsScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.AppModulesSettingsViewModel
    private let effectQueue: EffectQueue<AppModulesSettingsEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.AppModulesSettingsViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedAppModulesSettingsScreenModel: ScreenModel {

    var state: AppModulesSettingsState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<AppModulesSettingsState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<AppModulesSettingsEffect> {
        effectQueue.stream()
    }

    func send(_ action: AppModulesSettingsAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedAppModulesSettingsScreenModel {

    static func state(_ state: SharedSDK.AppModulesSettingsState) -> AppModulesSettingsState {
        AppModulesSettingsState(
            phase: phase(state.phase),
            failure: state.failure.map(FailureKind.init),
            modules: state.modules.map(module),
            saving: state.saving
        )
    }

    private static func phase(_ phase: SharedSDK.AppModulesSettingsPhase) -> AppModulesSettingsPhase {
        switch phase {
        case .loading: .loading
        case .content: .content
        case .error: .error
        }
    }

    static func module(_ module: SharedSDK.AppModuleSwitch) -> AppModuleSwitch {
        AppModuleSwitch(key: key(module.key), enabled: module.enabled)
    }

    static func key(_ key: SharedSDK.AppModuleKey) -> AppModuleKey {
        switch key {
        case .books: .books
        case .movies: .movies
        case .recipes: .recipes
        case .transcripts: .transcripts
        case .finance: .finance
        case .habits: .habits
        case .appBlocking: .appBlocking
        }
    }

    static func sharedKey(_ key: AppModuleKey) -> SharedSDK.AppModuleKey {
        switch key {
        case .books: .books
        case .movies: .movies
        case .recipes: .recipes
        case .transcripts: .transcripts
        case .finance: .finance
        case .habits: .habits
        case .appBlocking: .appBlocking
        }
    }

    static func effect(_ effect: any SharedSDK.AppModulesSettingsEffect) -> AppModulesSettingsEffect {
        switch onEnum(of: effect) {
        case .failed(let failed): .failed(failed.kind.map(FailureKind.init))
        }
    }

    static func action(_ action: AppModulesSettingsAction) -> any SharedSDK.AppModulesSettingsAction {
        switch action {
        case .retry: SharedSDK.AppModulesSettingsActionRetry.shared
        case .toggle(let key, let enabled):
            SharedSDK.AppModulesSettingsActionToggle(key: sharedKey(key), enabled: enabled)
        }
    }
}
