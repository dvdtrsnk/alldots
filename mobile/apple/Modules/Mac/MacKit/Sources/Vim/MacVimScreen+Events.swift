import AppKit

// MARK: - Scrolling, clicks, keys and menu commands
extension MacVimScreen {

    // MARK: - Scrolling
    /// Scrolls down by `distance` points, up for a negative one. Answers whether there was anywhere to go.
    static func scroll(_ scrollView: NSScrollView, by distance: CGFloat) -> Bool {
        let clip = scrollView.contentView
        guard let document = scrollView.documentView else { return false }
        let insets = scrollView.contentInsets
        let origin = clip.bounds.origin
        let lowest = -insets.top
        let highest = max(document.frame.height + insets.bottom - clip.bounds.height, lowest)
        // Down is a greater `y` in a flipped clip view, and a smaller one otherwise.
        let target = min(max(origin.y + (clip.isFlipped ? distance : -distance), lowest), highest)
        guard abs(target - origin.y) > 0.5 else { return false }
        clip.scroll(to: NSPoint(x: origin.x, y: target))
        scrollView.reflectScrolledClipView(clip)
        return true
    }

    /// Scrolls no further to the side than `frame` of the content needs to be seen.
    static func scroll(_ scrollView: NSScrollView, sidewaysTo frame: NSRect) {
        let clip = scrollView.contentView
        let visible = clip.bounds
        var left = visible.origin.x
        if frame.maxX > visible.maxX { left = frame.maxX - visible.width + 8 }
        if frame.minX < left { left = frame.minX - 8 }
        let widest = max((scrollView.documentView?.frame.width ?? 0) - visible.width, 0)
        left = min(max(left, 0), widest)
        guard abs(left - visible.origin.x) > 0.5 else { return }
        clip.scroll(to: NSPoint(x: left, y: visible.origin.y))
        scrollView.reflectScrolledClipView(clip)
    }

    /// A click in the middle of the element, posted so that a view that tracks the mouse gets its release.
    static func click(
        _ element: MacVimElement, in window: NSWindow, count: Int, flags: NSEvent.ModifierFlags, isRight: Bool = false
    ) {
        let point = window.convertPoint(fromScreen: element.currentFrame.center)
        for number in 1...count {
            let types: [NSEvent.EventType] = isRight
                ? [.rightMouseDown, .rightMouseUp] : [.leftMouseDown, .leftMouseUp]
            for type in types {
                guard let event = NSEvent.mouseEvent(
                    with: type, location: point, modifierFlags: flags,
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                    eventNumber: 0, clickCount: number, pressure: 1
                ) else { continue }
                NSApp.postEvent(event, atStart: false)
            }
        }
    }

    /// What is clicked rather than pressed: a field takes the keyboard from a click, and a switch of SwiftUI says it
    /// was pressed and stays as it was.
    static let takesClick: Set<String> = ["AXTextField", "AXTextArea", "AXCheckBox"]
    static let leftBracket: UInt16 = 33
    static let rightBracket: UInt16 = 30
    static let tab: UInt16 = 48

    /// Sends the app a key by its place, as it reads the keys that a national keyboard has elsewhere.
    func send(_ keyCode: UInt16, _ flags: NSEvent.ModifierFlags, to window: NSWindow) -> Bool {
        MacVimController.post(keyCode, flags, to: window)
        return true
    }

    /// Runs the menu command of `shortcut`.
    func press(_ shortcut: MacShortcut, in window: NSWindow) -> Bool {
        guard let item = Self.item(with: shortcut, in: NSApp.mainMenu), let menu = item.menu else { return false }
        menu.update()
        if item.isEnabled { menu.performActionForItem(at: menu.index(of: item)) }
        return true
    }

    static func item(with shortcut: MacShortcut, in menu: NSMenu?) -> NSMenuItem? {
        for item in menu?.items ?? [] {
            if item.keyEquivalent == shortcut.key, item.keyEquivalentModifierMask == shortcut.modifiers { return item }
            if let found = self.item(with: shortcut, in: item.submenu) { return found }
        }
        return nil
    }
}
