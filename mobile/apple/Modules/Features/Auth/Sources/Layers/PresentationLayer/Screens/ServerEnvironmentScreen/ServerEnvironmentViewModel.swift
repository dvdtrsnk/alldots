import Combine
import CoreKit
import Foundation

/// Thin adapter between the debug menu and its shared screen model: republishes the state and forwards the picked
/// deployment. It owns the model; releasing it closes the shared ViewModel behind the model.
@MainActor
final class ServerEnvironmentViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any ServerEnvironmentScreenModel

    // MARK: - Published Properties
    @Published private(set) var state: ServerEnvironmentState

    // MARK: - Init
    init(model: any ServerEnvironmentScreenModel) {
        self.model = model
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state until the screen's task is cancelled.
    func observe() async {
        await model.observe(onState: { [weak self] in self?.state = $0 })
    }

    func select(_ environment: ServerEnvironment) {
        model.send(.select(environment))
    }
}
