import AppKit
import SwiftUI

/// An empty part of the window's top that moves the window, and zooms or minimizes it on a double click as the person
/// set in the system. The window itself does not move by its title bar, whose place the tabs take.
struct MacWindowDragArea: NSViewRepresentable {

    func makeNSView(context: Context) -> NSView { DragView() }

    func updateNSView(_ view: NSView, context: Context) {}

    private final class DragView: NSView {

        override func mouseDown(with event: NSEvent) {
            guard event.clickCount == 2 else { return drag(with: event) }
            switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
            case "Minimize": window?.performMiniaturize(nil)
            case "None": break
            default: window?.performZoom(nil)
            }
        }

        /// The window does not move by its title bar, which would take the drags of the tabs, but here it does.
        private func drag(with event: NSEvent) {
            window?.isMovable = true
            window?.performDrag(with: event)
            window?.isMovable = false
        }

        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    }
}
