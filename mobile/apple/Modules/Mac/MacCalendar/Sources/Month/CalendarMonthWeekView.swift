import AppKit
import CoreKit

/// One week of the month: the numbers of its days, the bars of what lasts several days across them, and under them the
/// items of each day on a line each, as many as fit, with how many more there are.
final class CalendarMonthWeekView: NSView {

    // MARK: - Content
    struct Content: Equatable {

        let monday: CalDay
        var lanes: CalendarLanes
        var today: CalDay
        /// The month in view, whose days are drawn stronger than the others.
        var month: CalDay
        /// Up to when today is over, in minutes.
        var now = 0
        var selectedKey: String?
        var leftId: String?
        var carried: CalendarBar?
        /// The days a new event is drawn over or an item is held over.
        var marked: ClosedRange<Int>?
    }

    enum Hit: Equatable {

        case bar(CalendarBar, edge: CalendarEdge?)
        case check(CalendarItem)
        case number
        case more
        case empty
    }

    // MARK: - Constants
    static let numberHeight: CGFloat = 25
    static let lineHeight: CGFloat = 17
    static let pitch: CGFloat = 18

    // MARK: - Properties
    private(set) var content: Content
    private var shown: [CalendarBar] = []
    private var left: [Int] = []
    /// Kept while the content stays: an element nobody holds is gone before it is asked anything.
    private var elements: [CalendarElement]?
    var open: (@MainActor (CalendarItem, CalDay) -> Void)?
    var openDay: (@MainActor (CalDay) -> Void)?

    var lines: Int { max(Int((bounds.height - Self.numberHeight - 2) / Self.pitch), 0) }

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
        guard content != self.content || left.isEmpty else { return }
        self.content = content
        fit()
    }

    private func fit() {
        elements = nil
        (shown, left) = content.lanes.fitted(lines: lines, columns: 7)
        needsDisplay = true
    }

    override func setFrameSize(_ newSize: NSSize) {
        let isSame = newSize == frame.size
        super.setFrameSize(newSize)
        if !isSame { fit() }
    }

    override var isFlipped: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    // MARK: - Geometry
    func columnFrame(_ column: Int) -> CGRect {
        let left = (bounds.width * CGFloat(column) / 7).rounded()
        let right = (bounds.width * CGFloat(column + 1) / 7).rounded()
        return CGRect(x: left, y: 0, width: right - left, height: bounds.height)
    }

    func column(at left: CGFloat) -> Int { min(max(Int(left / max(bounds.width, 1) * 7), 0), 6) }

    func frame(of bar: CalendarBar) -> CGRect {
        let left = columnFrame(bar.columns.lowerBound).minX + 3
        let right = columnFrame(bar.columns.upperBound).maxX - 3
        let offset = Self.numberHeight + CGFloat(bar.lane) * Self.pitch
        return CGRect(x: left, y: offset, width: right - left, height: Self.lineHeight)
    }

    func frame(ofItem key: String) -> CGRect? { shown.first { $0.item.key == key }.map(frame(of:)) }

    func moreFrame(_ column: Int) -> CGRect? {
        guard left[column] > 0 else { return nil }
        let day = columnFrame(column)
        return CGRect(
            x: day.minX + 3, y: Self.numberHeight + CGFloat(max(lines - 1, 0)) * Self.pitch, width: day.width - 6,
            height: Self.lineHeight
        )
    }

    /// Where the number of a day is, at the trailing edge of its cell as in the system Calendar.
    private func numberFrame(_ column: Int) -> CGRect {
        let day = columnFrame(column)
        return CGRect(x: day.minX + 2, y: 2, width: day.width - 7, height: 21)
    }

    func hit(at point: CGPoint) -> Hit {
        let column = column(at: point.x)
        if let more = moreFrame(column), more.contains(point) { return .more }
        for bar in shown {
            let frame = frame(of: bar)
            guard frame.contains(point) else { continue }
            let item = bar.item
            if item.canToggle, let check = CalendarPainter.checkFrame(item, in: frame),
                check.insetBy(dx: -4, dy: -3).contains(point) {
                return .check(item)
            }
            guard item.allDay, item.kind == .event, item.isMovable else { return .bar(bar, edge: nil) }
            if !bar.continuesBefore, point.x < frame.minX + 6 { return .bar(bar, edge: .start) }
            if !bar.continuesAfter, point.x > frame.maxX - 6 { return .bar(bar, edge: .end) }
            return .bar(bar, edge: nil)
        }
        let number = numberFrame(column)
        if CGRect(x: number.maxX - 28, y: 0, width: 34, height: 24).contains(point) { return .number }
        return .empty
    }

    // MARK: - Drawing
    override func draw(_ dirtyRect: NSRect) {
        for column in 0..<7 { drawDay(column) }
        for bar in shown { draw(bar, isCarried: false) }
        for column in 0..<7 {
            guard let frame = moreFrame(column) else { continue }
            let words = String(
                format: String(localized: "calendar.month.more", bundle: .module), locale: .current, left[column]
            )
            CalendarPainter.line(
                CalendarPainter.text(
                    words, font: .systemFont(ofSize: 11, weight: .medium), color: .secondaryLabelColor
                ),
                in: frame.insetBy(dx: 5, dy: 0)
            )
        }
        if let carried = content.carried { draw(carried, isCarried: true) }
    }

    private func drawDay(_ column: Int) {
        let day = content.monday + column
        let frame = columnFrame(column)
        if day.isWeekend {
            CalendarPalette.weekend.setFill()
            frame.fill(using: .sourceOver)
        }
        if content.marked?.contains(column) == true {
            CalendarPalette.accent.withAlphaComponent(0.1).setFill()
            frame.fill(using: .sourceOver)
        }
        CalendarPalette.line.setFill()
        CGRect(x: frame.minX, y: 0, width: frame.width, height: 1).fill(using: .sourceOver)
        if column > 0 {
            CGRect(x: frame.minX, y: 0, width: 1, height: bounds.height).fill(using: .sourceOver)
        }
        drawNumber(day, in: numberFrame(column))
    }

    private func drawNumber(_ day: CalDay, in frame: CGRect) {
        let isToday = day == content.today
        let isOfMonth = day.isSameMonth(as: content.month)
        let isFirst = day.parts.day == 1
        let color: NSColor = if isToday {
            .white
        } else if isOfMonth {
            day.isWeekend ? .secondaryLabelColor : .labelColor
        } else {
            .tertiaryLabelColor
        }
        let number = CalendarPainter.text("\(day.parts.day)", font: .systemFont(ofSize: 13), color: color)
        let size = number.size()
        var trailing = frame.maxX
        if isToday {
            let disc = CGRect(x: trailing - 20, y: frame.midY - 10, width: 21, height: 21)
            CalendarPalette.today.setFill()
            NSBezierPath(ovalIn: disc).fill()
            number.draw(at: CGPoint(x: disc.midX - size.width / 2, y: disc.midY - size.height / 2))
            trailing = disc.minX - 4
        } else {
            number.draw(at: CGPoint(x: trailing - size.width, y: frame.midY - size.height / 2))
            trailing -= size.width + 4
        }
        // The first of a month says which month begins.
        if isFirst {
            let words = CalendarPainter.text(
                CalendarFormats.shortMonth(day), font: .systemFont(ofSize: 13, weight: .semibold),
                color: isToday ? CalendarPalette.today : color, alignment: .right
            )
            CalendarPainter.line(words, in: CGRect(
                x: frame.minX, y: frame.minY, width: trailing - frame.minX, height: frame.height
            ))
        }
        if column(at: frame.midX) == 0 {
            let week = CalendarPainter.text(
                CalendarItem.words("calendar.weekNumber", String(CalendarFormats.week(day))),
                font: .systemFont(ofSize: 9.5), color: .tertiaryLabelColor
            )
            week.draw(at: CGPoint(x: frame.minX + 4, y: frame.midY - 6))
        }
    }

    private func draw(_ bar: CalendarBar, isCarried: Bool) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        let frame = frame(of: bar)
        let item = bar.item
        let last = (item.allDay ? item.lastDay : nil) ?? content.monday + bar.columns.upperBound
        let isOver = last < content.today || (last == content.today && !item.allDay
            && (item.endMinutes ?? 0) <= content.now)
        let isLeft = !isCarried && item.id == content.leftId
        let isSelected = !isLeft && item.key == content.selectedKey
        context.saveGState()
        let isFaint = isOver && !isSelected
        context.setAlpha(isLeft ? 0.35 : isFaint ? 0.55 : 1)
        context.beginTransparencyLayer(in: frame.insetBy(dx: -10, dy: -2), auxiliaryInfo: nil)
        CalendarPainter.bar(bar, in: frame, look: .init(isSelected: isSelected, isCarried: isCarried), isInMonth: true)
        context.endTransparencyLayer()
        context.restoreGState()
    }

    // MARK: - Accessibility
    override func isAccessibilityElement() -> Bool { false }

    override func accessibilityChildren() -> [Any]? {
        if let elements { return elements }
        let made = makeElements()
        elements = made
        return made
    }

    private func makeElements() -> [CalendarElement] {
        let numbers = (0..<7).map { column in
            let day = content.monday + column
            return CalendarElement(
                MacCalendarIdentifiers.day(day.key), label: CalendarFormats.fullDay(day),
                value: left[column] > 0 ? "+\(left[column])" : nil, frame: numberFrame(column), in: self
            ) { [weak self] in self?.openDay?(day) }
        }
        let items = shown.map { bar in
            CalendarElement(
                MacCalendarIdentifiers.item(bar.item.id), label: bar.item.spoken, frame: frame(of: bar), in: self
            ) { [weak self] in
                guard let self else { return }
                open?(bar.item, content.monday + bar.columns.lowerBound)
            }
        }
        return numbers + items
    }
}
