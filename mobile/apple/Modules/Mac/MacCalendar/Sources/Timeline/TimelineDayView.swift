import AppKit
import CoreKit

/// One day of the hour grid: its sleep, its blocks side by side and what is carried over it. It only draws and says
/// what lies at a point; the timeline handles the pointer.
final class TimelineDayView: NSView {

    // MARK: - Hit
    enum Hit: Equatable {

        case block(CalendarItem, edge: CalendarEdge?)
        case check(CalendarItem)
        case taskRow(CalendarEventTask, host: CalendarItem, isCheck: Bool)
        case carried
        case sleep(CalendarSleep, edge: CalendarEdge?)
        case empty
    }

    // MARK: - Properties
    private(set) var content: TimelineDayContent
    private var metrics: TimelineMetrics
    /// Whether the other days of the week stand beside it, among which a weekend is shaded.
    private let isInWeek: Bool
    /// The blocks from the lowest to the topmost, as they are drawn.
    private var layouts: [(layout: CalendarBlockLayout, range: ClosedRange<Int>)] = []
    /// Kept while the content stays: an element nobody holds is gone before it is asked anything.
    private var elements: [CalendarElement]?
    var open: (@MainActor (CalendarItem) -> Void)?
    var openSleep: (@MainActor (_ night: String) -> Void)?

    // MARK: - Init
    init(day: CalDay, metrics: TimelineMetrics, isInWeek: Bool) {
        self.isInWeek = isInWeek
        content = TimelineDayContent(day: day)
        self.metrics = metrics
        super.init(frame: .zero)
        wantsLayer = true
        layerContentsRedrawPolicy = .onSetNeedsDisplay
        clipsToBounds = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - Content
    func show(_ content: TimelineDayContent, metrics: TimelineMetrics) {
        guard content != self.content || metrics != self.metrics else { return }
        self.content = content
        self.metrics = metrics
        layOut()
        needsDisplay = true
    }

    override func setFrameSize(_ newSize: NSSize) {
        let isSame = newSize == frame.size
        super.setFrameSize(newSize)
        guard !isSame else { return }
        layOut()
        needsDisplay = true
    }

    private func layOut() {
        elements = nil
        layouts = content.items
            .filter { !$0.allDay }
            .sorted { ($0.depth, $0.startMinutes ?? 0, $0.key) < ($1.depth, $1.startMinutes ?? 0, $1.key) }
            .compactMap { item in
                guard let range = item.drawnRange else { return nil }
                let frame = metrics.frame(
                    of: item, start: range.lowerBound, end: range.upperBound, width: bounds.width
                )
                return (CalendarBlockLayout(item: item, frame: frame), range)
            }
        NSAccessibility.post(element: self, notification: .layoutChanged)
    }

    /// Where the block of the item `key` lies.
    func frame(ofItem key: String) -> CGRect? {
        layouts.first { $0.layout.item.key == key }?.layout.frame
    }

    var carriedFrame: CGRect? {
        content.carried.map { carried in
            let end = max(carried.range.upperBound, carried.range.lowerBound)
            return CGRect(
                x: 1.5, y: metrics.y(carried.range.lowerBound), width: bounds.width - 4,
                height: metrics.height(of: carried.item, start: carried.range.lowerBound, end: end)
            )
        }
    }

    // MARK: - Hit testing
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    /// What lies at `point`; `underCarried` looks past the block the pointer carries.
    func hit(at point: CGPoint, underCarried: Bool = false) -> Hit {
        if !underCarried, carriedFrame?.contains(point) == true { return .carried }
        for (layout, _) in layouts.reversed() where layout.frame.contains(point) {
            let item = layout.item
            if let check = layout.check, item.canToggle, check.insetBy(dx: -4, dy: -4).contains(point) {
                return .check(item)
            }
            if let row = layout.taskRows.first(where: { $0.frame.contains(point) }) {
                return .taskRow(row.task, host: item, isCheck: row.check.insetBy(dx: -3, dy: -3).contains(point))
            }
            let isFirst = item.firstDay == content.day
            let isLast = item.lastDay == content.day
            let canStretch = item.isMovable && item.kind != .trace
            return .block(item, edge: canStretch ?
                edge(at: point, in: layout.frame, hasStart: isFirst, hasEnd: isLast)
                : nil)
        }
        return sleepHit(at: point)
    }

    private func edge(at point: CGPoint, in frame: CGRect, hasStart: Bool, hasEnd: Bool) -> CalendarEdge? {
        // A low block keeps its middle for being moved.
        let reach = min(6, frame.height / 4)
        if hasStart, point.y < frame.minY + reach { return .start }
        if hasEnd, point.y > frame.maxY - reach { return .end }
        return nil
    }

    private func sleepHit(at point: CGPoint) -> Hit {
        for part in content.sleep {
            switch part {
            case .band(let sleep, let range, let isEvening):
                let top = metrics.y(range.lowerBound)
                let bottom = metrics.y(range.upperBound)
                if abs(point.y - (isEvening ? top : bottom)) <= 4 {
                    return .sleep(sleep, edge: isEvening ? .start : .end)
                }
                // Only the label is the night's own; the rest of the band is grid, where an event can be made.
                let label = isEvening ? top...min(top + 18, bottom) : max(bottom - 18, top)...bottom
                if label.contains(point.y) { return .sleep(sleep, edge: nil) }
            case .reminder(let sleep, let minutes):
                if abs(point.y - metrics.y(minutes)) <= 7, point.x < 120 { return .sleep(sleep, edge: nil) }
            }
        }
        return .empty
    }

    // MARK: - Drawing
    override var isFlipped: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        if content.day.isWeekend, isInWeek {
            CalendarPalette.weekend.setFill()
            bounds.fill(using: .sourceOver)
        }
        CalendarPalette.line.setFill()
        CGRect(x: 0, y: 0, width: 1, height: bounds.height).fill(using: .sourceOver)
        for part in content.sleep { drawSleep(part) }
        for (layout, range) in layouts {
            let item = layout.item
            let look = CalendarPainter.Look(
                isSelected: item.key == content.selectedKey && content.leftId != item.id,
                isPast: range.upperBound <= content.passed && !item.allDay,
                isLeft: item.id == content.leftId,
                isTarget: item.id == content.targetId
            )
            draw(layout, range: range, look: look)
        }
        guard let carried = content.carried, let frame = carriedFrame else { return }
        let look = CalendarPainter.Look(isCarried: true)
        CalendarPainter.block(carried.item, in: frame, look: look)
        CalendarPainter.words(CalendarBlockLayout(item: carried.item, frame: frame), range: carried.range, look: look)
    }

    private func draw(_ layout: CalendarBlockLayout, range: ClosedRange<Int>, look: CalendarPainter.Look) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        let isFaint = look.isLeft || (look.isPast && !look.isSelected)
        if isFaint {
            // What it lies over does not show through its words.
            if !look.isLeft { CalendarPainter.clear(layout.frame) }
            context.saveGState()
            context.setAlpha(look.isLeft ? 0.35 : 0.55)
            context.beginTransparencyLayer(in: layout.frame.insetBy(dx: -2, dy: -2), auxiliaryInfo: nil)
        }
        CalendarPainter.block(layout.item, in: layout.frame, look: look)
        CalendarPainter.words(layout, range: range, look: look)
        if isFaint {
            context.endTransparencyLayer()
            context.restoreGState()
        }
    }

    // MARK: - Accessibility
    override func isAccessibilityElement() -> Bool { false }

    override func accessibilityChildren() -> [Any]? {
        if isAccessibilityHidden() { return [] }
        if let elements { return elements }
        let made = makeElements()
        elements = made
        return made
    }

    private func makeElements() -> [CalendarElement] {
        let nights = content.sleep.map { part in
            CalendarElement(
                MacCalendarIdentifiers.night(part.sleep.night), label: part.spoken, frame: labelFrame(of: part),
                in: self
            ) { [weak self] in self?.openSleep?(part.sleep.night) }
        }
        return nights + layouts.map { layout, _ in
            let item = layout.item
            return CalendarElement(
                MacCalendarIdentifiers.item(item.id), label: item.spoken, frame: layout.frame, in: self
            ) { [weak self] in self?.open?(item) }
        }
    }
}

// MARK: - Sleep
private extension TimelineDayView {

    /// Where the words of a part of the sleep stand.
    func labelFrame(of part: CalendarSleepPart) -> CGRect {
        switch part {
        case .band(_, let range, let isEvening):
            let (top, bottom) = (metrics.y(range.lowerBound), metrics.y(range.upperBound))
            let height = min(18, bottom - top)
            return CGRect(x: 0, y: isEvening ? top : bottom - height, width: bounds.width - 2, height: height)
        case .reminder(_, let minutes):
            return CGRect(x: 0, y: metrics.y(minutes) - 7, width: min(120, bounds.width), height: 14)
        }
    }

    func drawSleep(_ part: CalendarSleepPart) {
        let tint = CalendarPalette.sleep
        switch part {
        case .band(let sleep, let range, let isEvening):
            let isSelected = content.selectedNight == sleep.night
            let frame = CGRect(
                x: 0, y: metrics.y(range.lowerBound), width: bounds.width - 2,
                height: metrics.y(range.upperBound) - metrics.y(range.lowerBound)
            )
            tint.withAlphaComponent(isSelected ? 0.16 : 0.07).setFill()
            NSBezierPath(roundedRect: frame, xRadius: 4, yRadius: 4).fill()
            let edge = CGRect(x: 0, y: isEvening ? frame.minY : frame.maxY - 1.5, width: frame.width, height: 1.5)
            tint.withAlphaComponent(isSelected ? 0.9 : 0.35).setFill()
            edge.fill()
            let top = isEvening ? frame.minY + 2 : frame.maxY - 17
            guard frame.height > 16, !isCovered(top: top) else { return }
            drawSleepLabel(sleep, isEvening: isEvening, top: top)
        case .reminder(_, let minutes):
            let top = metrics.y(minutes) - 7
            guard !isCovered(top: top) else { return }
            let words = CalendarItem.words("calendar.sleep.prep", CalendarFormats.clock(minutes))
            sleepLine(symbol: "bell", words: words, color: tint.withAlphaComponent(0.8), top: top)
        }
    }

    /// The evening says when the night begins, how long it is and whether that reaches the goal; the morning when it
    /// ends and whether an alarm rings.
    func drawSleepLabel(_ sleep: CalendarSleep, isEvening: Bool, top: CGFloat) {
        let tint = CalendarPalette.sleep
        guard isEvening else {
            sleepLine(
                symbol: sleep.alarm ? "alarm" : "sun.max", words: CalendarFormats.clock(sleep.wakeMinutes),
                color: tint, top: top
            )
            return
        }
        let words = CalendarFormats.clock(sleep.bedMinutes) + "  " + CalendarFormats.duration(sleep.durationMinutes)
        let end = sleepLine(symbol: "moon.fill", words: words, color: tint, top: top)
        guard let meets = sleep.meetsGoal, end + 14 < bounds.width else { return }
        let mark = CalendarPainter.symbol(
            meets ? "checkmark.circle.fill" : "exclamationmark.circle.fill",
            color: meets ? .systemGreen : .systemOrange,
            size: 9
        )
        mark?.drawUpright(in: CGRect(x: end + 4, y: top + 1.5, width: 11, height: 11))
    }

    @discardableResult
    func sleepLine(symbol: String, words: String, color: NSColor, top: CGFloat) -> CGFloat {
        CalendarPainter.symbol(symbol, color: color, size: 9)?
            .drawUpright(in: CGRect(x: 6, y: top + 1.5, width: 11, height: 11))
        let used = CalendarPainter.line(
            CalendarPainter.text(words, font: CalendarPainter.detailFont, color: color),
            in: CGRect(x: 21, y: top, width: max(bounds.width - 26, 0), height: 14)
        )
        return 21 + used
    }

    /// Whether a block lies where a label of the sleep would be, which then gives way to it.
    func isCovered(top: CGFloat) -> Bool {
        let label = CGRect(x: 4, y: top, width: 90, height: 14)
        return layouts.contains { $0.layout.frame.intersects(label) }
    }
}
