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

    /// Changes the settings with `action` and writes them at once: a page has no button that ends its editing. The
    /// shared ViewModel takes no change of the settings while it writes, so one made then waits for it.
    func setting(_ action: SleepAction) {
        guard currentState.saving else { return write(action, .commitSettings) }
        Task { @MainActor in
            for _ in 0..<300 where currentState.saving {
                try? await Task.sleep(for: .milliseconds(50))
            }
            write(action, .commitSettings)
        }
    }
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
