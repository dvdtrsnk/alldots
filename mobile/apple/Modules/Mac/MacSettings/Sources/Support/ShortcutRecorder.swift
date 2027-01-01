import AppKit
import Combine
import MacKit

/// Takes the next keys pressed in the window it was started in as the keys of one command, before the menu bar sees
/// them.
@MainActor
final class ShortcutRecorder: ObservableObject {

    enum Note: Equatable {

        /// The pressed keys are the system's or would be typed into a text.
        case reserved(MacAppAction)
        /// The keys were another command's, which has none now.
        case took(MacAppAction, from: MacAppAction)
    }

    // MARK: - Published Properties
    /// The command that waits for keys.
    @Published private(set) var action: MacAppAction?
    @Published private(set) var note: Note?

    // MARK: - Properties
    private var monitor: Any?
    private weak var window: NSWindow?

    // MARK: - Methods
    func start(_ action: MacAppAction, in store: MacShortcutStore, window: NSWindow? = NSApp.keyWindow) {
        stop()
        note = nil
        self.action = action
        self.window = window
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            MainActor.assumeIsolated { self?.takes(event, in: store) ?? false } ? nil : event
        }
    }

    func stop() {
        monitor.map(NSEvent.removeMonitor)
        monitor = nil
        action = nil
    }

    /// Whether `event` was for the recording; a key of another window ends it instead.
    func takes(_ event: NSEvent, in store: MacShortcutStore) -> Bool {
        guard let action else { return false }
        guard event.window === window else {
            stop()
            return false
        }
        let bare = event.modifierFlags.isDisjoint(with: [.command, .control, .option, .shift])
        if bare, event.keyCode == 53 {
            note = nil
            stop()
            return true
        }
        if bare, event.keyCode == 51 {
            store.set(nil, for: action)
            stop()
            return true
        }
        guard let pressed = MacShortcut(event: event) else { return true }
        guard !MacShortcutStore.isReserved(pressed) else {
            note = .reserved(action)
            return true
        }
        let owner = store.action(for: pressed)
        store.set(pressed, for: action)
        note = owner.flatMap { $0 == action ? nil : .took(action, from: $0) }
        stop()
        return true
    }
}
