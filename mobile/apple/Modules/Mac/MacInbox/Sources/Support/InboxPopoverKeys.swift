import AppKit
import SwiftUI

/// The arrows, Return and Escape of a popover, taken before anything in it sees them. A text that an input method is
/// composing keeps its keys.
struct InboxPopoverKeys: NSViewRepresentable {

    // MARK: - Key
    enum Key {

        case previous, next, left, right, submit, escape
    }

    // MARK: - Dependencies
    /// For a popover without a field, whose keys would go to the page under it.
    var takesFocus = false
    /// Answers whether it used the key.
    let handle: @MainActor (Key) -> Bool

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> InboxPopoverKeysView { InboxPopoverKeysView(takesFocus: takesFocus) }

    func updateNSView(_ view: InboxPopoverKeysView, context: Context) { view.handle = handle }
}

final class InboxPopoverKeysView: NSView {

    // MARK: - Properties
    var handle: (@MainActor (InboxPopoverKeys.Key) -> Bool)?
    private let takesFocus: Bool
    private var monitor: Any?
    private static let keys: [UInt16: InboxPopoverKeys.Key] = [
        126: .previous, 125: .next, 123: .left, 124: .right, 36: .submit, 76: .submit, 53: .escape
    ]

    // MARK: - Init
    init(takesFocus: Bool) {
        self.takesFocus = takesFocus
        super.init(frame: .zero)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - NSView
    override var acceptsFirstResponder: Bool { takesFocus }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        monitor.map(NSEvent.removeMonitor)
        monitor = window == nil ? nil : NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            MainActor.assumeIsolated { self?.takes(event) ?? false } ? nil : event
        }
        guard takesFocus else { return }
        // The popover is on screen, and can take the keyboard, a turn later.
        Task { [weak self] in
            guard let self, let window else { return }
            window.makeKey()
            window.makeFirstResponder(self)
        }
    }

    isolated deinit { monitor.map(NSEvent.removeMonitor) }

    // MARK: - Private
    private func takes(_ event: NSEvent) -> Bool {
        guard let handle, let window, window.isKeyWindow, let key = Self.keys[event.keyCode] else { return false }
        if (window.firstResponder as? any NSTextInputClient)?.hasMarkedText() == true { return false }
        return handle(key)
    }
}
