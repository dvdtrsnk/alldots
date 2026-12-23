import AppKit
import CoreKit

/// Draws the items of the calendar: the blocks of the hour grid and the bars and lines of the all-day row and the
/// month. The views only say where; everything is drawn into the current graphics context, which is flipped.
@MainActor
enum CalendarPainter {

    // MARK: - State
    /// How an item is drawn beyond what it is.
    struct Look: Equatable {

        var isSelected = false
        /// It is over: drawn fainter.
        var isPast = false
        /// It is being carried elsewhere: what stays in its place is a shadow of it.
        var isLeft = false
        /// The block the pointer carries.
        var isCarried = false
        /// A task held over this event would go into it.
        var isTarget = false
    }

    // MARK: - Fonts
    static let titleFont = NSFont.systemFont(ofSize: 12, weight: .semibold)
    static let detailFont = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .regular)
    static let lineFont = NSFont.systemFont(ofSize: 12)
    static let lineHeight: CGFloat = 15

    // MARK: - Shapes
    /// The shape of a block: its fill, the bar of its calendar at the leading edge and what outlines it.
    static func block(_ item: CalendarItem, in frame: CGRect, look: Look) {
        let tint = CalendarPalette.tint(item.color)
        let radius = min(5, frame.height / 3)
        let shape = NSBezierPath(roundedRect: frame, xRadius: radius, yRadius: radius)
        NSGraphicsContext.saveGraphicsState()
        // The page shows between a block and the ones it lies over.
        CalendarPalette.page.setStroke()
        shape.lineWidth = 2
        shape.stroke()
        if look.isCarried {
            let shadow = NSShadow()
            shadow.shadowColor = .black.withAlphaComponent(0.28)
            shadow.shadowBlurRadius = 7
            shadow.shadowOffset = CGSize(width: 0, height: -2)
            shadow.set()
        }
        let isFull = look.isSelected || look.isCarried
        let isQuiet = item.isTask || item.isGhost
        let strength = isQuiet ? 0.1 : 0.2
        (isFull ? tint : CalendarPalette.fill(tint, strength: strength)).setFill()
        shape.fill()
        NSGraphicsContext.restoreGraphicsState()
        NSGraphicsContext.saveGraphicsState()
        shape.addClip()
        if item.tentative, !isFull { stripes(tint, in: frame) }
        if !item.isTask, !item.isGhost, !isFull {
            tint.setFill()
            // Set in from the edge of the fill, as in the system Calendar.
            let inset: CGFloat = frame.height < 20 ? 2 : 3
            let bar = CGRect(x: frame.minX + 2, y: frame.minY + inset, width: 3, height: frame.height - inset * 2)
            NSBezierPath(roundedRect: bar, xRadius: 1.5, yRadius: 1.5).fill()
        }
        NSGraphicsContext.restoreGraphicsState()
        outline(item, tint: tint, frame: frame, radius: radius, look: look)
    }

    /// Puts the page where a block that is drawn faint will stand.
    static func clear(_ frame: CGRect) {
        let radius = min(5, frame.height / 3)
        CalendarPalette.page.setFill()
        NSBezierPath(roundedRect: frame, xRadius: radius, yRadius: radius).fill()
    }

    private static func outline(_ item: CalendarItem, tint: NSColor, frame: CGRect, radius: CGFloat, look: Look) {
        let inner = NSBezierPath(roundedRect: frame.insetBy(dx: 0.75, dy: 0.75), xRadius: radius, yRadius: radius)
        if look.isTarget {
            tint.setStroke()
            inner.lineWidth = 2
            inner.stroke()
        } else if item.isGhost {
            CalendarPalette.warning.withAlphaComponent(0.8).setStroke()
            inner.lineWidth = 1
            inner.setLineDash([3.5, 2.5], count: 2, phase: 0)
            inner.stroke()
        }
    }

    /// The hatching of an invitation answered with maybe.
    private static func stripes(_ tint: NSColor, in frame: CGRect) {
        let path = NSBezierPath()
        path.lineWidth = 2.5
        var leading = frame.minX - frame.height
        while leading < frame.maxX {
            path.move(to: CGPoint(x: leading, y: frame.maxY))
            path.line(to: CGPoint(x: leading + frame.height, y: frame.minY))
            leading += 8
        }
        tint.withAlphaComponent(0.13).setStroke()
        path.stroke()
    }

    // MARK: - Check mark
    /// The round mark in front of a task: a ring, with a dot in it once done, a cross when it will not be done and a
    /// dashed ring for a missed one.
    static func check(done: Bool, skipped: Bool, missed: Bool = false, color: NSColor, in frame: CGRect) {
        let ring = NSBezierPath(ovalIn: frame.insetBy(dx: 0.75, dy: 0.75))
        ring.lineWidth = 1.25
        if missed, !done, !skipped { ring.setLineDash([2, 1.6], count: 2, phase: 0) }
        color.setStroke()
        ring.stroke()
        if done {
            color.setFill()
            NSBezierPath(ovalIn: frame.insetBy(dx: frame.width * 0.27, dy: frame.width * 0.27)).fill()
        } else if skipped {
            let cross = NSBezierPath()
            let arm = frame.insetBy(dx: frame.width * 0.32, dy: frame.width * 0.32)
            cross.move(to: CGPoint(x: arm.minX, y: arm.minY))
            cross.line(to: CGPoint(x: arm.maxX, y: arm.maxY))
            cross.move(to: CGPoint(x: arm.maxX, y: arm.minY))
            cross.line(to: CGPoint(x: arm.minX, y: arm.maxY))
            cross.lineWidth = 1.4
            cross.lineCapStyle = .round
            cross.stroke()
        }
    }

    // MARK: - Text
    static func text(
        _ string: String,
        font: NSFont,
        color: NSColor,
        struck: Bool = false,
        alignment: NSTextAlignment = .natural,
        wraps: Bool = false
    ) -> NSAttributedString {
        let style = NSMutableParagraphStyle()
        style.lineBreakMode = wraps ? .byWordWrapping : .byTruncatingTail
        style.alignment = alignment
        style.maximumLineHeight = wraps ? lineHeight : 0
        var attributes: [NSAttributedString.Key: Any] = [
            .font: font, .foregroundColor: color, .paragraphStyle: style
        ]
        if struck { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
        return NSAttributedString(string: string, attributes: attributes)
    }

    /// Draws `text` on one line in the middle of `frame`'s height and answers how wide it is.
    @discardableResult
    static func line(_ text: NSAttributedString, in frame: CGRect) -> CGFloat {
        let size = text.size()
        let top = frame.minY + ((frame.height - size.height) / 2).rounded(.down)
        text.draw(with: CGRect(x: frame.minX, y: top, width: frame.width, height: size.height), options: [
            .usesLineFragmentOrigin, .truncatesLastVisibleLine
        ])
        return min(ceil(size.width), frame.width)
    }
}
