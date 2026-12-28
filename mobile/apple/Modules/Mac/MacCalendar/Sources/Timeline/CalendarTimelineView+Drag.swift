import AppKit
import CoreKit

// MARK: - Following the pointer
extension CalendarTimelineView {

    /// Carries what is held to `point`.
    func follow(_ point: CGPoint) {
        guard let press, press.isDragging else { return }
        switch press.what {
        case .item(let item, let edge): if item.isMovable { carry(item, edge: edge, to: point, press: press) }
        case .taskRow(let task, _): carry(task, to: point)
        case .empty(let minutes): stretchDraft(from: minutes, to: point, press: press)
        case .emptyStrip:
            let day = day(at: point)
            actions?.draw(CalendarDraft(
                day: min(press.day, day), endDay: max(press.day, day), allDay: true, hasTimes: false
            ))
        case .night(let sleep, let edge):
            let delta = Int(((point.y - press.start.y) / metrics.hourHeight * 60).rounded())
            actions?.drag(.sleepDrag(night: sleep.night, edge: edge, deltaMinutes: delta))
        case .divider(let height):
            let wanted = max(height + point.y - press.start.y, TimelineMetrics.barPitch)
            chosenStripHeight = wanted
            layOutRow()
            layOutDays()
        case .header:
            break
        }
    }

    private func isOnStrip(_ point: CGPoint) -> Bool { point.y < stripClip.frame.maxY }

    private func carry(_ item: CalendarItem, edge: CalendarEdge?, to point: CGPoint, press: TimelinePress) {
        let day = day(at: point)
        let minutes = minutes(at: point)
        if let edge {
            let raw = item.allDay ? nil : minutes
            actions?.drag(.dragEdge(itemId: item.id, edge: edge, day: day.key, rawMinutes: raw))
            return
        }
        if item.isTask, !isOnStrip(point), let event = event(at: point, besides: item) {
            actions?.drag(.dragMove(
                itemId: item.id, day: day.key, rawStart: minutes, overAllDayRow: false, overEventId: event.id
            ))
            return
        }
        // The trace of a past day keeps its day.
        let first = item.kind == .trace ? item.firstDay ?? day : day + -press.grabbedDays
        if isOnStrip(point) {
            if item.allDay {
                actions?.drag(.dragToDay(itemId: item.id, day: first.key, rawStart: nil))
            } else {
                actions?.drag(.dragMove(
                    itemId: item.id, day: day.key, rawStart: 0, overAllDayRow: true, overEventId: nil
                ))
            }
        } else if item.allDay {
            // Out of the all-day row an item gets a time where the pointer is.
            actions?.drag(.dragMove(
                itemId: item.id, day: day.key, rawStart: max(minutes - 15, 0), overAllDayRow: false, overEventId: nil
            ))
        } else {
            let start = minutes - press.grabbedMinutes
            // Held by its part after midnight, an event starts on the day before.
            let shift = press.grabbedDays > 0 ? start.floorDivided(by: CalendarFormats.minutesPerDay) : 0
            let raw = max(start - shift * CalendarFormats.minutesPerDay, 0)
            actions?.drag(.dragToDay(itemId: item.id, day: (first + shift).key, rawStart: raw))
        }
    }

    /// The event under the pointer a task can be put into: its middle, so that a task can still be put beside it.
    private func event(at point: CGPoint, besides item: CalendarItem) -> CalendarItem? {
        guard let view = days[day(at: point)] else { return nil }
        let found: CalendarItem? = switch view.hit(at: convert(point, to: view), underCarried: true) {
        case .block(let event, edge: nil): event
        case .taskRow(_, let event, _): event
        case .block, .check, .carried, .sleep, .empty: nil
        }
        guard let found, found.kind == .event, found.editable, found.id != item.id else { return nil }
        return found
    }

    /// A task carried out of its event: onto another event, or to a day and a time.
    private func carry(_ task: CalendarEventTask, to point: CGPoint) {
        let day = day(at: point)
        let onStrip = isOnStrip(point)
        let start = min(
            TimelineMetrics.snapped(minutes(at: point)), CalendarFormats.minutesPerDay - TimelineMetrics.shortBlock
        )
        let end = start + TimelineMetrics.shortBlock
        var draft = CalendarDraft(day: day, endDay: day, allDay: onStrip, start: start, end: end)
        draft.title = task.title
        actions?.draw(draft)
    }

    private func stretchDraft(from minutes: Int, to point: CGPoint, press: TimelinePress) {
        let here = TimelineMetrics.snapped(self.minutes(at: point))
        let anchor = TimelineMetrics.snapped(minutes)
        // Drawn across the days it lasts all of them.
        let day = day(at: point)
        guard day == press.day else {
            actions?.draw(CalendarDraft(
                day: min(press.day, day), endDay: max(press.day, day), allDay: true, hasTimes: false
            ))
            return
        }
        let start = min(anchor, here, CalendarFormats.minutesPerDay - 15)
        actions?.draw(CalendarDraft(day: day, endDay: day, start: start, end: max(anchor, here, start + 15)))
    }
}

// MARK: - Dropping
extension CalendarTimelineView {

    func drop(_ press: TimelinePress, at point: CGPoint) {
        switch press.what {
        case .item(let item, _):
            guard item.isMovable else { return }
            actions?.endDrag(commit: !press.isCopying)
            guard press.isCopying, let drag = input.drag, let day = CalDay(key: drag.date) else { return }
            actions?.copy(item, to: day, minutes: drag.startMinutes, allDay: drag.allDay)
        case .taskRow(let task, let event):
            actions?.draw(nil)
            drop(task, from: event, at: point)
        case .empty, .emptyStrip:
            actions?.openDraft()
        case .night:
            actions?.drag(.endSleepDrag(commit: true))
        case .divider, .header:
            break
        }
    }

    private func drop(_ task: CalendarEventTask, from event: CalendarItem, at point: CGPoint) {
        let day = day(at: point)
        if !isOnStrip(point), let view = days[day] {
            switch view.hit(at: convert(point, to: view), underCarried: true) {
            case .block(let other, _) where other.kind == .event && other.editable,
                 .taskRow(_, let other, _) where other.kind == .event && other.editable:
                // Let go over its own event it stays there.
                if other.id != event.id { actions?.drag(.moveToEvent(itemId: task.id, eventId: other.id)) }
                return
            case .block, .taskRow, .check, .carried, .sleep, .empty: break
            }
        }
        actions?.drag(.pullFromEvent(
            itemId: task.id, day: day.key, rawStart: minutes(at: point), overAllDayRow: isOnStrip(point)
        ))
    }

    /// Escape while something is held: it goes back to where it was.
    func cancelDrag() -> Bool {
        guard let press, press.isDragging else { return false }
        stopAutoscroll()
        self.press = nil
        switch press.what {
        case .item: actions?.endDrag(commit: false)
        case .night: actions?.drag(.endSleepDrag(commit: false))
        case .empty, .emptyStrip, .taskRow: actions?.draw(nil)
        case .divider(let height):
            chosenStripHeight = height
            layOutRow()
            layOutDays()
        case .header: break
        }
        return true
    }
}

// MARK: - Edges
extension CalendarTimelineView {

    /// While something is held near the top or the bottom the hours scroll, and at a side the days turn.
    func startAutoscroll() {
        autoscroll?.invalidate()
        let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.scrollUnderPointer() }
        }
        RunLoop.main.add(timer, forMode: .common)
        autoscroll = timer
    }

    func stopAutoscroll() {
        autoscroll?.invalidate()
        autoscroll = nil
    }

    private func scrollUnderPointer() {
        guard let window, var press, press.isDragging, motion == nil else { return }
        let point = convert(window.mouseLocationOutsideOfEventStream, from: nil)
        if case .divider = press.what { return }
        if case .item(let item, _) = press.what, !item.isMovable { return }
        let reach: CGFloat = 26
        let top = scroll.frame.minY
        if !isOnStrip(point) || point.y > top {
            var speed: CGFloat = 0
            if point.y < top + reach { speed = -(top + reach - point.y) }
            if point.y > scroll.frame.maxY - reach { speed = point.y - (scroll.frame.maxY - reach) }
            if speed != 0 {
                scrollHours(to: scroll.contentView.bounds.minY + min(max(speed, -40), 40) * 0.35)
                follow(point)
            }
        }
        guard canTurn(press.what) else { return }
        let side = point.x < TimelineMetrics.gutter + 4 ? -1 : point.x > bounds.width - 6 ? 1 : 0
        guard side != 0 else {
            if press.sideSince != nil {
                press.sideSince = nil
                self.press = press
            }
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        guard let since = press.sideSince else {
            press.sideSince = now
            self.press = press
            return
        }
        guard now - since > 0.7 else { return }
        press.sideSince = now
        self.press = press
        turn(side, point: point)
    }

    private func canTurn(_ what: TimelinePress.What) -> Bool {
        switch what {
        case .item(_, edge: nil), .taskRow: true
        case .item, .empty, .emptyStrip, .night, .divider, .header: false
        }
    }

    /// Turns the days under the held item. The page keeps the loaded days until it is dropped.
    private func turn(_ side: Int, point: CGPoint) {
        go(to: target + side * span, animated: true)
        follow(point)
    }
}
