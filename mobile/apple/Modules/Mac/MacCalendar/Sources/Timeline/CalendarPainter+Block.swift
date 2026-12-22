import AppKit
import CoreKit

/// What a block of the hour grid shows of its item at its size, and where: worked out once for drawing it and for
/// finding what a click hits.
@MainActor
struct CalendarBlockLayout {

    // MARK: - Task row
    struct TaskRow {

        let task: CalendarEventTask
        let frame: CGRect
        let check: CGRect
    }

    // MARK: - Properties
    let item: CalendarItem
    let frame: CGRect
    let check: CGRect?
    let content: CGRect
    let taskRows: [TaskRow]

    // MARK: - Init
    init(item: CalendarItem, frame: CGRect) {
        self.item = item
        self.frame = frame
        let isLow = frame.height < 30
        let top = isLow ? 0 : CGFloat(3)
        if item.isTask {
            let side: CGFloat = 12
            let middle = isLow ? (frame.height - side) / 2 : top + 1
            check = CGRect(x: frame.minX + 4, y: frame.minY + middle, width: side, height: side)
        } else {
            check = nil
        }
        let leading: CGFloat = item.isTask ? 20 : item.isGhost ? 5 : 8
        content = CGRect(
            x: frame.minX + leading,
            y: frame.minY + top,
            width: max(frame.width - leading - 3, 0),
            height: max(frame.height - top - (isLow ? 0 : 2), 0)
        )
        var rows: [TaskRow] = []
        let pitch = CalendarPainter.lineHeight + 1
        let room = Int((content.height - CalendarPainter.lineHeight) / pitch)
        for (index, task) in item.tasks.prefix(max(room, 0)).enumerated() {
            let offset = content.minY + CalendarPainter.lineHeight + 1 + CGFloat(index) * pitch
            rows.append(TaskRow(
                task: task,
                frame: CGRect(x: content.minX, y: offset, width: content.width, height: pitch),
                check: CGRect(x: content.minX, y: offset + 2, width: 10, height: 10)
            ))
        }
        taskRows = rows
    }
}

// MARK: - Block
extension CalendarPainter {

    /// The words of a block: the title on as many lines as there is room for, then the time and the place; a low block
    /// has its time beside the title.
    static func words(_ layout: CalendarBlockLayout, range: ClosedRange<Int>, look: Look) {
        let item = layout.item
        let isFull = look.isSelected || look.isCarried
        let tint = CalendarPalette.tint(item.color)
        let strong = isFull ? NSColor.white : item.isClosed ? .secondaryLabelColor : CalendarPalette.text(on: tint)
        let soft = isFull ? NSColor.white.withAlphaComponent(0.85) : strong.withAlphaComponent(0.8)
        if let check = layout.check {
            self.check(
                done: item.done, skipped: item.skipped, missed: item.missed, color: isFull ? .white : tint, in: check
            )
        }
        NSGraphicsContext.saveGraphicsState()
        layout.frame.clip()
        defer { NSGraphicsContext.restoreGraphicsState() }
        var room = layout.content
        let time = timeWords(item, range: range, isCarried: look.isCarried)
        if layout.frame.height < 30 {
            lowBlock(item, time: time, strong: strong, soft: soft, in: room)
            return
        }
        if item.repeating, room.width > 64 {
            repeats(color: soft, in: CGRect(x: room.maxX - 12, y: room.minY, width: 11, height: lineHeight))
            room.size.width -= 15
        }
        let reserved = layout.taskRows.isEmpty ? lineHeight : CGFloat(layout.taskRows.count) * (lineHeight + 1)
        let titleHeight = max(room.height - reserved, lineHeight)
        let titleRoom = room
        room.size.width = layout.content.width
        room.origin.y += title(item, color: strong, isFull: isFull, in: titleRoom, height: titleHeight)
        taskRows(layout, tint: isFull ? .white : tint, strong: strong, soft: soft)
        room.origin.y += CGFloat(layout.taskRows.count) * (lineHeight + 1)
        var details: [(words: String, color: NSColor, symbol: String?)] = [(time, soft, "clock")]
        let noteWarns = item.noteWarns && !isFull
        if let note = item.note { details.append((note, noteWarns ? CalendarPalette.warning : soft, nil)) }
        if let place = item.place, !place.isEmpty { details.append((place, soft, "location.circle")) }
        for detail in details where room.minY + lineHeight <= layout.frame.maxY + 1 {
            var row = CGRect(x: room.minX, y: room.minY, width: room.width, height: lineHeight)
            let words = text(detail.words, font: detailFont, color: detail.color)
            // The symbol gives way where the words need the room.
            if let name = detail.symbol, words.size().width + 14 <= row.width || row.width > 90,
                let image = symbol(name, color: detail.color, size: 9.5, weight: .regular) {
                image.drawUpright(in: CGRect(x: row.minX, y: (row.midY - 5).rounded(), width: 11, height: 11))
                row = row.divided(atDistance: 14, from: .minXEdge).remainder
            }
            line(words, in: row)
            room.origin.y += lineHeight
        }
    }

    /// The sign of a repeating event.
    static func repeats(color: NSColor, in frame: CGRect) {
        symbol("repeat", color: color, size: 9, weight: .medium)?
            .drawUpright(in: CGRect(x: frame.minX, y: (frame.midY - 5).rounded(), width: frame.width, height: 10))
    }

    private static func timeWords(_ item: CalendarItem, range: ClosedRange<Int>, isCarried: Bool) -> String {
        if isCarried { return CalendarFormats.range(range.lowerBound, range.upperBound) }
        return item.timeText ?? CalendarFormats.clock(range.lowerBound)
    }

    private static func lowBlock(
        _ item: CalendarItem, time: String, strong: NSColor, soft: NSColor, in room: CGRect
    ) {
        let used = line(text(item.shownTitle, font: titleFont, color: strong, struck: item.isClosed), in: room)
        let left = room.width - used - 5
        let beside = text(item.note ?? time, font: detailFont, color: soft)
        guard left >= min(beside.size().width, 34) else { return }
        line(beside, in: CGRect(x: room.minX + used + 5, y: room.minY, width: left, height: room.height))
    }

    /// Draws the title and answers how tall it is. An event with tasks keeps it on one line, with how many are done.
    private static func title(
        _ item: CalendarItem, color: NSColor, isFull: Bool, in room: CGRect, height: CGFloat
    ) -> CGFloat {
        let words = text(
            item.shownTitle, font: titleFont, color: color, struck: item.isClosed, wraps: item.tasks.isEmpty
        )
        guard item.tasks.isEmpty else {
            let row = CGRect(x: room.minX, y: room.minY, width: room.width, height: lineHeight)
            let used = line(words, in: row)
            let count = text(
                "\(item.tasks.count(where: \.isDone))/\(item.tasks.count)",
                font: detailFont,
                color: color.withAlphaComponent(0.7)
            )
            if room.width - used > 26 {
                line(count, in: CGRect(x: row.minX + used + 5, y: row.minY, width: 24, height: lineHeight))
            }
            return lineHeight + 1
        }
        let lines = max((height / lineHeight).rounded(.down), 1)
        let options: NSString.DrawingOptions = [.usesLineFragmentOrigin, .truncatesLastVisibleLine]
        let limit = CGSize(width: room.width, height: lines * lineHeight)
        let used = words.boundingRect(with: limit, options: options)
        words.draw(with: CGRect(origin: room.origin, size: limit), options: options)
        return min(ceil(used.height / lineHeight), lines) * lineHeight
    }

    private static func taskRows(_ layout: CalendarBlockLayout, tint: NSColor, strong: NSColor, soft: NSColor) {
        for row in layout.taskRows {
            check(done: row.task.isDone, skipped: row.task.skipped, color: tint, in: row.check)
            let words = row.frame.insetBy(dx: 0, dy: 0).divided(atDistance: 14, from: .minXEdge).remainder
            let title = text(
                row.task.title, font: .systemFont(ofSize: 10.5), color: row.task.isDone ? soft : strong,
                struck: row.task.isDone
            )
            let used = line(title, in: words)
            if let note = row.task.stateNote, words.width - used > 30 {
                let warns = row.task.state != .moved
                let rest = CGRect(
                    x: words.minX + used + 5, y: words.minY, width: words.width - used - 5, height: words.height
                )
                line(text(note, font: detailFont, color: warns ? CalendarPalette.warning : soft), in: rest)
            }
        }
    }
}
