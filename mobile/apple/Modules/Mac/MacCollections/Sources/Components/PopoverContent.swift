import AppKit
import SwiftUI

// MARK: - Escape
extension View {

    /// Runs `action` for Escape pressed in the window this view is in, also while a text field has the focus, whose
    /// editor would keep the key.
    func onEscape(isEnabled: Bool = true, _ action: @escaping @MainActor () -> Void) -> some View {
        background { EscapeReader(action: isEnabled ? action : nil).accessibilityHidden(true) }
    }

    /// Makes this view the content of a popover, which Escape closes whatever in it has the focus.
    func popoverContent() -> some View { modifier(PopoverContent()) }
}

private struct PopoverContent: ViewModifier {

    @Environment(\.dismiss)
    private var dismiss

    func body(content: Content) -> some View {
        content.onEscape { dismiss() }
    }
}

private struct EscapeReader: NSViewRepresentable {

    let action: (@MainActor () -> Void)?

    func makeNSView(context: Context) -> EscapeView { EscapeView() }

    func updateNSView(_ view: EscapeView, context: Context) { view.action = action }
}

private final class EscapeView: NSView {

    // MARK: - Properties
    var action: (@MainActor () -> Void)?
    private var monitor: Any?
    private static let escape: UInt16 = 53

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

    // MARK: - Private
    private func stop() {
        monitor.map(NSEvent.removeMonitor)
        monitor = nil
    }

    private func takes(_ event: NSEvent) -> Bool {
        guard let action, let window, window.isVisible, event.window === window, event.keyCode == Self.escape,
            (window.firstResponder as? NSTextView)?.hasMarkedText() != true
        else { return false }
        action()
        return true
    }
}
