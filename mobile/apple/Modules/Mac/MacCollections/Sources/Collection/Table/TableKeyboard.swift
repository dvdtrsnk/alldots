import AppKit
import SwiftUI

/// The table as the view of its window that has the keyboard. Without one the window would give it to its first text
/// field or button each time a popover closes, and the arrows and Return would go there.
@MainActor
final class TableKeyboard {

    fileprivate weak var view: NSView?

    /// Takes the keyboard from whatever has it, a text field included, which saves what was typed.
    func take() {
        guard let view, let window = view.window, window.firstResponder !== view else { return }
        window.makeFirstResponder(view)
    }
}

struct TableKeyboardView: NSViewRepresentable {

    let keyboard: TableKeyboard

    func makeNSView(context: Context) -> NSView {
        let view = ResponderView()
        keyboard.view = view
        return view
    }

    func updateNSView(_ view: NSView, context: Context) {}
}

/// Has the keyboard and draws nothing. The keys themselves reach the table through `onMacKeyDown`.
private final class ResponderView: NSView {

    override var acceptsFirstResponder: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard let window else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.window === window, !self.isHiddenOrHasHiddenAncestor,
                window.firstResponder === window else { return }
            window.makeFirstResponder(self)
        }
    }
}
