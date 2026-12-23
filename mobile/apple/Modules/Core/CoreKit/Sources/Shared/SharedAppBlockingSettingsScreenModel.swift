@preconcurrency internal import SharedSDK

/// The Kotlin `AppBlockingSettingsViewModel` as an `AppBlockingSettingsScreenModel`. Releasing the bridge closes the
/// Kotlin ViewModel.
@MainActor
final class SharedAppBlockingSettingsScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.AppBlockingSettingsViewModel
    private let effectQueue: EffectQueue<AppBlockingSettingsEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.AppBlockingSettingsViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedAppBlockingSettingsScreenModel: ScreenModel {

    var state: AppBlockingSettingsState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<AppBlockingSettingsState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<AppBlockingSettingsEffect> {
        effectQueue.stream()
    }

    func send(_ action: AppBlockingSettingsAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedAppBlockingSettingsScreenModel {

    static func state(_ state: SharedSDK.AppBlockingSettingsState) -> AppBlockingSettingsState {
        AppBlockingSettingsState(
            phase: phase(state.phase),
            settings: settings(state.settings),
            stats: state.stats.map(stats),
            saveFailed: state.saveFailed,
            failure: state.failure.map(FailureKind.init),
            saving: state.saving
        )
    }

    static func phase(_ phase: SharedSDK.AppBlockingSettingsPhase) -> AppBlockingSettingsPhase {
        switch phase {
        case .loading: .loading
        case .ready: .ready
        case .failed: .failed
        }
    }

    static func settings(_ settings: SharedSDK.AppBlockingSettings) -> AppBlockingSettings {
        AppBlockingSettings(
            landingPage: landingPage(settings.landingPage),
            waitSeconds: Int(settings.waitSeconds),
            returnMinutes: Int(settings.returnMinutes),
            allowSkip: settings.allowSkip
        )
    }

    static func stats(_ stats: SharedSDK.AppBlockingStats) -> AppBlockingStats {
        AppBlockingStats(
            pauses: Int(stats.pauses),
            resisted: Int(stats.resisted),
            resistedSeconds: Int(stats.resistedSeconds)
        )
    }

    static func landingPage(_ page: SharedSDK.AppBlockingLandingPage) -> AppBlockingLandingPage {
        switch page {
        case .overview: .overview
        case .calendar: .calendar
        case .journal: .journal
        }
    }

    static func sharedLandingPage(_ page: AppBlockingLandingPage) -> SharedSDK.AppBlockingLandingPage {
        switch page {
        case .overview: .overview
        case .calendar: .calendar
        case .journal: .journal
        }
    }

    static func effect(_ effect: any SharedSDK.AppBlockingSettingsEffect) -> AppBlockingSettingsEffect {
        switch onEnum(of: effect) {
        case .close: .close
        }
    }

    static func action(_ action: AppBlockingSettingsAction) -> any SharedSDK.AppBlockingSettingsAction {
        switch action {
        case .setLandingPage(let page):
            SharedSDK.AppBlockingSettingsActionSetLandingPage(page: sharedLandingPage(page))
        case .setWaitSeconds(let seconds):
            SharedSDK.AppBlockingSettingsActionSetWaitSeconds(seconds: Int32(clamping: seconds))
        case .setReturnMinutes(let minutes):
            SharedSDK.AppBlockingSettingsActionSetReturnMinutes(minutes: Int32(clamping: minutes))
        case .setAllowSkip(let allowed):
            SharedSDK.AppBlockingSettingsActionSetAllowSkip(allowed: allowed)
        case .retry: SharedSDK.AppBlockingSettingsActionRetry.shared
        }
    }
}
