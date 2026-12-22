import CoreKit
import MacKit
import SwiftUI

typealias SleepStore = ScreenStore<SleepState, SleepAction, Never>

// MARK: - Writing
extension ScreenStore where State == SleepState, Action == SleepAction {

    /// Sends `actions`, the last of which writes, and keeps the store until the write is over: closing the page would
    /// otherwise release the shared ViewModel and end the write with it.
    func write(_ actions: SleepAction...) {
        actions.forEach(send)
        Task { @MainActor in
            for _ in 0..<150 where currentState.saving {
                try? await Task.sleep(for: .milliseconds(100))
            }
        }
    }

    /// Changes the settings with `action` and writes them at once: a page has no button that ends its editing.
    func setting(_ action: SleepAction) {
        write(action, .commitSettings)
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
    static func showing<Value>(_ value: Value, onChange: @escaping (Value) -> Void) -> Binding<Value> {
        Binding(get: { value }, set: { onChange($0) })
    }
}
