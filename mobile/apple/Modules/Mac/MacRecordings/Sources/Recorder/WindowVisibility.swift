import AppKit
import Combine
import SwiftUI

/// Tells whether anything of the window this view is in can be seen.
struct WindowVisibility: NSViewRepresentable {

    // MARK: - Dependencies
    @Binding var isVisible: Bool

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> VisibilityView { VisibilityView() }

    func updateNSView(_ view: VisibilityView, context: Context) {
        view.report = { isVisible = $0 }
    }

    // MARK: - View
    final class VisibilityView: NSView {

        // MARK: - Properties
        var report: (@MainActor (Bool) -> Void)?
        private var observation: AnyCancellable?

        // MARK: - NSView
        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            observation = window.map { window in
                NotificationCenter.default
                    .publisher(for: NSWindow.didChangeOcclusionStateNotification, object: window)
                    .sink { [weak self] _ in MainActor.assumeIsolated { self?.changed() } }
            }
        }

        // MARK: - Private
        private func changed() {
            report?(window?.occlusionState.contains(.visible) ?? false)
        }
    }
}
