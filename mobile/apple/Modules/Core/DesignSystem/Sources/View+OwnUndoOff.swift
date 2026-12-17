import SwiftUI

// MARK: - Own undo off
extension View {

    /// Keeps the text view of a SwiftUI text editor from registering its typing in its own undo manager. The text is
    /// laid out again from shared state after every change, so the manager's typing undo would write against that
    /// state; the changes of the scene are registered in the manager instead (a shake reaches the text view's own).
    public func withoutOwnTextUndo() -> some View {
        #if os(iOS)
            background { OwnUndoSwitch().frame(width: 1, height: 1).accessibilityHidden(true) }
        #else
            self
        #endif
    }
}

#if os(iOS)
    private struct OwnUndoSwitch: UIViewRepresentable {

        func makeUIView(context: Context) -> OwnUndoSwitchView { OwnUndoSwitchView() }

        func updateUIView(_ view: OwnUndoSwitchView, context: Context) {}
    }

    private final class OwnUndoSwitchView: UIView {

        private weak var manager: UndoManager?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window == nil {
                manager?.enableUndoRegistration()
                manager = nil
                return
            }
            DispatchQueue.main.async { [weak self] in self?.pause() }
        }

        private func pause() {
            guard manager == nil, window != nil, let textView = Self.textView(near: self) else { return }
            manager = textView.undoManager
            manager?.removeAllActions()
            manager?.disableUndoRegistration()
        }

        /// The text view next to the switch: the nearest ancestor that holds one.
        private static func textView(near view: UIView) -> UITextView? {
            var ancestor = view.superview
            while let current = ancestor {
                if let found = find(in: current) { return found }
                ancestor = current.superview
            }
            return nil
        }

        private static func find(in view: UIView) -> UITextView? {
            if let textView = view as? UITextView { return textView }
            for child in view.subviews { if let found = find(in: child) { return found } }
            return nil
        }
    }
#endif
