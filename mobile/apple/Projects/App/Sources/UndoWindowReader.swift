#if os(iOS)
import SwiftUI

/// Tells the registrar the window the scene's content is in, which SwiftUI has no value for.
struct UndoWindowReader: UIViewRepresentable {

    let registrar: UndoRegistrar

    func makeUIView(context: Context) -> UndoWindowReaderView { UndoWindowReaderView(registrar: registrar) }

    func updateUIView(_ view: UndoWindowReaderView, context: Context) {}
}

final class UndoWindowReaderView: UIView {

    private let registrar: UndoRegistrar

    init(registrar: UndoRegistrar) {
        self.registrar = registrar
        super.init(frame: .zero)
        isUserInteractionEnabled = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    /// A full-screen cover takes the content out of its window, which stays the scene's.
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if let window { registrar.window = window }
    }
}
#endif
