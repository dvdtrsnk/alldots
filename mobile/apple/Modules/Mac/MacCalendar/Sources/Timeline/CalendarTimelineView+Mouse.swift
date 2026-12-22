import AppKit
import CoreKit
import MacKit

/// What the pointer holds since it was pressed.
struct TimelinePress {

    enum What {

        case item(CalendarItem, edge: CalendarEdge?)
        /// A task taken out of the event it sits in.
        case taskRow(CalendarEventTask, host: CalendarItem)
        case empty(minutes: Int)
        case emptyStrip
        case night(CalendarSleep, edge: CalendarEdge?)
        case divider(height: CGFloat)
        case header
    }

    let what: What
    let start: CGPoint
    /// The day under the pointer when it was pressed, and the minutes of it.
    let day: CalDay
    let minutes: Int
    /// How far into the item the pointer took it: in minutes from its start, and in days from its first.
    var grabbedMinutes = 0
    var grabbedDays = 0
    var isDragging = false
    /// The original stays and a copy is made where it is dropped.
    var isCopying = false
    /// Since when the pointer rests at a side of the days, which turns them.
    var sideSince: TimeInterval?
}

// MARK: - Places
extension CalendarTimelineView {

    /// What a point of the timeline is over.
    enum Place {

        case day(CalDay, TimelineDayView.Hit, minutes: Int)
        case strip(CalDay, TimelineStripView.Hit)
        case header(CalDay)
        case divider
        case arrow
        case gutter
    }

    func day(at point: CGPoint) -> CalDay {
        let column = (point.x - TimelineMetrics.gutter) / dayWidth + position
        let shown = shownDays
        return min(max(CalDay(Int(column.rounded(.down))), shown.lowerBound), shown.upperBound)
    }

    func minutes(at point: CGPoint) -> Int { metrics.minutes(at: convert(point, to: document).y) }

    func place(at point: CGPoint) -> Place {
        if let arrow = chrome.arrow, arrow.insetBy(dx: -4, dy: 0).contains(point) { return .arrow }
        if abs(point.y - stripClip.frame.maxY) <= 3 { return .divider }
        guard point.x >= TimelineMetrics.gutter else { return .gutter }
        let day = day(at: point)
        if point.y < headerClip.frame.maxY { return .header(day) }
        if point.y < stripClip.frame.maxY {
            guard let strip = strips[stripStart(of: day)] else { return .gutter }
            return .strip(day, strip.hit(at: convert(point, to: strip)))
        }
        guard let view = days[day] else { return .gutter }
        return .day(day, view.hit(at: convert(point, to: view)), minutes: minutes(at: point))
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        guard let found = super.hitTest(point) else { return nil }
        // Everything is drawn; only the scroller is a control of its own.
        return found is NSScroller ? found : self
    }

    override var acceptsFirstResponder: Bool { true }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { false }
}

// MARK: - Press
extension CalendarTimelineView {

    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        let point = convert(event.locationInWindow, from: nil)
        press = nil
        switch place(at: point) {
        case .arrow:
            chosenStripHeight = chosenStripHeight == nil ? stripContentHeight : nil
            refresh()
        case .divider:
            press = pressed(.divider(height: stripHeight), at: point)
        case .header:
            press = pressed(.header, at: point)
        case .gutter:
            actions?.select(nil, on: day(at: point), opens: false)
        case .strip(let day, let hit):
            pressStrip(hit, day: day, at: point, event: event)
        case .day(let day, let hit, let minutes):
            pressDay(hit, day: day, minutes: minutes, at: point, event: event)
        }
    }

    private func pressed(_ what: TimelinePress.What, at point: CGPoint) -> TimelinePress {
        TimelinePress(what: what, start: point, day: day(at: point), minutes: minutes(at: point))
    }

    private func pressStrip(_ hit: TimelineStripView.Hit, day: CalDay, at point: CGPoint, event: NSEvent) {
        switch hit {
        case .check(let item):
            actions?.toggle(taskId: item.id, inEventId: nil)
        case .bar(let bar, let edge):
            var press = pressed(.item(bar.item, edge: edge), at: point)
            press.grabbedDays = day - (bar.item.firstDay ?? day)
            self.press = press
        case .empty:
            guard event.clickCount == 2 else {
                actions?.select(nil, on: day, opens: false)
                press = pressed(.emptyStrip, at: point)
                return
            }
            actions?.draw(CalendarDraft(day: day, endDay: day, allDay: true, hasTimes: false))
            actions?.openDraft()
        }
    }

    private func pressDay(_ hit: TimelineDayView.Hit, day: CalDay, minutes: Int, at point: CGPoint, event: NSEvent) {
        switch hit {
        case .check(let item):
            actions?.toggle(taskId: item.id, inEventId: nil)
        case .taskRow(let task, let item, let isCheck):
            if isCheck {
                if !task.isLocked { actions?.toggle(taskId: task.id, inEventId: item.id) }
            } else {
                press = pressed(.taskRow(task, host: item), at: point)
            }
        case .block(let item, let edge):
            var press = pressed(.item(item, edge: edge), at: point)
            press.grabbedDays = day - (item.firstDay ?? day)
            press.grabbedMinutes = minutes - (item.timeFrom ?? item.startMinutes ?? minutes)
            self.press = press
        case .sleep(let sleep, let edge):
            press = pressed(.night(sleep, edge: edge), at: point)
        case .carried:
            break
        case .empty:
            guard event.clickCount == 2 else {
                actions?.select(nil, on: day, opens: false)
                press = pressed(.empty(minutes: minutes), at: point)
                return
            }
            // A new event begins on the half hour the click is in and lasts an hour.
            let start = min(minutes / 30 * 30, CalendarFormats.minutesPerDay - 60)
            actions?.draw(CalendarDraft(day: day, endDay: day, start: start, end: start + 60))
            actions?.openDraft()
        }
    }

    override func mouseDragged(with event: NSEvent) {
        guard var press else { return }
        let point = convert(event.locationInWindow, from: nil)
        if !press.isDragging {
            guard hypot(point.x - press.start.x, point.y - press.start.y) > 3 else { return }
            press.isDragging = true
            if case .item(let item, let edge) = press.what {
                guard item.isMovable else {
                    self.press = nil
                    return
                }
                press.isCopying = event.modifierFlags.contains(.option) && edge == nil && item.kind != .trace
            }
            self.press = press
            startAutoscroll()
        }
        // Beside the calendar an item is not moved in time any more, it is on its way to Semp.
        if case .item(let item, edge: nil) = press.what, let target = item.sempTarget, isBeside(point) {
            _ = cancelDrag()
            return beginSempDrag(target, event: event)
        }
        follow(point)
    }

    private func isBeside(_ point: CGPoint) -> Bool { point.x < bounds.minX - 12 || point.x > bounds.maxX + 12 }

    override func mouseUp(with event: NSEvent) {
        stopAutoscroll()
        defer { press = nil }
        guard let press else { return }
        let point = convert(event.locationInWindow, from: nil)
        if press.isDragging {
            drop(press, at: point)
        } else {
            click(press)
        }
    }

    private func click(_ press: TimelinePress) {
        switch press.what {
        case .item(let item, _): actions?.select(item, on: press.day, opens: true)
        case .taskRow(let task, _): actions?.openTask(id: task.id, on: press.day)
        case .night(let sleep, _): actions?.openSleep(night: sleep.night)
        case .header: actions?.openDay(press.day)
        case .empty, .emptyStrip, .divider: break
        }
    }

    override func rightMouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        super.rightMouseDown(with: event)
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        switch place(at: convert(event.locationInWindow, from: nil)) {
        case .day(let day, .block(let item, _), _), .day(let day, .check(let item), _),
             .strip(let day, .check(let item)):
            actions?.select(item, on: day, opens: false)
            return actions?.menu(for: .item(item, day: day))
        case .strip(let day, .bar(let bar, _)):
            actions?.select(bar.item, on: day, opens: false)
            return actions?.menu(for: .item(bar.item, day: day))
        case .day(let day, _, let minutes):
            return actions?.menu(for: .empty(day: day, minutes: minutes / 15 * 15))
        case .strip(let day, .empty), .header(let day):
            return actions?.menu(for: .empty(day: day, minutes: nil))
        case .divider, .arrow, .gutter:
            return nil
        }
    }
}

// MARK: - Pointer
extension CalendarTimelineView {

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        tracking.map(removeTrackingArea)
        let area = NSTrackingArea(
            rect: .zero, options: [.mouseMoved, .activeInKeyWindow, .inVisibleRect], owner: self
        )
        addTrackingArea(area)
        tracking = area
    }

    override func mouseMoved(with event: NSEvent) {
        let place = place(at: convert(event.locationInWindow, from: nil))
        cursor(over: place).set()
        let words = tip(over: place)
        if toolTip != words { toolTip = words }
    }

    override func cursorUpdate(with event: NSEvent) {
        cursor(over: place(at: convert(event.locationInWindow, from: nil))).set()
    }

    private func cursor(over place: Place) -> NSCursor {
        switch place {
        case .divider, .day(_, .block(_, edge: .some), _), .day(_, .sleep(_, edge: .some), _): .resizeUpDown
        case .strip(_, .bar(_, edge: .some)): .resizeLeftRight
        default: .arrow
        }
    }

    private func tip(over place: Place) -> String? {
        switch place {
        case .day(_, .block(let item, _), _), .strip(_, .check(let item)): item.spoken
        case .strip(_, .bar(let bar, _)): bar.item.spoken
        case .day(_, .taskRow(let task, _, _), _):
            [task.title, task.stateNote].compactMap { $0 }.joined(separator: ", ")
        default: nil
        }
    }
}
