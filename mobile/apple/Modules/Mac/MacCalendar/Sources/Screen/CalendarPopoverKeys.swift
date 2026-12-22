import AppKit
import SwiftUI

/// Keeps the popover it is in from putting the caret into its first text on its own, where the next key pressed would
/// overwrite it, and closes it with Escape whatever has the focus.
struct CalendarPopoverKeys: NSViewRepresentable {

    /// Escape was pressed: what was typed into a field is kept, as by a click beside the popover.
    let close: @MainActor () -> Void

    func makeNSView(context: Context) -> KeysView { KeysView() }

    func updateNSView(_ view: KeysView, context: Context) { view.close = close }

    final class KeysView: NSView {

        var close: (@MainActor () -> Void)?
        private var monitor: Any?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            monitor.map(NSEvent.removeMonitor)
            monitor = nil
            guard let window else { return }
            DispatchQueue.main.async { [weak window] in window?.makeFirstResponder(nil) }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                let isTaken = MainActor.assumeIsolated { self?.takes(event) ?? false }
                return isTaken ? nil : event
            }
        }

        isolated deinit { monitor.map(NSEvent.removeMonitor) }

        private func takes(_ event: NSEvent) -> Bool {
            NSLog("DBG pop key %d win=%d key=%d", Int(event.keyCode), event.window === window ? 1 : 0, window?.isKeyWindow == true ? 1 : 0)
            // An input method that is composing a letter takes Escape for itself.
            guard event.keyCode == 53, event.window === window, window?.attachedSheet == nil,
                (window?.firstResponder as? NSTextInputClient)?.hasMarkedText() != true
            else { return false }
            close?()
            return true
        }
    }
}
