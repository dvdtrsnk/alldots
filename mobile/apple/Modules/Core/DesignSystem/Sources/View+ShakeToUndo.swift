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
                center.addObserver(self, selector: #selector(takeResponder), name: name, object: nil)
            }
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { nil }

        deinit {
            NotificationCenter.default.removeObserver(self)
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            takeResponder()
        }

        @objc
        private func takeResponder() {
            DispatchQueue.main.async { [weak self] in
                guard let self, window != nil, !isFirstResponder else { return }
                _ = becomeFirstResponder()
            }
        }
    }
#endif
