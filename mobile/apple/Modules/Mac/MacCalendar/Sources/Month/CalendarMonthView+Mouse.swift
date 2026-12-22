import AppKit
import CoreKit
import MacKit

/// What the pointer holds in the month.
struct MonthPress {

    enum What {

        case item(CalendarItem, edge: CalendarEdge?)
        case empty
    }

    let what: What
    let start: CGPoint
    let day: CalDay
    /// How many days into the item it was taken.
    var grabbedDays = 0
    var isDragging = false
    var isCopying = false
}

// MARK: - Places
extension CalendarMonthView {

    private func day(at point: CGPoint) -> CalDay {
        let inside = convert(point, to: document)
        let row = Int((inside.y / max(rowHeight, 1)).rounded(.down))
        let column = min(max(Int(inside.x / max(bounds.width, 1) * 7), 0), 6)
        return origin + row * 7 + column
    }

    private func hit(at point: CGPoint) -> CalendarMonthWeekView.Hit? {
        guard scroll.frame.contains(point), let week = weeks[day(at: point).monday] else { return nil }
        return week.hit(at: convert(point, to: week))
    }

    override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }

    override var acceptsFirstResponder: Bool { true }

    override func scrollWheel(with event: NSEvent) { scroll.scrollWheel(with: event) }
}

// MARK: - Press
extension CalendarMonthView {

    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        press = nil
        let point = convert(event.locationInWindow, from: nil)
        guard let hit = hit(at: point) else { return }
        let day = day(at: point)
        switch hit {
        case .check(let item): actions?.toggle(taskId: item.id, inEventId: nil)
        case .number: actions?.openDay(day)
        case .more: actions?.list(day)
        case .bar(let bar, let edge):
            var press = MonthPress(what: .item(bar.item, edge: edge), start: point, day: day)
            press.grabbedDays = day - (bar.item.firstDay ?? day)
            self.press = press
        case .empty:
            if event.clickCount == 2 {
                actions?.create(on: day)
            } else {
                actions?.select(nil, on: day, opens: false)
                press = MonthPress(what: .empty, start: point, day: day)
            }
        }
    }

    override func mouseDragged(with event: NSEvent) {
        guard var press else { return }
        let point = convert(event.locationInWindow, from: nil)
        if !press.isDragging {
            guard hypot(point.x - press.start.x, point.y - press.start.y) > 3 else { return }
            if case .item(let item, let edge) = press.what {
                // The trace of a past day stays on its day.
                guard item.isMovable, item.kind != .trace else {
                    self.press = nil
                    return
                }
                press.isCopying = event.modifierFlags.contains(.option) && edge == nil
            }
            press.isDragging = true
            self.press = press
        }
        // Beside the calendar an item is not moved in time any more, it is on its way to Semp.
        if case .item(let item, edge: nil) = press.what, let target = item.sempTarget, isBeside(point) {
            _ = cancelDrag()
            return beginSempDrag(target, event: event)
        }
        follow(point)
    }

    private func isBeside(_ point: CGPoint) -> Bool { point.x < bounds.minX - 12 || point.x > bounds.maxX + 12 }

    private func follow(_ point: CGPoint) {
        guard let press else { return }
        autoscroll(at: point)
        let day = day(at: point)
        switch press.what {
        case .item(let item, let edge):
            if let edge {
                actions?.drag(.dragEdge(itemId: item.id, edge: edge, day: day.key, rawMinutes: nil))
            } else {
                actions?.drag(.dragToDay(itemId: item.id, day: (day + -press.grabbedDays).key, rawStart: nil))
            }
        case .empty:
            actions?.draw(CalendarDraft(
                day: min(day, press.day), endDay: max(day, press.day), allDay: true, hasTimes: false
            ))
        }
    }

    /// Near the top or the bottom the weeks scroll under what is held.
    private func autoscroll(at point: CGPoint) {
        guard motion == nil else { return }
        let reach: CGFloat = 18
        if point.y < scroll.frame.minY + reach {
            go(toWeek: topWeek + -7, animated: true)
        } else if point.y > scroll.frame.maxY - reach {
            go(toWeek: topWeek + 7, animated: true)
        }
    }

    override func mouseUp(with event: NSEvent) {
        defer { press = nil }
        guard let press else { return }
        switch press.what {
        case .item(let item, _):
            guard press.isDragging else {
                actions?.select(item, on: press.day, opens: true)
                return
            }
            actions?.endDrag(commit: !press.isCopying)
            tellMonth()
            guard press.isCopying, let drag = input.drag, let day = CalDay(key: drag.date) else { return }
            actions?.copy(item, to: day, minutes: nil, allDay: item.allDay)
        case .empty:
            if press.isDragging {
                tellMonth()
                actions?.openDraft()
            }
        }
    }

    /// Escape while something is held: it goes back to where it was.
    func cancelDrag() -> Bool {
        guard let press, press.isDragging else { return false }
        self.press = nil
        switch press.what {
        case .item: actions?.endDrag(commit: false)
        case .empty: actions?.draw(nil)
        }
        return true
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        window?.makeFirstResponder(self)
        let point = convert(event.locationInWindow, from: nil)
        let day = day(at: point)
        switch hit(at: point) {
        case .bar(let bar, _):
            actions?.select(bar.item, on: day, opens: false)
            return actions?.menu(for: .item(bar.item, day: day))
        case .check(let item):
            actions?.select(item, on: day, opens: false)
            return actions?.menu(for: .item(item, day: day))
        case .number, .more, .empty: return actions?.menu(for: .empty(day: day, minutes: nil))
        case nil: return nil
        }
    }
}

// MARK: - Pointer
extension CalendarMonthView {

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
        let hit = hit(at: convert(event.locationInWindow, from: nil))
        let words: String? = switch hit {
        case .bar(let bar, _): bar.item.spoken
        case .check(let item): item.spoken
        default: nil
        }
        if toolTip != words { toolTip = words }
        if case .bar(_, edge: .some) = hit { NSCursor.resizeLeftRight.set() } else { NSCursor.arrow.set() }
    }
}
