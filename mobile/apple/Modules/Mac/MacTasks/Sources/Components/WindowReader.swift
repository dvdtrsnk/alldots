import AppKit
import SwiftUI

/// Tells which window a view is put into. It says nothing when the view leaves it.
struct WindowReader: NSViewRepresentable {

    let found: @MainActor (NSWindow) -> Void

    func makeNSView(context: Context) -> NSView { Probe(found: found) }

    func updateNSView(_ view: NSView, context: Context) {}

    private final class Probe: NSView {

        private let found: @MainActor (NSWindow) -> Void

        init(found: @escaping @MainActor (NSWindow) -> Void) {
            self.found = found
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let window { found(window) }
        }
    }
}
