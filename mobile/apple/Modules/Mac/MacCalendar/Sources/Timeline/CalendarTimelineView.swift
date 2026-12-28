import AppKit
import CoreKit

/// The week and the day hour by hour. A run of days (`span`) is in view; two fingers across move it smoothly and it
/// comes to rest on the next run, two fingers up and down scroll the hours, and a pinch makes the hours taller. Each
/// day is drawn once and then only moved, so a scroll costs no drawing.
final class CalendarTimelineView: CalendarGridView {

    // MARK: - Input
    struct Input: Equatable {

        /// Raised by every change of the days, which the grid asks for one by one.
        var version = 0
        var today = CalDay(0)
        var now = 0
        var selectedKey: String?
        var selectedDay: CalDay?
        /// Whether something stands beside the selected item or the draft and follows it.
        var isAnchored = false
        var drag: CalendarDrag?
        var sleepDrag: CalendarSleepDrag?
        var draft: CalendarDraft?
        var hourHeight = TimelineMetrics.standardHourHeight
    }

    // MARK: - Properties
    /// How many days are in view: 7, or 1.
    let span: Int

    // MARK: - Views
    let scroll = TimelineHoursScroll()
    let document = CalendarFlippedView()
    let grid = TimelineGridView()
    let nowLine = TimelineNowLine()
    let columnsClip = CalendarFlippedView()
    let headerClip = CalendarFlippedView()
    let stripClip = CalendarFlippedView()
    let chrome = TimelineChromeView()
    var days: [CalDay: TimelineDayView] = [:]
    var headers: [CalDay: TimelineHeaderDayView] = [:]
    var strips: [CalDay: TimelineStripView] = [:]

    // MARK: - State
    var input = Input()
    var metrics = TimelineMetrics()
    /// The first day in view; a fraction while the days move.
    var position: CGFloat
    /// The run of days the grid rests on or is on its way to.
    var target: CalDay
    var motion: CalendarMotion?
    var gesture = TimelineScrollGesture()
    /// How far the all-day row is scrolled, and the height the person gave it.
    var stripOffset: CGFloat = 0
    var stripHeight: CGFloat = TimelineMetrics.barPitch
    var chosenStripHeight: CGFloat? {
        didSet {
            let isExpanded = chosenStripHeight != nil
            if isExpanded != (oldValue != nil) { actions?.allDayRowChanged(isExpanded: isExpanded) }
        }
    }
    var press: TimelinePress?
    var autoscroll: Timer?
    var tracking: NSTrackingArea?
    var hasPlacedHours = false
    private var isFilling = false

    // MARK: - Init
    init(span: Int, first: CalDay) {
        self.span = span
        target = first
        position = CGFloat(first.number)
        super.init(frame: .zero)
        wantsLayer = true
        setUp()
        setAccessibilityElement(false)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    isolated deinit {
        autoscroll?.invalidate()
        motion?.stop()
    }

    private func setUp() {
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.scrollerStyle = .overlay
        scroll.autohidesScrollers = true
        scroll.documentView = document
        scroll.contentView.postsBoundsChangedNotifications = true
        [columnsClip, headerClip, stripClip].forEach { $0.clipsToBounds = true }
        document.addSubview(grid)
        document.addSubview(columnsClip)
        columnsClip.addSubview(nowLine)
        nowLine.wantsLayer = true
        nowLine.layer?.zPosition = 10
        [scroll, headerClip, stripClip, chrome].forEach(addSubview)
        chrome.toggle = { [weak self] in self?.toggleStrip() }
        NotificationCenter.default.addObserver(
            self, selector: #selector(hoursScrolled), name: NSView.boundsDidChangeNotification,
            object: scroll.contentView
        )
    }

    // MARK: - Input
    func show(_ new: Input) {
        let old = input
        guard new != old else { return }
        input = new
        if old.isAnchored, !new.isAnchored { takeKeyboard() }
        if new.hourHeight != metrics.hourHeight, gesture.pinch == nil {
            setHourHeight(new.hourHeight, keeping: scroll.contentView.bounds.height / 3)
        }
        refresh()
        // The hours are placed once today is known, on what the calendar opens at.
        if !hasPlacedHours, bounds.height > 0 { placeHours() }
        // An edit beside the item moved it out of the visible hours: they follow it, and what stands beside it stays.
        if new.isAnchored, new.version != old.version, let key = new.selectedKey, let day = new.selectedDay {
            reveal(key, on: day)
        }
        // The form of an event made with a command stands beside its block, which can be at any hour.
        if new.isAnchored, !old.isAnchored, let draft = new.draft, !draft.allDay {
            reveal(minutes: draft.start...max(draft.start, draft.endDay > draft.day ? draft.start + 60 : draft.end))
        }
        tellAnchor()
    }

    /// Draws what changed on the days that exist, and sizes the all-day row to the days in view.
    func refresh() {
        fill()
        for (day, view) in days { view.show(content(of: day), metrics: metrics) }
        for (day, header) in headers { header.isToday = day == input.today }
        for (first, strip) in strips { strip.show(stripContent(first: first)) }
        grid.metrics = metrics
        let isTodayShown = shownDays.contains(input.today)
        grid.now = isTodayShown ? input.now : nil
        grid.carriedStart = carriedStart
        layOutRow()
        layOutDays()
    }

    /// The days at least partly in view.
    var shownDays: ClosedRange<CalDay> {
        let first = Int(position.rounded(.down))
        let last = Int((position + CGFloat(span)).rounded(.up)) - 1
        return CalDay(first)...CalDay(max(first, last))
    }

    var dayWidth: CGFloat { max((bounds.width - TimelineMetrics.gutter) / CGFloat(span), 1) }

    // MARK: - Layout
    override var isFlipped: Bool { true }

    override func viewWillMove(toWindow newWindow: NSWindow?) {
        super.viewWillMove(toWindow: newWindow)
        // The display link and the timer would keep the view alive.
        guard newWindow == nil else { return }
        motion?.stop()
        motion = nil
        stopAutoscroll()
    }

    override func layout() {
        super.layout()
        layOutRow()
        layOutDays()
        if !hasPlacedHours, bounds.height > 0, input.today.number != 0 { placeHours() }
        tellAnchor()
    }

    @objc
    private func hoursScrolled() { tellAnchor() }

    /// Makes the days in view, and in the next moments the run on each side, so that a swipe finds them drawn.
    func fill() {
        make(shownDays)
        guard !isFilling else { return }
        isFilling = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            isFilling = false
            make((target + -span)...(target + (2 * span - 1)))
            drop()
            layOutDays()
        }
    }

    private func make(_ range: ClosedRange<CalDay>) {
        for number in range.lowerBound.number...range.upperBound.number {
            let day = CalDay(number)
            guard days[day] == nil else { continue }
            let view = TimelineDayView(day: day, metrics: metrics, isInWeek: span > 1)
            view.open = { [weak self] item in self?.actions?.select(item, on: day, opens: true) }
            view.openSleep = { [weak self] night in self?.actions?.openSleep(night: night) }
            view.show(content(of: day), metrics: metrics)
            days[day] = view
            columnsClip.addSubview(view, positioned: .below, relativeTo: nowLine)
            let header = TimelineHeaderDayView(day: day, isAlone: span == 1)
            header.isToday = day == input.today
            header.open = { [weak self] in self?.actions?.openDay(day) }
            headers[day] = header
            headerClip.addSubview(header)
            let first = stripStart(of: day)
            if strips[first] == nil {
                let strip = TimelineStripView(content: stripContent(first: first))
                strip.open = { [weak self] item, day in self?.actions?.select(item, on: day, opens: true) }
                strips[first] = strip
                stripClip.addSubview(strip)
            }
        }
    }

    /// Lets go of the days far from the ones in view.
    private func drop() {
        let kept = (min(target, shownDays.lowerBound) + -2 * span)...(max(target, shownDays.upperBound) + 3 * span)
        for (day, view) in days where !kept.contains(day) {
            view.removeFromSuperview()
            days[day] = nil
            headers.removeValue(forKey: day)?.removeFromSuperview()
        }
        for (first, strip) in strips where !kept.overlaps(first...(first + (span - 1))) {
            strip.removeFromSuperview()
            strips[first] = nil
        }
    }

    func stripStart(of day: CalDay) -> CalDay { span == 1 ? day : day.monday }

    /// Places the days, their names and their all-day rows for the present position.
    func layOutDays() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        let width = dayWidth
        let place = { (day: CalDay) in ((CGFloat(day.number) - self.position) * width).rounded() }
        let height = metrics.height
        let shown = shownDays
        for (day, view) in days {
            // The runs made ahead beside the one in view are nobody's to read yet.
            view.setAccessibilityHidden(!shown.contains(day))
            headers[day]?.setAccessibilityHidden(!shown.contains(day))
            let leading = place(day)
            view.frame = CGRect(x: leading, y: 0, width: place(day + 1) - leading, height: height)
            headers[day]?.frame = CGRect(
                x: leading, y: 0, width: place(day + 1) - leading, height: headerClip.bounds.height
            )
        }
        for (first, strip) in strips {
            strip.setAccessibilityHidden(!shown.overlaps(first...(first + (span - 1))))
            let leading = place(first)
            let needed = CGFloat(strip.laneCount) * TimelineMetrics.barPitch + 3
            strip.frame = CGRect(
                x: leading, y: -stripOffset, width: place(first + strip.content.columns) - leading,
                height: max(needed, stripClip.bounds.height + stripOffset)
            )
        }
        nowLine.frame = CGRect(
            x: 0, y: metrics.y(input.now) - 5, width: columnsClip.bounds.width, height: 10
        )
        let isTodayShown = shown.contains(input.today)
        nowLine.isHidden = !isTodayShown
        nowLine.today = isTodayShown ? place(input.today)...place(input.today + 1) : nil
    }

    /// Places the row of the names, the all-day row and the hours under each other.
    func layOutRow() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        stripHeight = wantedStripHeight
        stripOffset = min(max(stripOffset, 0), max(stripContentHeight - stripHeight, 0))
        let gutter = TimelineMetrics.gutter
        let width = max(bounds.width - gutter, 0)
        let header = TimelineMetrics.headerHeight
        headerClip.frame = CGRect(x: gutter, y: 0, width: width, height: header)
        stripClip.frame = CGRect(x: gutter, y: header, width: width, height: stripHeight)
        let top = header + stripHeight + 1
        chrome.frame = CGRect(x: 0, y: 0, width: bounds.width, height: top)
        chrome.stripHeight = stripHeight
        chrome.hidesItems = stripContentHeight > stripHeight + 1
        chrome.isExpanded = chosenStripHeight != nil
        scroll.frame = CGRect(x: 0, y: top, width: bounds.width, height: max(bounds.height - top, 0))
        let size = CGSize(width: bounds.width, height: metrics.height)
        if document.frame.size != size { document.frame.size = size }
        grid.frame = document.bounds
        columnsClip.frame = CGRect(x: gutter, y: 0, width: width, height: metrics.height)
    }
}

/// The scroll of the hours. It handles each event as it comes: the scroll view's own way takes the events after the
/// first out of the queue, and with them a movement across that follows, which is the timeline's.
final class TimelineHoursScroll: NSScrollView {

    override static var isCompatibleWithResponsiveScrolling: Bool { false }

    /// Always over the hours: AppKit puts the system's style back when a mouse comes or goes, and a bar beside the
    /// hours would take its width from them and move them off their days.
    override var scrollerStyle: NSScroller.Style {
        didSet { if scrollerStyle != .overlay { super.scrollerStyle = .overlay } }
    }
}

/// A view that measures from its top.
final class CalendarFlippedView: NSView {

    override var isFlipped: Bool { true }
}
