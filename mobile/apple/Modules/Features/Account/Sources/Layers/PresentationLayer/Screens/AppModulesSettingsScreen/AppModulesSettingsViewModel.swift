import Combine
import CoreKit
import Foundation

/// Thin adapter between the app modules settings and their shared screen model: republishes the state, forwards
/// intents, asks before an app module is switched off and keeps the failure of a change that did not go through until
/// the person has seen it. It owns the model; releasing it closes the shared ViewModel behind the model.
@MainActor
final class AppModulesSettingsViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any AppModulesSettingsScreenModel
    private let router: any AccountRouting

    // MARK: - Published Properties
    @Published private(set) var state: AppModulesSettingsState
    /// The app module the person asked to switch off and has not yet confirmed or cancelled.
    @Published private(set) var confirmingOff: AppModuleKey?
    /// Why the last change did not go through; the shared ViewModel has put the switch back.
    @Published private(set) var failure: Failed?

    // MARK: - Init
    init(model: any AppModulesSettingsScreenModel, router: any AccountRouting) {
        self.model = model
        self.router = router
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state and keeps shared failures until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] in self?.show($0) }
        )
    }

    func retry() {
        model.send(.retry)
    }

    /// Switching an app module on is sent at once; switching one off waits for `confirmOff()`.
    func set(_ key: AppModuleKey, enabled: Bool) {
        if enabled {
            model.send(.toggle(key, enabled: true))
        } else {
            confirmingOff = key
        }
    }

    func confirmOff() {
        guard let key = confirmingOff else { return }
        confirmingOff = nil
        model.send(.toggle(key, enabled: false))
    }

    func cancelOff() {
        confirmingOff = nil
    }

    func openAppBlockingSettings() {
        router.showAppBlockingSettings()
    }

    func dismissFailure() {
        failure = nil
    }
}

// MARK: - Private
private extension AppModulesSettingsViewModel {

    func show(_ effect: AppModulesSettingsEffect) {
        switch effect {
        case .failed(let kind): failure = Failed(kind: kind)
        }
    }
}
