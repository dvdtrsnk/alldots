import AppKit
import CoreKit

/// The name and the number of one day over its column, today's number white on a gold disc.
final class TimelineHeaderDayView: NSView {

    // MARK: - Properties
    let day: CalDay
    var isToday = false { didSet { if isToday != oldValue { needsDisplay = true } } }
    /// A single day is named in full.
    private let isAlone: Bool
    /// Kept while the content stays: an element nobody holds is gone before it is asked anything.
    private var elements: [CalendarElement]?
    var open: (@MainActor () -> Void)?

    // MARK: - Init
    init(day: CalDay, isAlone: Bool) {
        self.day = day
        self.isAlone = isAlone
        super.init(frame: .zero)
        wantsLayer = true
        layerContentsRedrawPolicy = .onSetNeedsDisplay
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override var isFlipped: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func setFrameSize(_ newSize: NSSize) {
        if newSize != frame.size {
            elements = nil
            needsDisplay = true
        }
        super.setFrameSize(newSize)
    }

    // MARK: - Drawing
    override func draw(_ dirtyRect: NSRect) {
        let color: NSColor = day.isWeekend ? .secondaryLabelColor : .labelColor
        guard isAlone || bounds.width >= Self.fullWidth else {
            drawCompact(color: color)
            return
        }
        let name = CalendarPainter.text(
            isAlone ? CalendarFormats.fullWeekday(day.weekday) : CalendarFormats.weekday(day.weekday),
            font: .systemFont(ofSize: 15), color: color
        )
        let number = CalendarPainter.text(
            "\(day.parts.day)", font: .systemFont(ofSize: 15, weight: isToday ? .medium : .regular),
            color: isToday ? .white : color
        )
        let disc: CGFloat = isToday ? 25 : number.size().width
        let width = name.size().width + 5 + disc
        let left = ((bounds.width - width) / 2).rounded()
        CalendarPainter.line(name, in: CGRect(x: left, y: 0, width: name.size().width + 1, height: bounds.height))
        let place = CGRect(
            x: left + name.size().width + 5, y: ((bounds.height - 25) / 2).rounded(), width: disc, height: 25
        )
        if isToday {
            CalendarPalette.today.setFill()
            NSBezierPath(ovalIn: place).fill()
        }
        let size = number.size()
        number.draw(at: CGPoint(x: place.midX - size.width / 2, y: place.midY - size.height / 2))
    }

    /// The width that the longest name of a day has with today's disc beside it, the same for all days of a week.
    private static var fullWidth: CGFloat {
        let names = (1...7).map {
            CalendarPainter.text(CalendarFormats.weekday($0), font: .systemFont(ofSize: 15), color: .labelColor)
        }
        return ceil(names.map { $0.size().width }.max() ?? 0) + 5 + 25 + 8
    }

    /// In a narrow column the letter of the day stands over its number.
    private func drawCompact(color: NSColor) {
        let letter = CalendarPainter.text(
            CalendarFormats.weekdayInitial(day.weekday), font: .systemFont(ofSize: 9.5, weight: .medium),
            color: .secondaryLabelColor
        )
        let size = letter.size()
        letter.draw(at: CGPoint(x: bounds.midX - size.width / 2, y: 0))
        let disc = CGRect(x: (bounds.midX - 10).rounded(), y: 12, width: 20, height: 20)
        if isToday {
            CalendarPalette.today.setFill()
            NSBezierPath(ovalIn: disc).fill()
        }
        let number = CalendarPainter.text(
            "\(day.parts.day)", font: .systemFont(ofSize: 13, weight: isToday ? .semibold : .regular),
            color: isToday ? .white : color
        )
        let extent = number.size()
        number.draw(at: CGPoint(x: disc.midX - extent.width / 2, y: disc.midY - extent.height / 2))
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
        [CalendarElement(
            MacCalendarIdentifiers.header(day.key), label: CalendarFormats.fullDay(day), frame: bounds, in: self
        ) { [weak self] in self?.open?() }]
    }
}

/// The all-day row over one run of days: a week, or a single day.
final class TimelineStripView: NSView {

    // MARK: - Content
    struct Content: Equatable {

        let first: CalDay
        let columns: Int
        var lanes: CalendarLanes
        var selectedKey: String?
        var leftId: String?
        var today: CalDay
        /// What the pointer carries over the row, on the columns it would take.
        var carried: CalendarBar?
    }

    enum Hit: Equatable {

        case bar(CalendarBar, edge: CalendarEdge?)
        case check(CalendarItem)
        case empty
    }

    // MARK: - Properties
    private(set) var content: Content
    /// Kept while the content stays: an element nobody holds is gone before it is asked anything.
    private var elements: [CalendarElement]?
    var open: (@MainActor (CalendarItem, CalDay) -> Void)?
    private var columnWidth: CGFloat { bounds.width / CGFloat(content.columns) }

    // MARK: - Init
    init(content: Content) {
        self.content = content
        super.init(frame: .zero)
        wantsLayer = true
        layerContentsRedrawPolicy = .onSetNeedsDisplay
        clipsToBounds = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    func show(_ content: Content) {
        guard content != self.content else { return }
        self.content = content
        elements = nil
        needsDisplay = true
    }

    /// The lines the row needs, with one free while something is carried over it.
    var laneCount: Int { content.lanes.laneCount + (content.carried == nil ? 0 : 1) }

    override var isFlipped: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func setFrameSize(_ newSize: NSSize) {
        if newSize != frame.size {
            elements = nil
            needsDisplay = true
        }
        super.setFrameSize(newSize)
    }

    // MARK: - Geometry
    func frame(of bar: CalendarBar) -> CGRect {
        // What is carried stands on the first line and moves the others down.
        let shift = content.carried == nil || bar == content.carried ? 0 : 1
        let line = bar == content.carried ? 0 : bar.lane + shift
        return CGRect(
            x: CGFloat(bar.columns.lowerBound) * columnWidth + 2,
            y: CGFloat(line) * TimelineMetrics.barPitch + 1,
            width: CGFloat(bar.columns.count) * columnWidth - 5,
            height: TimelineMetrics.barHeight
        )
    }

    func frame(ofItem key: String) -> CGRect? {
        content.lanes.bars.first { $0.item.key == key }.map(frame(of:))
    }

    func hit(at point: CGPoint) -> Hit {
        for bar in content.lanes.bars {
            let frame = frame(of: bar)
            guard frame.contains(point) else { continue }
            let item = bar.item
            if item.canToggle, let check = CalendarPainter.checkFrame(item, in: frame),
                check.insetBy(dx: -4, dy: -4).contains(point) {
                return .check(item)
            }
            guard item.isMovable, item.kind == .event else { return .bar(bar, edge: nil) }
            if !bar.continuesBefore, point.x < frame.minX + 6 { return .bar(bar, edge: .start) }
            if !bar.continuesAfter, point.x > frame.maxX - 6 { return .bar(bar, edge: .end) }
            return .bar(bar, edge: nil)
        }
        return .empty
    }

    // MARK: - Drawing
    override func draw(_ dirtyRect: NSRect) {
        for column in 0..<content.columns {
            let day = content.first + column
            let frame = CGRect(x: CGFloat(column) * columnWidth, y: 0, width: columnWidth, height: bounds.height)
            if day.isWeekend, content.columns > 1 {
                CalendarPalette.weekend.setFill()
                frame.fill(using: .sourceOver)
            }
            CalendarPalette.line.setFill()
            CGRect(x: frame.minX, y: 0, width: 1, height: bounds.height).fill(using: .sourceOver)
        }
        for bar in content.lanes.bars { draw(bar, isCarried: false) }
        if let carried = content.carried { draw(carried, isCarried: true) }
    }

    private func draw(_ bar: CalendarBar, isCarried: Bool) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        let frame = frame(of: bar)
        let isLeft = !isCarried && bar.item.id == content.leftId
        let isPast = (bar.item.lastDay ?? content.first) < content.today
        let isSelected = !isLeft && bar.item.key == content.selectedKey
        context.saveGState()
        let isFaint = isPast && !isSelected
        context.setAlpha(isLeft ? 0.35 : isFaint ? 0.6 : 1)
        context.beginTransparencyLayer(in: frame.insetBy(dx: -10, dy: -2), auxiliaryInfo: nil)
        CalendarPainter.bar(bar, in: frame, look: .init(isSelected: isSelected, isCarried: isCarried))
        context.endTransparencyLayer()
        context.restoreGState()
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
        content.lanes.bars.map { bar in
            CalendarElement(
                MacCalendarIdentifiers.item(bar.item.id), label: bar.item.spoken, frame: frame(of: bar), in: self
            ) { [weak self] in
                guard let self else { return }
                open?(bar.item, content.first + bar.columns.lowerBound)
            }
        }
    }
}
