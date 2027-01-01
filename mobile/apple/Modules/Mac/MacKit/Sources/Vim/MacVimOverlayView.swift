import AppKit

/// What the Vim mode draws over a window: the ring around the element under its cursor, the block cursor of a text and
/// the badge of the mode. It takes no clicks.
final class MacVimOverlayView: NSView {

    struct Content: Equatable {

        /// In the coordinates of the window.
        var ring: NSRect?
        var cursor: NSRect?
        var badge = ""
        var detail = ""
    }

    // MARK: - State
    var content = Content() {
        didSet { if content != oldValue { needsDisplay = true } }
    }

    // MARK: - NSView
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func isAccessibilityElement() -> Bool { false }

    override func draw(_ dirtyRect: NSRect) {
        let accent = NSColor.controlAccentColor
        if let ring = content.ring {
            let rect = convert(ring, from: nil).insetBy(dx: -3, dy: -3)
            let path = NSBezierPath(roundedRect: rect, xRadius: 7, yRadius: 7)
            accent.withAlphaComponent(0.12).setFill()
            path.fill()
            accent.setStroke()
            path.lineWidth = 2.5
            path.stroke()
        }
        if let cursor = content.cursor {
            accent.withAlphaComponent(0.45).setFill()
            NSBezierPath(roundedRect: convert(cursor, from: nil), xRadius: 2, yRadius: 2).fill()
        }
        drawBadge(accent)
    }

    // MARK: - Private
    private func drawBadge(_ accent: NSColor) {
        guard !content.badge.isEmpty else { return }
        let text = NSMutableAttributedString(string: content.badge, attributes: [
            .font: NSFont.monospacedSystemFont(ofSize: 11, weight: .bold), .foregroundColor: NSColor.white
        ])
        if !content.detail.isEmpty {
            text.append(NSAttributedString(string: "  " + content.detail, attributes: [
                .font: NSFont.monospacedSystemFont(ofSize: 11, weight: .regular), .foregroundColor: NSColor.white
            ]))
        }
        let size = text.size()
        let box = NSRect(
            x: (bounds.width - size.width - 20) / 2, y: isFlipped ? bounds.height - size.height - 14 : 6,
            width: size.width + 20, height: size.height + 8
        )
        (accent.blended(withFraction: 0.25, of: .black) ?? accent).setFill()
        NSBezierPath(roundedRect: box, xRadius: box.height / 2, yRadius: box.height / 2).fill()
        text.draw(at: NSPoint(x: box.minX + 10, y: box.minY + 4))
    }
}
