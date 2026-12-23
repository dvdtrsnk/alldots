import AppKit
import CoreKit

// MARK: - Bar
extension CalendarPainter {

    /// A bar of the all-day row or of the month: an all-day item filled with its colour, and square where it goes on
    /// beyond the run of days; a task with its check mark; an item with a time as a small upright bar of its colour,
    /// its title and its start. In the cells of the month only what lasts all day has a fill, and its words are light.
    static func bar(_ bar: CalendarBar, in frame: CGRect, look: Look, isInMonth: Bool = false) {
        let item = bar.item
        let tint = CalendarPalette.tint(item.color)
        let isFull = look.isSelected || look.isCarried
        let isFilled = item.allDay && !item.isTask
        if isFull || isFilled || item.isGhost || (item.isTask && !isInMonth) {
            shape(bar, tint: tint, isFull: isFull, frame: frame)
        }
        let strong: NSColor = if isFull {
            .white
        } else if isFilled {
            CalendarPalette.text(on: tint)
        } else {
            item.isClosed ? .secondaryLabelColor : .labelColor
        }
        var room = frame.insetBy(dx: isFilled ? 8 : 5, dy: 0)
        if let mark = checkFrame(item, in: frame) {
            check(
                done: item.done, skipped: item.skipped, missed: item.missed, color: isFull ? .white : tint, in: mark
            )
            room = room.divided(atDistance: 15, from: .minXEdge).remainder
        } else if let name = sign(of: item) {
            let side = frame.height - 4
            let disc = CGRect(x: frame.minX + 2, y: frame.minY + 2, width: side, height: side)
            (isFull ? NSColor.white : tint).setFill()
            NSBezierPath(ovalIn: disc).fill()
            symbol(name, color: isFull ? tint : .white, size: side * 0.55)?
                .drawUpright(in: disc.insetBy(dx: side * 0.22, dy: side * 0.22))
            room = CGRect(x: disc.maxX + 4, y: frame.minY, width: frame.maxX - disc.maxX - 9, height: frame.height)
        } else if !item.allDay {
            (isFull ? NSColor.white : tint).setFill()
            let mark = CGRect(x: room.minX, y: frame.midY - 6, width: 3.5, height: 12)
            NSBezierPath(roundedRect: mark, xRadius: 1.75, yRadius: 1.75).fill()
            room = room.divided(atDistance: 8, from: .minXEdge).remainder
        }
        words(item, strong: strong, isFull: isFull, isBold: isFilled && !isInMonth, in: room)
    }

    /// What stands on the disc in front of a day everybody has: a gift or a star.
    private static func sign(of item: CalendarItem) -> String? {
        switch item.kind {
        case .birthday: "gift.fill"
        case .holiday: "star.fill"
        case .event, .task, .sleep, .trace: nil
        }
    }

    /// Where the check mark of a task lies in its bar; nil for what has none.
    static func checkFrame(_ item: CalendarItem, in frame: CGRect) -> CGRect? {
        guard item.isTask else { return nil }
        return CGRect(x: frame.minX + 4, y: frame.midY - 6, width: 12, height: 12)
    }

    private static func shape(_ bar: CalendarBar, tint: NSColor, isFull: Bool, frame: CGRect) {
        let radius = frame.height / 2
        var frame = frame
        // The end that goes on runs past the edge of its week, where it is cut off.
        if bar.continuesBefore {
            frame.origin.x -= 8
            frame.size.width += 8
        }
        if bar.continuesAfter { frame.size.width += 8 }
        let path = NSBezierPath(roundedRect: frame, xRadius: radius, yRadius: radius)
        let quiet: NSColor = bar.item.isTask && !bar.item.isGhost
            ? .labelColor.withAlphaComponent(0.035)
            : CalendarPalette.fill(tint, strength: bar.item.isGhost ? 0.08 : 0.2)
        (isFull ? tint : quiet).setFill()
        path.fill()
        if bar.item.isGhost, !isFull {
            let inner = NSBezierPath(
                roundedRect: frame.insetBy(dx: 0.5, dy: 0.5), xRadius: radius, yRadius: radius
            )
            CalendarPalette.warning.withAlphaComponent(0.8).setStroke()
            inner.setLineDash([3.5, 2.5], count: 2, phase: 0)
            inner.stroke()
        }
    }

    /// The title, then at the trailing edge the start or the note, when the title stays readable beside it.
    private static func words(_ item: CalendarItem, strong: NSColor, isFull: Bool, isBold: Bool, in room: CGRect) {
        let title = text(
            item.shownTitle, font: isBold ? titleFont : lineFont, color: strong, struck: item.isClosed
        )
        let soft = isFull ? NSColor.white.withAlphaComponent(0.85) : .secondaryLabelColor
        let warns = item.noteWarns && !isFull
        let color = warns ? CalendarPalette.warning : soft
        let start = item.allDay ? nil : (item.timeFrom ?? item.startMinutes).map(CalendarFormats.clock)
        guard let beside = item.note ?? start else {
            line(title, in: room)
            return
        }
        let detail = text(beside, font: detailFont, color: color, alignment: .right)
        let wanted = min(ceil(detail.size().width) + 1, room.width * 0.5)
        let left = room.width - wanted - 6
        guard left > 96 || left >= title.size().width else {
            line(title, in: room)
            return
        }
        line(title, in: CGRect(x: room.minX, y: room.minY, width: left, height: room.height))
        line(detail, in: CGRect(x: room.maxX - wanted, y: room.minY, width: wanted, height: room.height))
    }

    /// An SF Symbol in one colour.
    static func symbol(_ name: String, color: NSColor, size: CGFloat, weight: NSFont.Weight = .semibold) -> NSImage? {
        let configuration = NSImage.SymbolConfiguration(pointSize: size, weight: weight)
            .applying(NSImage.SymbolConfiguration(paletteColors: [color]))
        return NSImage(systemSymbolName: name, accessibilityDescription: nil)?.withSymbolConfiguration(configuration)
    }
}

// MARK: - Flipped images
extension NSImage {

    /// Draws the image the right way up in a flipped view, as large as fits into `frame` in its own shape.
    func drawUpright(in frame: CGRect) {
        guard size.width > 0, size.height > 0 else { return }
        let scale = min(frame.width / size.width, frame.height / size.height)
        let fitted = CGSize(width: size.width * scale, height: size.height * scale)
        let place = CGRect(
            x: frame.midX - fitted.width / 2, y: frame.midY - fitted.height / 2, width: fitted.width,
            height: fitted.height
        )
        draw(in: place, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    }
}
