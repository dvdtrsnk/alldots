import SwiftUI

// MARK: - Shake to undo
extension View {

    /// Lets a shake of the phone reach the window's undo manager. UIKit hands a shake to the first responder, and a
    /// SwiftUI screen has none, so this keeps an invisible one behind the screen; a text field that is edited takes the
    /// responder while it has the keyboard, and the screen gets it back when the editing ends. On a Mac the Edit menu
    /// and ⌘Z reach the undo manager without it.
    public func shakesToUndo() -> some View {
        #if os(iOS)
            background { ShakeResponder().frame(width: 1, height: 1).accessibilityHidden(true) }
        #else
            self
        #endif
    }
}

#if os(iOS)
    private struct ShakeResponder: UIViewRepresentable {

        func makeUIView(context: Context) -> ShakeResponderView { ShakeResponderView() }

        func updateUIView(_ view: ShakeResponderView, context: Context) {}
    }

    private final class ShakeResponderView: UIView {

        override var canBecomeFirstResponder: Bool { true }

        override init(frame: CGRect) {
            super.init(frame: frame)
            let center = NotificationCenter.default
            for name in [UITextField.textDidEndEditingNotification, UITextView.textDidEndEditingNotification] {
                center.addObserver(self, selector: #selector(editingEnded), name: name, object: nil)
            }
            for name in [UITextField.textDidBeginEditingNotification, UITextView.textDidBeginEditingNotification] {
                center.addObserver(self, selector: #selector(editingBegan), name: name, object: nil)
            }
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { nil }

        deinit {
            NotificationCenter.default.removeObserver(self)
        }

        /// Whether a text input is being edited: the responder is not taken from one that took the focus as another
        /// let it go, which would take the keyboard down.
        private var isTextEditing = false

        override func didMoveToWindow() {
            super.didMoveToWindow()
            takeResponder()
        }

        @objc
        private func editingBegan() {
            isTextEditing = true
        }

        @objc
        private func editingEnded() {
            isTextEditing = false
            takeResponder()
        }

        private func takeResponder() {
            DispatchQueue.main.async { [weak self] in
                guard let self, window != nil, !isFirstResponder, !isTextEditing else { return }
                _ = becomeFirstResponder()
            }
        }
    }
#endif
