import Combine
import CoreKit
import Foundation

/// Thin adapter between the sleep sheet and its shared screen model: republishes the state and forwards intents. It
/// owns the model; releasing it closes the shared ViewModel behind the model. The sheet has no effects and routes
/// nowhere: its pages and the wake settings are pushed on its own stack.
@MainActor
final class SleepViewModel: ObservableObject {

    // MARK: - Constants
    /// The write of the settings and the overview read after it each take up to the 30 s request timeout.
    private static let commitWaitLimit = Duration.seconds(90)

    // MARK: - Dependencies
    private let model: any SleepScreenModel

    // MARK: - Published Properties
    @Published private(set) var state: SleepState

    // MARK: - Init
    init(model: any SleepScreenModel) {
        self.model = model
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state until the screen's task is cancelled.
    func observe() async {
        await model.observe { [weak self] in self?.state = $0 }
    }

    func send(_ action: SleepAction) {
        model.send(action)
    }

    /// Writes the settings the person changed and waits, up to a limit, until the write is over. The caller keeps this
    /// view model alive meanwhile, because releasing it closes the shared ViewModel and with it the write.
    func commitSettings() async {
        model.send(.commitSettings)
        let deadline = ContinuousClock.now + Self.commitWaitLimit
        while model.state.saving, ContinuousClock.now < deadline {
            do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
        }
    }

    func discardSettings() {
        model.send(.discardSettings)
    }

    func retry() {
        model.send(.retry)
    }
}
