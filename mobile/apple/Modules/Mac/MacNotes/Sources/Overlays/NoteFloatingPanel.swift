import AppKit
import SwiftUI

/// A small panel beside the text, such as the format bar, that never takes the keyboard from it.
final class NoteFloatingPanel: NSPanel {

    // MARK: - Init
    init(_ content: some View) {
        super.init(
            contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true
        )
        let host = NoteFloatingHost(rootView: AnyView(content))
        host.sizingOptions = [.preferredContentSize, .intrinsicContentSize]
        contentView = host
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        hidesOnDeactivate = true
        isReleasedWhenClosed = false
        animationBehavior = .none
        becomesKeyOnlyIfNeeded = true
    }

    override var canBecomeKey: Bool { false }

    // MARK: - Methods
    /// Shows the panel beside `anchor` of `view`: on the side `prefersAbove` says, on the other one when it has no room
    /// there. It stays inside the screen, and between the bars of the page when `area` of `view` lies between them.
    func show(beside anchor: NSRect, of view: NSView, within area: NSRect? = nil, prefersAbove: Bool) {
        guard let window = view.window, let screen = window.screen ?? NSScreen.main else { return }
        appearance = window.effectiveAppearance
        let onScreen = { window.convertToScreen(view.convert($0, to: nil)) }
        var room = screen.visibleFrame
        room.size.height = min(room.maxY, window.frame.maxY) - room.minY
        if let area = area.map(onScreen) {
            let bottom = max(room.minY, area.minY)
            room = NSRect(x: room.minX, y: bottom, width: room.width, height: min(room.maxY, area.maxY) - bottom)
        }
        let frame = Self.frame(
            of: contentView?.fittingSize ?? frame.size, beside: onScreen(anchor), in: room, prefersAbove: prefersAbove
        )
        setFrame(frame, display: true)
        if parent != window { window.addChildWindow(self, ordered: .above) }
        if !isVisible { orderFront(nil) }
    }

    /// The place of a panel beside `anchor` in `room`, all in the coordinates of the screen. One that prefers to stand
    /// above and has room on neither side lies over the anchor, at the top of the room.
    static func frame(of size: NSSize, beside anchor: NSRect, in room: NSRect, prefersAbove: Bool) -> NSRect {
        let gap: CGFloat = 6
        let above = anchor.maxY + gap
        let below = anchor.minY - gap - size.height
        let fitsAbove = above + size.height <= room.maxY
        let fitsBelow = below >= room.minY
        let isAbove = prefersAbove ? fitsAbove || !fitsBelow : !fitsBelow && fitsAbove
        let left = min(max(anchor.minX, room.minX + 8), room.maxX - size.width - 8)
        let bottom = isAbove ? min(above, room.maxY - size.height) : below
        return NSRect(origin: NSPoint(x: left, y: bottom), size: size)
    }

    func hide() {
        guard isVisible || parent != nil else { return }
        parent?.removeChildWindow(self)
        orderOut(nil)
    }
}

/// Its controls react to the first click, as the panel never is the key window.
private final class NoteFloatingHost: NSHostingView<AnyView> {

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}
