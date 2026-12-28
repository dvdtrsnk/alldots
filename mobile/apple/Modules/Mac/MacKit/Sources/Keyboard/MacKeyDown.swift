import AppKit
import SwiftUI

/// A key pressed on a page.
public struct MacKeyPress: Equatable, Sendable {

    // MARK: - Key
    public enum Key: Equatable, Sendable {

        case upArrow, downArrow, leftArrow, rightArrow
        case `return`, escape, space, tab, delete, home, end, pageUp, pageDown
        /// A printable key as typed without modifiers, in lower case.
        case character(String)
    }

    // MARK: - Properties
    public let key: Key
    public let isShift: Bool
    public let isCommand: Bool
    public let isOption: Bool
    public let isControl: Bool
    /// Whether the key is held down and this is not its first press.
    let isRepeat: Bool
    /// Whether no modifier but Shift is held.
    public var isPlain: Bool { !isCommand && !isOption && !isControl }
    /// Whether the key only moves through what is shown, so that holding it down goes on moving. Any other key acts
    /// once for each press: a held Delete would delete row after row.
    var isMove: Bool {
        switch key {
        case .upArrow, .downArrow, .leftArrow, .rightArrow, .home, .end, .pageUp, .pageDown: true
        case .character(let key): isPlain && ["j", "k"].contains(key)
        case .return, .escape, .space, .tab, .delete: false
        }
    }

    // MARK: - Init
    public init(
        _ key: Key,
        isShift: Bool = false,
        isCommand: Bool = false,
        isOption: Bool = false,
        isControl: Bool = false
    ) {
        self.init(
            key, isShift: isShift, isCommand: isCommand, isOption: isOption, isControl: isControl, isRepeat: false
        )
    }

    init(_ key: Key, isShift: Bool, isCommand: Bool, isOption: Bool, isControl: Bool, isRepeat: Bool) {
        self.key = key
        self.isShift = isShift
        self.isCommand = isCommand
        self.isOption = isOption
        self.isControl = isControl
        self.isRepeat = isRepeat
    }

    init?(event: NSEvent) {
        guard let key = Self.key(of: event) else { return nil }
        let flags = event.modifierFlags
        self.init(
            key,
            isShift: flags.contains(.shift),
            isCommand: flags.contains(.command),
            isOption: flags.contains(.option),
            isControl: flags.contains(.control),
            isRepeat: event.isARepeat
        )
    }

    private static let special: [UInt16: Key] = [
        126: .upArrow, 125: .downArrow, 123: .leftArrow, 124: .rightArrow, 36: .return, 76: .return, 53: .escape,
        49: .space, 48: .tab, 51: .delete, 117: .delete, 115: .home, 119: .end, 116: .pageUp, 121: .pageDown
    ]

    private static func key(of event: NSEvent) -> Key? {
        if let key = special[event.keyCode] { return key }
        guard let typed = event.charactersIgnoringModifiers?.lowercased(), !typed.isEmpty else { return nil }
        return .character(typed)
    }
}

/// A view that takes the focus to let its text be selected but takes no typing, though AppKit sees it as a text input:
/// a web view that shows a message. Single keys pressed in it reach the page.
public protocol MacReadOnlyText: AnyObject {}

// MARK: - Modifier
extension View {

    /// Hands the keys pressed while this page is in front to `handle`, which answers whether it used the key. Nothing
    /// has to have the focus. Keys typed into a text (a `MacReadOnlyText` takes only those with ⌘), and keys pressed
    /// while a sheet, a popover or a panel of the shell is open or the page is behind another tab, never arrive. A key
    /// held down arrives again only when it moves.
    /// `isEnabled` is for a page with several lists, of which one takes the keys.
    public func onMacKeyDown(
        isEnabled: Bool = true,
        _ handle: @escaping @MainActor (MacKeyPress) -> Bool
    ) -> some View {
        background { MacKeyDownReader(isEnabled: isEnabled, handle: handle).accessibilityHidden(true) }
    }
}

private struct MacKeyDownReader: NSViewRepresentable {

    let isEnabled: Bool
    let handle: @MainActor (MacKeyPress) -> Bool
    @Environment(\.macPageIsCovered)
    private var isCovered

    func makeNSView(context: Context) -> MacKeyDownView { MacKeyDownView() }

    func updateNSView(_ view: MacKeyDownView, context: Context) {
        let isListening = isEnabled && !isCovered
        view.handle = isListening ? handle : nil
    }
}

/// Listens to the key events of its window while it is in one.
final class MacKeyDownView: NSView {

    // MARK: - Properties
    var handle: (@MainActor (MacKeyPress) -> Bool)?
    private var monitor: Any?

    // MARK: - NSView
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window == nil {
            stop()
        } else if monitor == nil {
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                MainActor.assumeIsolated { self?.takes(event) ?? false } ? nil : event
            }
        }
    }

    isolated deinit { stop() }

    /// Whether the focused view `responder` has a use of its own for the key.
    static func isTaken(_ press: MacKeyPress, by responder: NSResponder?) -> Bool {
        if responder is any MacReadOnlyText { return press.isCommand }
        return responder is any NSTextInputClient
    }

    // MARK: - Private
    private func stop() {
        monitor.map(NSEvent.removeMonitor)
        monitor = nil
    }

    private func takes(_ event: NSEvent) -> Bool {
        guard
            let handle, let window, event.window === window, window.isKeyWindow, window.attachedSheet == nil,
            !window.hasOpenPopover, !isHiddenOrHasHiddenAncestor, let press = MacKeyPress(event: event),
            !Self.isTaken(press, by: window.firstResponder)
        else { return false }
        return Self.hand(press, to: handle)
    }

    /// The repeats of a key that does not move are used up here, so that nothing else takes them either.
    static func hand(_ press: MacKeyPress, to handle: @MainActor (MacKeyPress) -> Bool) -> Bool {
        if press.isRepeat, !press.isMove { return true }
        return handle(press)
    }
}

// MARK: - Popover
extension NSWindow {

    /// A popover without a focused control leaves the window under it key, whose keys are still not the page's.
    public var hasOpenPopover: Bool {
        childWindows?.contains { $0.isVisible && String(describing: type(of: $0)).contains("Popover") } ?? false
    }
}
