import AppKit
import SwiftUI

/// The table as the view of its window that has the keyboard. Without one the window would give it to its first text
/// field or button each time a popover closes, and the arrows and Return would go there.
@MainActor
final class TableKeyboard {

    fileprivate weak var view: ResponderView?

    /// Whether the keys are meant for the table: not after a click beside it, in the peek, the Semp panel or the
    /// sidebar, whose buttons take no focus that would tell.
    var isInUse: Bool { view?.isInUse ?? true }

    /// Takes the keyboard from whatever has it, a text field included, which saves what was typed.
    func take() {
        guard let view, let window = view.window, window.firstResponder !== view else { return }
        window.makeFirstResponder(view)
    }
}

struct TableKeyboardView: NSViewRepresentable {

    let keyboard: TableKeyboard

    func makeNSView(context: Context) -> ResponderView {
        let view = ResponderView()
        keyboard.view = view
        return view
    }

    func updateNSView(_ view: ResponderView, context: Context) {}
}

/// Has the keyboard and draws nothing. The keys themselves reach the table through `onMacKeyDown`.
final class ResponderView: NSView {

    // MARK: - Properties
    private(set) var isInUse = true
    private var monitor: Any?

    // MARK: - NSView
    override var acceptsFirstResponder: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard let window else { return stop() }
        if monitor == nil {
            let clicks: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown]
            monitor = NSEvent.addLocalMonitorForEvents(matching: clicks) { [weak self] event in
                MainActor.assumeIsolated { self?.follow(event) }
                return event
            }
        }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.window === window, !self.isHiddenOrHasHiddenAncestor,
                window.firstResponder === window else { return }
            window.makeFirstResponder(self)
        }
    }

    isolated deinit { stop() }

    // MARK: - Private
    private func follow(_ event: NSEvent) {
        guard event.window === window else { return }
        let place = convert(event.locationInWindow, from: nil)
        isInUse = place.x >= bounds.minX && place.x < bounds.maxX
    }

    private func stop() {
        monitor.map(NSEvent.removeMonitor)
        monitor = nil
    }
}
