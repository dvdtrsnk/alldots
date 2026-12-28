import AppKit
import SwiftUI

/// Takes the keyboard for a popover without a field, whose keys would otherwise go to the page under it, and hands the
/// arrows and Return to `handle`. Every other key keeps its meaning, so Escape closes the popover.
struct PopoverKeys: NSViewRepresentable {

    // MARK: - Key
    enum Key: Equatable {

        case left, right, upward, downward, `return`
    }

    // MARK: - Dependencies
    let handle: @MainActor (Key) -> Void

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> PopoverKeysView { PopoverKeysView() }

    func updateNSView(_ view: PopoverKeysView, context: Context) { view.handle = handle }
}

final class PopoverKeysView: NSView {

    // MARK: - Properties
    var handle: (@MainActor (PopoverKeys.Key) -> Void)?
    private static let keys: [UInt16: PopoverKeys.Key] = [
        123: .left, 124: .right, 126: .upward, 125: .downward, 36: .return, 76: .return
    ]

    // MARK: - NSView
    override var acceptsFirstResponder: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        // The popover is on screen, and can take the keyboard, a turn later.
        Task { @MainActor [weak self] in
            guard let self, let window else { return }
            window.makeKey()
            window.makeFirstResponder(self)
        }
    }

    override func keyDown(with event: NSEvent) {
        if let key = Self.keys[event.keyCode] { handle?(key) } else { super.keyDown(with: event) }
    }

    override func cancelOperation(_ sender: Any?) { window?.performClose(sender) }
}
