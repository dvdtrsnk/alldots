import AppKit
import SwiftUI

/// Where the keyboard of the window is, as the page asks when a command arrives.
@MainActor
final class InboxKeyboard {

    fileprivate(set) weak var page: NSView?

    /// Whether the text being written is beside the page: in the panel at the side, or in the sidebar.
    var isWritingElsewhere: Bool {
        guard let page, let text = page.window?.firstResponder as? NSView, text is any NSTextInputClient else {
            return false
        }
        let middle = page.convert(NSPoint(x: text.bounds.midX, y: text.bounds.midY), from: text).x
        return middle < page.bounds.minX || middle > page.bounds.maxX
    }
}

/// Keeps the single keys of the Inbox with its list.
///
/// AppKit gives the keyboard to the first text field of a window when the window becomes the key one, also after a
/// popover closed. The next key would then be typed into a new capture instead of deciding the card, so a text the
/// person was not writing in before, and did not click, gives the keyboard up again. So does a text when the person
/// clicks beside it.
///
/// It also tells where the person works: the panel at the side of a page is part of the same window, and Return or
/// Delete pressed after a click in it must not decide the card beside it.
struct InboxKeyboardKeeper: NSViewRepresentable {

    let keyboard: InboxKeyboard
    /// Called with whether a click was at the trailing side of this view, in the panel.
    let onClick: @MainActor (Bool) -> Void

    func makeNSView(context: Context) -> InboxKeyboardKeeperView {
        let view = InboxKeyboardKeeperView()
        keyboard.page = view
        return view
    }

    func updateNSView(_ view: InboxKeyboardKeeperView, context: Context) { view.onClick = onClick }
}

final class InboxKeyboardKeeperView: NSView {

    // MARK: - Properties
    var onClick: (@MainActor (Bool) -> Void)?
    private var monitor: Any?
    private var watching: Task<Void, Never>?
    private var observers: [any NSObjectProtocol] = []
    /// Whether the person wrote in a text when the window stopped being the key one.
    private var wasWriting = false
    /// The popover of this window that is closing.
    private weak var closing: NSPopover?

    // MARK: - NSView
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        stop()
        guard let window else { return }
        let events: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .keyDown]
        monitor = NSEvent.addLocalMonitorForEvents(matching: events) { [weak self] event in
            MainActor.assumeIsolated { self?.read(event) }
            return event
        }
        observe(NSWindow.didResignKeyNotification, of: window) { $0.wasWriting = $0.isWriting }
        observe(NSWindow.didBecomeKeyNotification, of: window) { $0.became() }
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(willClose), name: NSPopover.willCloseNotification, object: nil)
        center.addObserver(self, selector: #selector(didClose), name: NSPopover.didCloseNotification, object: nil)
        became()
    }

    private func observe(
        _ name: Notification.Name,
        of window: NSWindow,
        _ react: @escaping @MainActor (InboxKeyboardKeeperView) -> Void
    ) {
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: name, object: window, queue: nil) { [weak self] _ in
            MainActor.assumeIsolated { if let self { react(self) } }
        })
    }

    isolated deinit { stop() }

    // MARK: - Popovers
    @objc
    private func willClose(_ notification: Notification) {
        guard let popover = notification.object as? NSPopover, let window,
              popover.contentViewController?.view.window?.parent === window else { return }
        // A closed popover no longer tells which window it was in.
        closing = popover
    }

    @objc
    private func didClose(_ notification: Notification) {
        guard let closing, notification.object as? NSPopover === closing else { return }
        self.closing = nil
        // Whatever had the keyboard while the popover was open, nobody writes in the page when it closed.
        wasWriting = false
        became()
    }

    // MARK: - Private
    private func stop() {
        watching?.cancel()
        monitor.map(NSEvent.removeMonitor)
        monitor = nil
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        for name in [NSPopover.willCloseNotification, NSPopover.didCloseNotification] {
            NotificationCenter.default.removeObserver(self, name: name, object: nil)
        }
    }

    private var isWriting: Bool { window?.firstResponder is any NSTextInputClient }

    private func read(_ event: NSEvent) {
        watching?.cancel()
        guard event.type != .keyDown, event.window === window, !isHiddenOrHasHiddenAncestor else { return }
        let point = convert(event.locationInWindow, from: nil)
        onClick?(point.x > bounds.maxX)
        // A click beside the text ends the writing, so the keys are those of the list again.
        if isWriting, bounds.contains(point), !isText(at: event) { window?.makeFirstResponder(nil) }
    }

    private func became() {
        guard !wasWriting, !clicksText else { return }
        watching?.cancel()
        // The text field gets the keyboard some time after the window does, once a popover faded away. A key or a
        // click of the person ends the watch: what gets the keyboard then was asked for.
        watching = Task { [weak self] in
            for _ in 0..<30 {
                guard (try? await Task.sleep(for: .milliseconds(20))) != nil, let self else { return }
                if isWriting, !isHiddenOrHasHiddenAncestor { window?.makeFirstResponder(nil) }
            }
        }
    }

    /// Whether the window became the key one through a click into a text.
    private var clicksText: Bool {
        guard let event = NSApp.currentEvent, event.type == .leftMouseDown, event.window === window else {
            return false
        }
        return isText(at: event)
    }

    private func isText(at event: NSEvent) -> Bool {
        guard let content = window?.contentView else { return false }
        let hit = content.hitTest(content.superview?.convert(event.locationInWindow, from: nil) ?? .zero)
        return hit is any NSTextInputClient || hit is NSTextField
    }
}
