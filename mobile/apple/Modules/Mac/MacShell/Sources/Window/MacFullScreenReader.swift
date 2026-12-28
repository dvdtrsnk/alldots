import AppKit
import SwiftUI

/// Tells whether the window this view is in, and no other, fills the screen.
struct MacFullScreenReader: NSViewRepresentable {

    // MARK: - Dependencies
    @Binding var isFullScreen: Bool

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> ReaderView { ReaderView() }

    func updateNSView(_ view: ReaderView, context: Context) {
        view.changed = { if isFullScreen != $0 { isFullScreen = $0 } }
    }

    final class ReaderView: NSView {

        // MARK: - Properties
        var changed: (Bool) -> Void = { _ in }
        private weak var followed: NSWindow?

        // MARK: - NSView
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            guard window !== followed else { return }
            let center = NotificationCenter.default
            center.removeObserver(self)
            followed = window
            guard let window else { return }
            center.addObserver(
                self, selector: #selector(entered), name: NSWindow.didEnterFullScreenNotification, object: window
            )
            center.addObserver(
                self, selector: #selector(left), name: NSWindow.willExitFullScreenNotification, object: window
            )
            let isFullScreen = window.styleMask.contains(.fullScreen)
            DispatchQueue.main.async { [weak self] in self?.changed(isFullScreen) }
        }

        // MARK: - Private
        @objc
        private func entered() { changed(true) }

        @objc
        private func left() { changed(false) }
    }
}
