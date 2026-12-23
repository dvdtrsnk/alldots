import AppKit
import CoreKit

/// The month as weeks under each other in one endless scroll, which comes to rest at the beginning of a week. The month
/// that fills most of the view is the one the calendar is on.
final class CalendarMonthView: CalendarGridView {

    // MARK: - Input
    struct Input: Equatable {

        var version = 0
        var today = CalDay(0)
        var now = 0
        var month = CalDay(0)
        var selectedKey: String?
        var selectedDay: CalDay?
        var isAnchored = false
        /// The day whose items are listed in a popover.
        var listedDay: CalDay?
        var drag: CalendarDrag?
        var draft: CalendarDraft?
    }

    // MARK: - Views
    let names = CalendarWeekdayNames()
    let scroll = CalendarMonthScroll()
    let document = CalendarFlippedView()
    var weeks: [CalDay: CalendarMonthWeekView] = [:]

    // MARK: - State
    var input = Input()
    /// The Monday the document begins with, far before anything the person scrolls to.
    let origin: CalDay
    private(set) var rowHeight: CGFloat = 0
    /// The week to begin with, until the view has a size.
    private var start: CalDay
    var motion: CalendarMotion?
    var press: MonthPress?
    var tracking: NSTrackingArea?

    // MARK: - Constants
    static let namesHeight: CGFloat = 26
    private static let weekCount = 52 * 100

    // MARK: - Init
    init(month: CalDay) {
        start = month.firstOfMonth.monday
        origin = start + -7 * (Self.weekCount / 2)
        super.init(frame: .zero)
        wantsLayer = true
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = false
        scroll.verticalScrollElasticity = .allowed
        scroll.documentView = document
        scroll.contentView.postsBoundsChangedNotifications = true
        scroll.onBegin = { [weak self] in
            self?.motion?.stop()
            self?.motion = nil
        }
        scroll.onRest = { [weak self] in self?.rest() }
        addSubview(names)
        addSubview(scroll)
        NotificationCenter.default.addObserver(
            self, selector: #selector(scrolled), name: NSView.boundsDidChangeNotification, object: scroll.contentView
        )
        setAccessibilityElement(false)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    isolated deinit { motion?.stop() }

    // MARK: - Input
    func show(_ new: Input) {
        guard new != input else { return }
        if input.isAnchored, !new.isAnchored { takeKeyboard() }
        input = new
        refresh()
        tellAnchor()
    }

    private func refresh() {
        for (monday, view) in weeks { view.show(content(of: monday)) }
    }

    // MARK: - Layout
    override var isFlipped: Bool { true }

    override func viewWillMove(toWindow newWindow: NSWindow?) {
        super.viewWillMove(toWindow: newWindow)
        // The display link would keep the view alive.
        guard newWindow == nil else { return }
        motion?.stop()
        motion = nil
    }

    override func layout() {
        super.layout()
        let top = Self.namesHeight
        names.frame = CGRect(x: 0, y: 0, width: bounds.width, height: top)
        let first = rowHeight > 0 ? topWeek : start
        let part = rowHeight > 0 ? scroll.contentView.bounds.minY / rowHeight - CGFloat((first - origin) / 7) : 0
        scroll.frame = CGRect(x: 0, y: top, width: bounds.width, height: max(bounds.height - top, 0))
        guard scroll.frame.height > 0 else { return }
        let rows = scroll.frame.height > 800 ? 6 : 5
        rowHeight = (scroll.frame.height / CGFloat(rows)).rounded(.up)
        document.frame = CGRect(
            x: 0, y: 0, width: bounds.width, height: rowHeight * CGFloat(Self.weekCount)
        )
        scrollTo((CGFloat((first - origin) / 7) + part) * rowHeight)
        tile()
        tellAnchor()
    }

    /// The week the view rests on or is on its way to.
    var restingWeek: CalDay { motion == nil ? topWeek : start }

    var topWeek: CalDay {
        guard rowHeight > 0 else { return start }
        return origin + Int((scroll.contentView.bounds.minY / rowHeight + 0.01).rounded(.down)) * 7
    }

    /// Makes the weeks in view and a few around them, and lets go of the others.
    private func tile() {
        guard rowHeight > 0 else { return }
        let visible = scroll.contentView.bounds
        let first = Int((visible.minY / rowHeight).rounded(.down)) - 3
        let last = Int((visible.maxY / rowHeight).rounded(.up)) + 3
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        for (monday, view) in weeks where !(first - 4...last + 4).contains((monday - origin) / 7) {
            view.removeFromSuperview()
            weeks[monday] = nil
        }
        for index in max(first, 0)...max(last, 0) {
            let monday = origin + index * 7
            let view = weeks[monday] ?? make(monday)
            view.frame = CGRect(x: 0, y: CGFloat(index) * rowHeight, width: bounds.width, height: rowHeight)
        }
    }

    private func make(_ monday: CalDay) -> CalendarMonthWeekView {
        let view = CalendarMonthWeekView(content: content(of: monday))
        view.open = { [weak self] item, day in self?.actions?.select(item, on: day, opens: true) }
        view.openDay = { [weak self] day in self?.actions?.openDay(day) }
        weeks[monday] = view
        document.addSubview(view)
        return view
    }

    // MARK: - Scrolling
    func scrollTo(_ offset: CGFloat) {
        scroll.contentView.scroll(to: CGPoint(x: 0, y: offset))
        scroll.reflectScrolledClipView(scroll.contentView)
    }

    @objc
    private func scrolled() {
        tile()
        tellAnchor()
        guard motion == nil, press?.isDragging != true, rowHeight > 0 else { return }
        tellMonth()
    }

    /// The day at two fifths of the view's height names the month: the view of a month begins with the end of the one
    /// before it and ends in the next.
    func tellMonth() {
        guard rowHeight > 0 else { return }
        let middle = scroll.contentView.bounds.minY + scroll.contentView.bounds.height * 0.4
        let monday = origin + Int((middle / rowHeight).rounded(.down)) * 7
        actions?.arrived(at: monday + 3)
    }

    /// The scroll came to rest: it goes on to the nearest beginning of a week.
    private func rest() {
        guard rowHeight > 0, motion == nil else { return }
        let week = (scroll.contentView.bounds.minY / rowHeight).rounded()
        guard abs(week * rowHeight - scroll.contentView.bounds.minY) > 0.5 else { return }
        glide(to: week * rowHeight)
    }

    func go(toMonth month: CalDay, animated: Bool) {
        go(toWeek: month.firstOfMonth.monday, animated: animated, month: month)
    }

    /// Brings the week of `day` into view, leaving the view where it is when the week shows already.
    func go(toWeekOf day: CalDay, animated: Bool) {
        let rows = Int((scroll.contentView.bounds.height / max(rowHeight, 1)).rounded())
        let shown = topWeek...(topWeek + (max(rows, 1) * 7 - 1))
        guard !shown.contains(day) || !day.isSameMonth(as: input.month) else { return }
        go(toWeek: day.firstOfMonth.monday, animated: animated, month: day)
    }

    func go(toWeek monday: CalDay, animated: Bool, month: CalDay? = nil) {
        motion?.stop()
        motion = nil
        start = monday
        if let month { actions?.arrived(at: month) }
        guard rowHeight > 0 else { return }
        let goal = CGFloat((monday - origin) / 7) * rowHeight
        let isNear = abs(goal - scroll.contentView.bounds.minY) < scroll.contentView.bounds.height * 3
        if animated, isNear, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            glide(to: goal)
        } else {
            scrollTo(goal)
        }
    }

    private func glide(to goal: CGFloat) {
        motion?.stop()
        motion = CalendarMotion(
            in: self, from: scroll.contentView.bounds.minY, to: goal
        ) { [weak self] offset, isDone in
            guard let self else { return }
            scrollTo(isDone ? goal : offset)
            guard isDone else { return }
            motion = nil
            if press?.isDragging != true { tellMonth() }
        }
    }
}

// MARK: - Weeks
extension CalendarMonthView {

    func content(of monday: CalDay) -> CalendarMonthWeekView.Content {
        let items = (0..<7).map { offset in
            // Sleep has no line in the month, nor what is only a trace of a day.
            (actions?.state(of: monday + offset)?.items ?? []).filter { $0.kind != .trace && $0.kind != .sleep }
        }
        var content = CalendarMonthWeekView.Content(
            monday: monday, lanes: CalendarLanes(first: monday, days: items), today: input.today, month: input.month
        )
        content.now = input.now
        content.selectedKey = input.selectedKey
        let week = monday...(monday + 6)
        if let draft = input.draft, week.overlaps(draft.day...draft.endDay) {
            let columns = columns(from: draft.day, to: draft.endDay, monday: monday)
            content.marked = columns
            content.carried = CalendarBar(
                item: draft.item, columns: columns, lane: 0, continuesBefore: draft.day < monday,
                continuesAfter: draft.endDay > monday + 6
            )
        }
        guard let drag = input.drag, let from = CalDay(key: drag.date), let item = actions?.item(withId: drag.itemId)
        else { return content }
        if press?.isCopying != true { content.leftId = drag.itemId }
        let last = item.allDay ? drag.endDate.flatMap(CalDay.init(key:)) ?? from : from
        guard week.overlaps(from...last) else { return content }
        let columns = columns(from: from, to: last, monday: monday)
        content.marked = columns
        content.carried = CalendarBar(
            item: item, columns: columns, lane: 0, continuesBefore: from < monday, continuesAfter: last > monday + 6
        )
        return content
    }

    private func columns(from first: CalDay, to last: CalDay, monday: CalDay) -> ClosedRange<Int> {
        max(first - monday, 0)...min(last - monday, 6)
    }

    /// Tells where the selected item, the draft or the listed day is.
    func tellAnchor() {
        guard input.isAnchored else { return }
        actions?.place(anchor: anchor)
    }

    private var anchor: CGRect? {
        let found: (view: CalendarMonthWeekView, frame: CGRect?)?
        if let draft = input.draft {
            found = weeks[draft.day.monday].map { view in (view, view.content.carried.map(view.frame(of:))) }
        } else if let day = input.listedDay {
            found = weeks[day.monday].map { ($0, $0.moreFrame(day.weekday - 1) ?? $0.columnFrame(day.weekday - 1)) }
        } else if let day = input.selectedDay, let key = input.selectedKey {
            found = weeks[day.monday].map { ($0, $0.frame(ofItem: key) ?? $0.moreFrame(day.weekday - 1)) }
        } else {
            found = nil
        }
        guard let found, let frame = found.frame else { return nil }
        let visible = convert(frame, from: found.view).intersection(scroll.frame)
        return visible.isEmpty ? nil : visible
    }
}

/// A scroll view that says when the fingers took it and when it came to rest.
final class CalendarMonthScroll: NSScrollView {

    var onBegin: (@MainActor () -> Void)?
    var onRest: (@MainActor () -> Void)?
    private var resting: Task<Void, Never>?

    override func scrollWheel(with event: NSEvent) {
        if event.phase.contains(.began) || event.phase.contains(.mayBegin) { onBegin?() }
        super.scrollWheel(with: event)
        resting?.cancel()
        // Neither a finger nor the momentum says that nothing more comes, so rest is a moment without either.
        guard !event.phase.contains(.changed) || !event.momentumPhase.isEmpty else { return }
        resting = Task { [weak self] in
            guard (try? await Task.sleep(for: .milliseconds(90))) != nil else { return }
            self?.onRest?()
        }
    }
}

/// The names of the days over the columns of the month.
final class CalendarWeekdayNames: NSView {

    override var isFlipped: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func setFrameSize(_ newSize: NSSize) {
        if newSize != frame.size { needsDisplay = true }
        super.setFrameSize(newSize)
    }

    override func draw(_ dirtyRect: NSRect) {
        let isWide = bounds.width > 900
        for weekday in 1...7 {
            let left = bounds.width * CGFloat(weekday - 1) / 7
            let words = CalendarPainter.text(
                isWide ? CalendarFormats.fullWeekday(weekday) : CalendarFormats.weekday(weekday),
                font: .systemFont(ofSize: 12), color: weekday >= 6 ? .tertiaryLabelColor : .secondaryLabelColor,
                alignment: .right
            )
            CalendarPainter.line(words, in: CGRect(
                x: left, y: 0, width: bounds.width / 7 - 7, height: bounds.height
            ))
        }
    }
}
