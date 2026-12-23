import CoreKit
import MacKit
import SwiftUI

typealias SleepStore = ScreenStore<SleepState, SleepAction, Never>

// MARK: - Writing
extension ScreenStore where State == SleepState, Action == SleepAction {

    /// Sends `actions`, the last of which writes and outlives the page.
    func write(_ actions: SleepAction...) {
        actions.dropLast().forEach(send)
        if let last = actions.last { send(last) { $0.saving } }
    }

    /// Changes the settings with `action` and writes them at once: a page has no button that ends its editing.
    /// `action` is made when it is sent, so one that builds on the current state sees what the changes before it did.
    func setting(_ action: @autoclosure @escaping () -> SleepAction) {
        inTurn { self.write(action(), .commitSettings) }
    }

    /// Puts the night back to its plan.
    func resetNight() {
        inTurn { self.write(.resetNight) }
    }

    /// Runs `write` as soon as nothing is being written. The shared ViewModel takes neither a change of the settings
    /// nor the way back to the plan while it writes, so one made then waits, in the order they were made. Every write
    /// ends by the time limit of its request.
    private func inTurn(_ write: @escaping @MainActor () -> Void) {
        let store = ObjectIdentifier(self)
        guard currentState.saving || SleepTurns.waiting[store] != nil else { return write() }
        SleepTurns.waiting[store, default: []].append(write)
        guard SleepTurns.waiting[store]?.count == 1 else { return }
        Task { @MainActor in
            while let next = SleepTurns.waiting[store]?.first {
                while currentState.saving { try? await Task.sleep(for: .milliseconds(50)) }
                next()
                SleepTurns.waiting[store]?.removeFirst()
            }
            SleepTurns.waiting[store] = nil
        }
    }
}

/// The changes that wait for a running write, by the store they belong to. The task that sends them keeps the store.
@MainActor
private enum SleepTurns {

    static var waiting: [ObjectIdentifier: [@MainActor () -> Void]] = [:]
}

// MARK: - Failure
extension SleepState {

    /// What the bar at the bottom says after a change that was not saved.
    var failureText: String? {
        guard saveFailed else { return nil }
        return "\(String(localized: "sleep.save.failed", bundle: .module)). \(saveFailure.macMessage)"
    }
}

// MARK: - Bindings
enum SleepBindings {

    /// A binding that shows `value` and reports a change instead of storing it, so a control always shows the shared
    /// state.
    @MainActor
    static func showing<Value: Sendable>(
        _ value: Value,
        onChange: @escaping @MainActor (Value) -> Void
    ) -> Binding<Value> {
        Binding(get: { value }, set: { onChange($0) })
    }
}
