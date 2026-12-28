import AppKit
import CoreKit
import DesignSystem
import MacKit

// MARK: - Protocol conformance
extension CalendarBoard: CalendarGridActions {

    // MARK: - Content
    func state(of day: CalDay) -> CalendarDayState? { days[day] }

    func item(withId id: String) -> CalendarItem? {
        if let day = selection?.day, let item = days[day]?.items.first(where: { $0.id == id }) { return item }
        for state in state.days {
            if let item = state.items.first(where: { $0.id == id }) { return item }
        }
        return nil
    }

    // MARK: - Moving around
    func arrived(at first: CalDay) {
        switch mode {
        case .day: move(to: first)
        case .week: if !(first...(first + 6)).contains(day) { move(to: first + (day.weekday - 1)) }
        case .month: if !first.isSameMonth(as: day) { move(to: day.adding(months: monthsBetween(day, first))) }
        case .year: break
        }
    }

    private func monthsBetween(_ day: CalDay, _ other: CalDay) -> Int {
        let (mine, theirs) = (day.parts, other.parts)
        return (theirs.year - mine.year) * 12 + theirs.month - mine.month
    }

    func openDay(_ day: CalDay) {
        if mode == .day { return }
        show(.day, day: day)
    }

    func setHourHeight(_ height: CGFloat) {
        guard height != hourHeight else { return }
        hourHeight = height
        defaults.set(Double(height), forKey: Keys.hourHeight)
    }

    func allDayRowChanged(isExpanded: Bool) { isAllDayRowExpanded = isExpanded }

    // MARK: - Items
    func select(_ item: CalendarItem?, on day: CalDay, opens: Bool) {
        if !isDraftOpen { draft = nil }
        guard let item else {
            selection = nil
            isOpen = false
            pastePlace = (day, nil)
            send(.gesture(.tapBackground))
            return
        }
        let new = Selection(key: item.key, id: item.id, day: day)
        if selection != new {
            anchor = nil
            selection = new
        }
        isOpen = opens
        if mode != .year, day != self.day, mode != .month { move(to: day) }
    }

    func toggle(taskId: String, inEventId: String?) {
        let now = Date()
        let previous = lastToggle.flatMap { $0.id == taskId ? $0.time : nil }
        switch TaskMarkTapRule.tap(previous: previous, now: now) {
        case .toggle:
            lastToggle = (taskId, now)
            send(.gesture(.toggleDone(itemId: taskId, inEventId: inEventId)))
        case .skip:
            lastToggle = nil
            send(.gesture(.skipTask(itemId: taskId, inEventId: inEventId)))
        }
    }

    /// Opens a task in the tenant of the item that shows it: itself, or the event it is under.
    func openTask(id: String, on day: CalDay) {
        let shown = days[day]?.items.first { $0.id == id || $0.tasks.contains { $0.id == id } }
        open(.item(kind: .task, id: id, spaceId: shown?.spaceId), nil)
    }

    func openSleep(night: String) { open(.sleep(night: night), .peek) }

    // MARK: - Dragging
    func drag(_ gesture: CalendarGesture) {
        if isOpen { isOpen = false }
        send(.gesture(gesture))
    }

    func endDrag(commit: Bool) { send(.gesture(.endDrag(commit: commit))) }

    func copy(_ item: CalendarItem, to day: CalDay, minutes: Int?, allDay: Bool) {
        send(.edit(.copyTo(itemId: item.id, day: day.key, rawStart: minutes, allDay: allDay)))
    }

    // MARK: - New event
    func draw(_ draft: CalendarDraft?) {
        if isDraftOpen || newItem != nil { handOver() }
        if draft != nil, selection != nil { selection = nil }
        isOpen = false
        var draft = draft
        draft?.color = defaultColor
        self.draft = draft
        if draft == nil { reopenRefused() }
    }

    func openDraft() {
        guard draft != nil else { return }
        anchor = nil
        handOver()
        isDraftOpen = true
    }

    /// Shows what is on a day of the year beside its cell.
    func listInYear(_ day: CalDay) {
        listedDay = day
        move(to: day)
    }

    func create(on day: CalDay) { create(on: day, minutes: nil) }

    /// Draws an hour from the next full hour on `day`, or from `minutes`, and opens its form.
    func create(on day: CalDay?, minutes: Int?, allDay: Bool = false) {
        let day = day ?? self.day
        let next = (state.nowMinutes / 60 + 1) * 60
        let start = min(minutes ?? next, CalendarFormats.minutesPerDay - 60)
        draw(CalendarDraft(day: day, endDay: day, allDay: allDay, start: start, end: start + 60))
        reveal(day)
        openDraft()
    }

    // MARK: - Popover
    func list(_ day: CalDay) {
        closeAll()
        selection = nil
        anchor = nil
        listedDay = day
    }

    /// Writes everything anew after the region changed.
    func drawAgain() {
        [timeline, month].compactMap { $0 as NSView? }.forEach(Self.drawAgain)
        objectWillChange.send()
    }

    private static func drawAgain(_ view: NSView) {
        view.needsDisplay = true
        view.subviews.forEach(drawAgain)
    }

    func place(anchor: CGRect?) {
        if wantsReveal, let selection = selectedItem, let day = self.selection?.day {
            wantsReveal = false
            timeline?.reveal(selection.key, on: day)
        }
        guard anchor != self.anchor else { return }
        // Asked for while the grid is laid out, so the page hears of it a moment later.
        DispatchQueue.main.async { [weak self] in
            guard let self, self.anchor != anchor else { return }
            self.anchor = anchor
        }
    }
}
