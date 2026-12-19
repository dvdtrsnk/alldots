import Combine
import CoreKit
import Foundation

/// Thin adapter between the App blocking settings and their shared screen model: republishes the state, forwards the
/// choices and tells the screen to leave when the app module is switched off. It owns the model; releasing it
/// closes the shared ViewModel behind the model.
@MainActor
final class AppBlockingSettingsViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any AppBlockingSettingsScreenModel

    // MARK: - Published Properties
    @Published private(set) var state: AppBlockingSettingsState
    /// Whether the app module was switched off, which ends the screen.
    @Published private(set) var isClosing = false

    // MARK: - Init
    init(model: any AppBlockingSettingsScreenModel) {
        self.model = model
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state and effects until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] effect in
                switch effect {
                case .close: self?.isClosing = true
                }
            }
        )
    }

    func retry() {
        model.send(.retry)
    }

    func setLandingPage(_ page: AppBlockingLandingPage) {
        model.send(.setLandingPage(page))
    }

    func setWaitSeconds(_ seconds: Int) {
        model.send(.setWaitSeconds(seconds))
    }

    func setReturnMinutes(_ minutes: Int) {
        model.send(.setReturnMinutes(minutes))
    }

    func setAllowSkip(_ allowed: Bool) {
        model.send(.setAllowSkip(allowed))
    }
}
