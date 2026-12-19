#if os(iOS)
import CoreKit
import DesignSystem
import SwiftUI

/// The months of the iOS month view, one after another in a vertical scroll, laid out by hand from the height of a
/// week: each month its short name above the column of its 1st, then its weeks of `CalendarMonthDayCell`s. Every
/// place is worked out from that height, so a zoom of the weeks (`CalendarMonthGridView+Zoom`) sets the places of the
/// few weeks on the screen in each frame and lets Core Animation carry them when the fingers lift, where SwiftUI would
/// lay the whole month out again in each frame. SwiftUI has no layout whose views Core Animation moves, which is why
/// the grid is UIKit's.
///
/// A month at the top starts with its first week, its name hidden under the month view's title.
@MainActor
final class CalendarMonthGridView: UIScrollView, UIScrollViewDelegate {

    // MARK: - Types
    /// What the days show.
    struct Content: Equatable {
        var items: [String: [CalendarItem]] = [:]
        var today = ""
        var selectedDay = ""
    }

    /// A week of a month, by the month's first day and the week's index in it.
    struct WeekKey: Hashable {
        let month: String
        let week: Int
    }

    // MARK: - Properties
    var content = Content() {
        didSet { if content != oldValue { refreshDays() } }
    }
    /// The height of a week.
    var rowHeight: CGFloat = CalendarMonthZoom.compactHeight
    /// The months laid out, around the one they were laid out for, and where each begins at the current height.
    private(set) var months: [String] = []
    private(set) var tops: [CGFloat] = []
    private var weeks: [String: [[String?]]] = [:]
    private var rows: [WeekKey: Row] = [:]
    private var labels: [String: UILabel] = [:]
    private var spareRows: [Row] = []
    /// Set while a zoom's places are carried by Core Animation: the weeks on the screen stay as they are until then.
    var isMorphing = false
    /// The weeks laid out beyond the screen while a zoom settles, so the ones it brings in are there.
    var extraRange: ClosedRange<CGFloat>?
    /// The zoom under way, and which settling of one is the latest.
    var zoom = Zoom()
    var morphGeneration = 0
    private var isPlaced = false
    private var lastOffset: CGFloat = 0
    private var isAnimatingScroll = false

    // MARK: - Callbacks
    var onOpen: ((String) -> Void)?
    /// Told the id of an item a tap opened, in a week detailed enough to show items one by one.
    var onOpenItem: ((String) -> Void)?
    /// The month at the top of the screen, whenever it changes.
    var onTopMonth: ((String) -> Void)?
    /// Whether a finger moves the months or they coast after one; `false` once they rest.
    var onFinger: ((Bool) -> Void)?
    /// The months moved by a finger, a coast or a scroll to a month, from one offset to another.
    var onScroll: ((_ old: CGFloat, _ new: CGFloat, _ height: CGFloat) -> Void)?
    /// The selected day's week, its index in its month and the day's number, in this view's coordinates.
    var onMeasures: ((_ row: CGRect, _ index: Int, _ day: CGRect) -> Void)?
    /// The weeks settled at a new height.
    var onRowHeight: ((CGFloat) -> Void)?

    // MARK: - Init
    init(month: String, rowHeight: CGFloat) {
        super.init(frame: .zero)
        self.rowHeight = rowHeight
        delegate = self
        backgroundColor = .clear
        showsVerticalScrollIndicator = false
        showsHorizontalScrollIndicator = false
        alwaysBounceVertical = true
        scrollsToTop = false
        contentInsetAdjustmentBehavior = .never
        lay(around: month)
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped(_:))))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - Layout
    override func layoutSubviews() {
        super.layoutSubviews()
        if !isPlaced, bounds.height > 0, let month = months.dropFirst(Self.monthsAround).first {
            isPlaced = true
            contentOffset.y = offset(toTopOf: month)
        }
        layOutVisible()
    }

    /// The offset that shows `month` at the top, its first week under the title.
    func offset(toTopOf month: String) -> CGFloat {
        guard let index = months.firstIndex(of: month) else { return contentOffset.y }
        return tops[index] + Self.labelHeight
    }

    /// The weeks of `month`.
    func weeks(of month: String) -> [[String?]] {
        if let known = weeks[month] { return known }
        let found = CalendarDates.weeks(ofMonth: month)
        weeks[month] = found
        return found
    }

    /// Where each month begins with weeks `height` tall.
    func tops(at height: CGFloat) -> [CGFloat] {
        var top: CGFloat = 0
        return months.map { month in
            defer { top += Self.labelHeight + CGFloat(weeks(of: month).count) * height }
            return top
        }
    }

    /// Where week `week` of `month` lies at the current height.
    func rowFrame(_ key: WeekKey) -> CGRect? {
        guard let index = months.firstIndex(of: key.month) else { return nil }
        let top = tops[index] + Self.labelHeight + CGFloat(key.week) * rowHeight
        return CGRect(x: 0, y: top, width: bounds.width, height: rowHeight)
    }

    /// Lays the months out around `month`, keeping what is on the screen in place.
    func lay(around month: String) {
        let shown = months.isEmpty ? nil : topMonth
        let shownOffset = shown.map { contentOffset.y - offset(toTopOf: $0) }
        months = (-Self.monthsAround...Self.monthsAround).map { CalendarDates.shiftedMonth(month, by: $0) }
        relayHeights()
        for (key, row) in rows where !months.contains(key.month) {
            recycle(row, key: key)
        }
        for (key, label) in labels where !months.contains(key) {
            label.removeFromSuperview()
            labels[key] = nil
        }
        if let shown, let shownOffset, months.contains(shown) {
            contentOffset.y = offset(toTopOf: shown) + shownOffset
        }
    }

    /// Works the tops and the content's height out again for the current height of a week.
    func relayHeights() {
        tops = tops(at: rowHeight)
        let last = months.last.map { CGFloat(weeks(of: $0).count) * rowHeight + Self.labelHeight } ?? 0
        contentSize = CGSize(width: bounds.width, height: (tops.last ?? 0) + last)
    }

    /// Places the weeks and month names on the screen, and those `extraRange` asks for, at the current height; makes
    /// those that come into view and puts away those that left it, unless a zoom is being carried. A day whose
    /// arrangement changes moves to it on its own when `animatesChanges`.
    func layOutVisible(animatesChanges: Bool = true) {
        let screen = (contentOffset.y - Self.buffer)...(contentOffset.y + bounds.height + Self.buffer)
        let range = extraRange.map { min($0.lowerBound, screen.lowerBound)...max($0.upperBound, screen.upperBound) }
            ?? screen
        var wanted = Set<WeekKey>()
        var placed = Set<String>()
        let width = bounds.width / 7
        for (index, month) in months.enumerated() {
            let monthWeeks = weeks(of: month)
            let top = tops[index]
            let bottom = top + Self.labelHeight + CGFloat(monthWeeks.count) * rowHeight
            guard bottom >= range.lowerBound, top <= range.upperBound else { continue }
            if !isMorphing || labels[month] != nil {
                placeLabel(month, top: top, width: width)
                placed.insert(month)
            }
            for week in monthWeeks.indices {
                let rowTop = top + Self.labelHeight + CGFloat(week) * rowHeight
                guard rowTop + rowHeight >= range.lowerBound, rowTop <= range.upperBound else { continue }
                let key = WeekKey(month: month, week: week)
                // A zoom carried by Core Animation moves the weeks it noted and makes no new ones.
                if isMorphing, rows[key] == nil { continue }
                wanted.insert(key)
                let row = rows[key] ?? makeRow(key, dates: monthWeeks[week])
                row.frame = CGRect(x: 0, y: rowTop, width: bounds.width, height: rowHeight)
                row.layOut(rowHeight: rowHeight, width: width, animatesChanges: animatesChanges)
            }
        }
        if !isMorphing {
            for (key, row) in rows where !wanted.contains(key) { recycle(row, key: key) }
            // A name keeps the place it was given, so one whose month left the range would stay at that place in the
            // content while the weeks grow or shrink around it, and cross the weeks of other months.
            for (month, label) in labels where !placed.contains(month) {
                label.removeFromSuperview()
                labels[month] = nil
            }
        }
        reportMeasures()
    }

    /// Notes every week and month name laid out, for a morph.
    func noteAll(in morph: inout CalendarLayerMorph) {
        morph.note(layer, deep: false)
        for row in rows.values { morph.note(row.layer) }
        for label in labels.values { morph.note(label.layer, deep: false) }
    }

    // MARK: - Scroll
    /// The month whose weeks are at the top of the screen.
    var topMonth: String? {
        let line = contentOffset.y + 1
        let index = tops.lastIndex { $0 + Self.labelHeight <= line } ?? tops.indices.first
        guard let index else { return nil }
        return months[index]
    }

    /// Scrolls `offset` to the top, along the system's scroll animation when `animated`.
    func scroll(to offset: CGFloat, animated: Bool) {
        guard abs(offset - contentOffset.y) > 0.5 else { return }
        if animated {
            isAnimatingScroll = true
            setContentOffset(CGPoint(x: 0, y: offset), animated: true)
        } else {
            contentOffset.y = offset
        }
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        let offset = contentOffset.y
        if isTracking || isDecelerating || isAnimatingScroll {
            onScroll?(lastOffset, offset, bounds.height)
        }
        lastOffset = offset
        // A zoom keeps the month the title names until the months are scrolled, as the system Calendar's does.
        guard isTracking || isDecelerating || isAnimatingScroll else { return }
        if let month = topMonth, month != reportedTop {
            reportedTop = month
            onTopMonth?(month)
        }
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        onFinger?(true)
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { rest() }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        rest()
    }

    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
        isAnimatingScroll = false
        rest()
    }

    // MARK: - Constants
    /// Months laid out on each side of the one they were laid out for; laid out again when the screen nears an end.
    static let monthsAround = 18
    /// The height of a month's short name above its first week.
    static let labelHeight: CGFloat = 34
    /// How far beyond the screen the weeks are laid out, so a quick scroll finds them ready.
    static let buffer: CGFloat = 200

    private var reportedTop: String?
}

// MARK: - Private
private extension CalendarMonthGridView {

    /// The months came to rest: they are laid out again around the top one when it nears either end.
    func rest() {
        onFinger?(false)
        guard let top = topMonth, let index = months.firstIndex(of: top),
              index < 4 || index > months.count - 5 else { return }
        lay(around: top)
    }

    func placeLabel(_ month: String, top: CGFloat, width: CGFloat) {
        let label = labels[month] ?? {
            let label = UILabel()
            let size = UIFont.preferredFont(forTextStyle: .subheadline).pointSize
            label.font = .systemFont(ofSize: size, weight: .semibold)
            label.textAlignment = .center
            label.text = CalendarDates.monthShortName(month)
            label.isAccessibilityElement = false
            addSubview(label)
            labels[month] = label
            return label
        }()
        label.textColor = month == CalendarDates.firstOfMonth(content.today) ? UIColor(Theme.Colors.today) : .label
        let column = CGFloat(CalendarDates.isoWeekday(month) - 1)
        label.frame = CGRect(x: column * width, y: top, width: width, height: Self.labelHeight)
    }

    func makeRow(_ key: WeekKey, dates: [String?]) -> Row {
        let row = spareRows.popLast() ?? Row()
        if row.superview == nil { addSubview(row) }
        row.isHidden = false
        row.show(dates, content: content, onOpen: onOpen)
        rows[key] = row
        return row
    }

    func recycle(_ row: Row, key: WeekKey) {
        rows[key] = nil
        row.isHidden = true
        Self.removeAnimations(row.layer)
        spareRows.append(row)
    }

    func refreshDays() {
        for (key, row) in rows {
            row.show(weeks(of: key.month)[key.week], content: content, onOpen: onOpen)
        }
        for (month, label) in labels {
            label.textColor = month == CalendarDates.firstOfMonth(content.today) ? UIColor(Theme.Colors.today) : .label
        }
        layOutVisible()
    }

    /// Tells where the selected day's week and number lie, worked out from the layout whether or not they are laid out.
    func reportMeasures() {
        let day = content.selectedDay
        guard !day.isEmpty else { return }
        let month = CalendarDates.firstOfMonth(day)
        guard let index = weeks(of: month).firstIndex(where: { $0.contains(day) }),
              let frame = rowFrame(WeekKey(month: month, week: index)) else { return }
        let row = frame.offsetBy(dx: 0, dy: -contentOffset.y)
        let width = bounds.width / 7
        let column = CGFloat(CalendarDates.isoWeekday(day) - 1)
        let number = CGRect(
            x: column * width + (width - CalendarMonthCell.digitSize) / 2,
            y: row.minY + CalendarMonthCell.digitTop,
            width: CalendarMonthCell.digitSize,
            height: CalendarMonthCell.digitSize
        )
        onMeasures?(row, index, number)
    }

    /// A tapped item shows its full colour before its details open, and keeps it until they cover it, as in the day.
    func open(item id: String, in cell: CalendarMonthDayCell) {
        cell.highlight(id)
        Task { @MainActor [weak self, weak cell] in
            try? await Task.sleep(for: .milliseconds(CalendarDayHighlight.showMilliseconds))
            self?.onOpenItem?(id)
            try? await Task.sleep(for: .milliseconds(CalendarDayHighlight.holdMilliseconds))
            cell?.highlight(nil)
        }
    }

    @objc
    func tapped(_ recognizer: UITapGestureRecognizer) {
        let point = recognizer.location(in: self)
        for row in rows.values where !row.isHidden && row.frame.contains(point) {
            let local = convert(point, to: row)
            // In a detailed week a tap on an item opens the item; anywhere else on the day opens the day.
            if let (cell, id) = row.item(at: local) {
                open(item: id, in: cell)
            } else if let date = row.date(at: local) {
                onOpen?(date)
            }
            return
        }
    }
}

// MARK: - Row
extension CalendarMonthGridView {

    /// A week: seven days side by side.
    final class Row: UIView {

        private let cells = (0..<7).map { _ in CalendarMonthDayCell() }

        override init(frame: CGRect) {
            super.init(frame: frame)
            cells.forEach(addSubview)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { nil }

        func show(_ dates: [String?], content: Content, onOpen: ((String) -> Void)?) {
            for (index, cell) in cells.enumerated() {
                let date = index < dates.count ? dates[index] : nil
                cell.show(date, items: date.flatMap { content.items[$0] } ?? [], today: content.today)
                cell.onOpen = date.map { date in { onOpen?(date) } }
            }
        }

        func layOut(rowHeight: CGFloat, width: CGFloat, animatesChanges: Bool) {
            for (index, cell) in cells.enumerated() {
                cell.frame = CGRect(x: CGFloat(index) * width, y: 0, width: width, height: rowHeight)
                var morph = CalendarLayerMorph()
                let isChanged = cell.layOut(rowHeight: rowHeight, width: width) { morph.note($0) }
                if isChanged, animatesChanges { morph.animate(.change) }
            }
        }

        func date(at point: CGPoint) -> String? {
            cells.first { !$0.isHidden && $0.frame.contains(point) }?.date
        }

        func item(at point: CGPoint) -> (CalendarMonthDayCell, String)? {
            guard let cell = cells.first(where: { !$0.isHidden && $0.frame.contains(point) }),
                  let id = cell.itemID(at: CGPoint(x: point.x - cell.frame.minX, y: point.y - cell.frame.minY))
            else { return nil }
            return (cell, id)
        }
    }
}
#endif
