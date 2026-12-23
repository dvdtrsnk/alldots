import AppKit
import SwiftUI

/// The keys that move in a list under a text field that has the keyboard: the arrows, Return, Tab and Escape, taken
/// before the field sees them. A text that is being composed by an input method keeps its keys.
struct MacPanelKeys: NSViewRepresentable {

    // MARK: - Key
    enum Key {

        case previous, next, submit, tab, escape
    }

    // MARK: - Dependencies
    let handle: @MainActor (Key, NSEvent.ModifierFlags) -> Void

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> KeysView { KeysView() }

    func updateNSView(_ view: KeysView, context: Context) { view.handle = handle }

    final class KeysView: NSView {

        // MARK: - Properties
        var handle: (@MainActor (Key, NSEvent.ModifierFlags) -> Void)?
        private var monitor: Any?

        // MARK: - NSView
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            monitor.map(NSEvent.removeMonitor)
            monitor = window == nil ? nil : NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                MainActor.assumeIsolated { self?.takes(event) ?? false } ? nil : event
            }
        }

        isolated deinit { monitor.map(NSEvent.removeMonitor) }

        // MARK: - Private
        private func takes(_ event: NSEvent) -> Bool {
            guard let handle, event.window === window, let key = Self.key(event) else { return false }
            if (window?.firstResponder as? any NSTextInputClient)?.hasMarkedText() == true { return false }
            handle(key, event.modifierFlags)
            return true
        }

        private static func key(_ event: NSEvent) -> Key? {
            switch event.keyCode {
            case 126: .previous
            case 125: .next
            case 36, 76: .submit
            case 48: .tab
            case 53: .escape
            default: nil
            }
        }
    }
}
