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
    /// Shows the panel beside `anchor` of `view`: on the side `prefersAbove` says, on the other one when the window
    /// has no room there, and always inside the screen.
    func show(beside anchor: NSRect, of view: NSView, prefersAbove: Bool) {
        guard let window = view.window, let screen = window.screen ?? NSScreen.main else { return }
        appearance = window.effectiveAppearance
        let target = window.convertToScreen(view.convert(anchor, to: nil))
        let size = contentView?.fittingSize ?? frame.size
        let room = screen.visibleFrame
        let gap: CGFloat = 6
        let above = target.maxY + gap
        let below = target.minY - gap - size.height
        let fitsAbove = above + size.height <= min(room.maxY, window.frame.maxY)
        let fitsBelow = below >= room.minY
        let isAbove = prefersAbove ? fitsAbove || !fitsBelow : !fitsBelow && fitsAbove
        let left = min(max(target.minX, room.minX + 8), room.maxX - size.width - 8)
        setFrame(NSRect(x: left, y: isAbove ? above : below, width: size.width, height: size.height), display: true)
        if parent != window { window.addChildWindow(self, ordered: .above) }
        if !isVisible { orderFront(nil) }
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

// MARK: - Look
extension View {

    /// The body of a floating panel: a rounded card with a hairline.
    func noteFloatingCard() -> some View {
        background(Color(nsColor: .noteFloatingCard), in: .rect(cornerRadius: 9))
            .overlay { RoundedRectangle(cornerRadius: 9).strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5) }
    }
}

// MARK: - Colour
private extension NSColor {

    /// White, or a grey a step lighter than the window in dark appearance.
    static let noteFloatingCard = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(white: 0.19, alpha: 1) : .white
    }
}
