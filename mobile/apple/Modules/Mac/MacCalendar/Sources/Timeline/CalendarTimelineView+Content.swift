import AppKit
import CoreKit

// MARK: - Days
extension CalendarTimelineView {

    func content(of day: CalDay) -> TimelineDayContent {
        var content = TimelineDayContent(day: day)
        if day < input.today {
            content.passed = CalendarFormats.minutesPerDay
        } else if day == input.today {
            content.passed = input.now
        }
        if let state = actions?.state(of: day) {
            content.items = state.items.filter { !$0.allDay }
            content.sleep = state.sleepParts(dragging: input.sleepDrag)
        }
        content.selectedKey = input.selectedKey
        content.selectedNight = input.sleepDrag?.night
        if let drag = input.drag, press?.isCopying != true { content.leftId = drag.itemId }
        content.targetId = input.drag?.intoEventId
        content.carried = carried(on: day)
        return content
    }

    /// The part of the block the pointer carries, or of the new event, that falls on `day`.
    private func carried(on day: CalDay) -> TimelineDayContent.Carried? {
        if let draft = input.draft, !draft.allDay {
            return part(
                of: draft.item, from: draft.day, to: draft.endDay, minutes: (draft.start, draft.end), on: day
            )
        }
        guard let drag = input.drag, !drag.allDay, drag.intoEventId == nil, let start = drag.startMinutes,
            let end = drag.endMinutes, let first = CalDay(key: drag.date), let item = carriedItem
        else { return nil }
        let last = drag.endDate.flatMap(CalDay.init(key:)) ?? first
        return part(of: item, from: first, to: last, minutes: (start, end), on: day)
    }

    private func part(
        of item: CalendarItem, from first: CalDay, to last: CalDay, minutes: (start: Int, end: Int), on day: CalDay
    ) -> TimelineDayContent.Carried? {
        CalendarItem.range(from: first, minutes.start, to: last, minutes.end, on: day).map {
            TimelineDayContent.Carried(item: item, range: $0)
        }
    }

    /// The item of the present drag. A copy leaves the original in place, and both are drawn from it.
    var carriedItem: CalendarItem? { input.drag.flatMap { actions?.item(withId: $0.itemId) } }

    var carriedStart: Int? {
        if let draft = input.draft { return draft.allDay ? nil : draft.start }
        guard let drag = input.drag, !drag.allDay, drag.intoEventId == nil else { return nil }
        return drag.startMinutes
    }
}

// MARK: - All-day row
extension CalendarTimelineView {

    func stripContent(first: CalDay) -> TimelineStripView.Content {
        let items = (0..<span).map { offset in
            (actions?.state(of: first + offset)?.items ?? []).filter(\.allDay)
        }
        var content = TimelineStripView.Content(
            first: first, columns: span, lanes: CalendarLanes(first: first, days: items), today: input.today
        )
        content.selectedKey = input.selectedKey
        if let drag = input.drag, press?.isCopying != true { content.leftId = drag.itemId }
        content.carried = carriedBar(first: first)
        return content
    }

    private func carriedBar(first: CalDay) -> CalendarBar? {
        let run = first...(first + (span - 1))
        let shown: (item: CalendarItem, from: CalDay, to: CalDay)
        if let draft = input.draft {
            guard draft.allDay else { return nil }
            shown = (draft.item, draft.day, draft.endDay)
        } else {
            guard let drag = input.drag, drag.allDay, let from = CalDay(key: drag.date), let item = carriedItem else {
                return nil
            }
            shown = (item.onAllDayRow, from, drag.endDate.flatMap(CalDay.init(key:)) ?? from)
        }
        guard run.overlaps(shown.from...shown.to) else { return nil }
        let columns = (max(shown.from, run.lowerBound) - first)...(min(shown.to, run.upperBound) - first)
        return CalendarBar(
            item: shown.item, columns: columns, lane: 0, continuesBefore: shown.from < run.lowerBound,
            continuesAfter: shown.to > run.upperBound
        )
    }

    /// The height every all-day item of the days in view would need.
    var stripContentHeight: CGFloat {
        let shown = shownDays
        let lanes = strips.filter { first, _ in (first...(first + (span - 1))).overlaps(shown) }.map(\.value.laneCount)
        return CGFloat(max(lanes.max() ?? 0, 1)) * TimelineMetrics.barPitch + 3
    }

    /// Makes the all-day row as tall as its items, or as low as it was.
    func toggleStrip() {
        chosenStripHeight = chosenStripHeight == nil ? stripContentHeight : nil
        refresh()
        tellAnchor()
    }

    /// As tall as its items up to a limit, past which it scrolls; the person can give it more by its lower edge.
    var wantedStripHeight: CGFloat {
        let most = max(bounds.height * 0.55, TimelineMetrics.barPitch * 2)
        let limit = min(chosenStripHeight ?? TimelineMetrics.barPitch * 4.5, most)
        return min(stripContentHeight, max(limit, TimelineMetrics.barPitch + 3))
    }
}

// MARK: - Row
extension CalendarItem {

    /// The item as it looks in the all-day row, for one that has times and is carried there.
    var onAllDayRow: CalendarItem {
        guard !allDay else { return self }
        return CalendarItem(
            id: id, key: key, kind: kind, title: title, color: color, date: date, endDate: endDate, allDay: true,
            done: done, missed: missed, skipped: skipped, place: place, tentative: tentative, editable: editable,
            tasks: tasks, hostEventTitle: hostEventTitle, carriedFrom: carriedFrom, trace: trace, traceNote: traceNote,
            repeating: repeating
        )
    }
}

// MARK: - Hours
extension CalendarTimelineView {

    /// Scrolls the hours so that the present, or on other days the morning, or the selected item is well in view.
    func placeHours() {
        let room = scroll.contentView.bounds.height
        guard room > 0 else { return }
        hasPlacedHours = true
        var minutes = 8 * 60
        if let day = input.selectedDay, let key = input.selectedKey, let start = start(ofItem: key, on: day) {
            minutes = start - 30
        } else if shownDays.contains(input.today) {
            minutes = input.now - Int(room / metrics.hourHeight * 60 * 0.4)
        }
        scrollHours(to: metrics.y(minutes) - 6)
    }

    private func start(ofItem key: String, on day: CalDay) -> Int? {
        actions?.state(of: day)?.items.first { $0.key == key }?.startMinutes
    }

    func scrollHours(to offset: CGFloat) {
        let most = max(metrics.height - scroll.contentView.bounds.height, 0)
        scroll.contentView.scroll(to: CGPoint(x: 0, y: min(max(offset, 0), most)))
        scroll.reflectScrolledClipView(scroll.contentView)
    }

    /// Changes the height of an hour and keeps the time at `offset` of the visible hours where it is.
    func setHourHeight(_ height: CGFloat, keeping offset: CGFloat) {
        let limits = TimelineMetrics.hourHeights
        let clamped = min(max(height, limits.lowerBound), limits.upperBound)
        guard clamped != metrics.hourHeight else { return }
        let top = scroll.contentView.bounds.minY
        let time = (top + offset - TimelineMetrics.inset) / metrics.hourHeight
        metrics.hourHeight = clamped
        refresh()
        scrollHours(to: time * clamped + TimelineMetrics.inset - offset)
    }

    /// Brings the item into the visible hours, or into the visible part of the all-day row, as Tab and a search need.
    func reveal(_ key: String, on day: CalDay) {
        if let frame = days[day]?.frame(ofItem: key) {
            reveal(from: frame.minY, to: frame.maxY)
        } else if let frame = strips[stripStart(of: day)]?.frame(ofItem: key) {
            let hidden = max(frame.maxY + 2 - stripOffset - stripHeight, 0)
            scrollStrip(by: frame.minY < stripOffset ? stripOffset - frame.minY : -hidden)
        }
    }

    func reveal(minutes: ClosedRange<Int>) {
        reveal(from: metrics.y(minutes.lowerBound), to: metrics.y(minutes.upperBound))
    }

    private func reveal(from top: CGFloat, to bottom: CGFloat) {
        let visible = scroll.contentView.bounds
        guard top < visible.minY || bottom > visible.maxY else { return }
        scrollHours(to: top - visible.height / 3)
    }
}

// MARK: - Anchor
extension CalendarTimelineView {

    /// Tells where the selected item or the draft is, for the popover that stands beside it.
    func tellAnchor() {
        guard input.isAnchored else { return }
        actions?.place(anchor: anchor)
    }

    private var anchor: CGRect? {
        if let draft = input.draft {
            if draft.allDay {
                return stripAnchor(of: draft.day) { strip in strip.content.carried.map(strip.frame(of:)) }
            }
            guard let view = days[draft.day], let frame = view.carriedFrame else { return nil }
            return inGrid(frame, of: view)
        }
        guard let day = input.selectedDay, let key = input.selectedKey else { return nil }
        if let view = days[day], let frame = view.frame(ofItem: key) { return inGrid(frame, of: view) }
        return stripAnchor(of: day) { $0.frame(ofItem: key) }
    }

    private func stripAnchor(of day: CalDay, frame: (TimelineStripView) -> CGRect?) -> CGRect? {
        guard let strip = strips[stripStart(of: day)], let frame = frame(strip) else { return nil }
        let visible = convert(frame, from: strip).intersection(stripClip.frame)
        return visible.isEmpty ? CGRect(x: visible.midX, y: stripClip.frame.maxY, width: 1, height: 1) : visible
    }

    /// The part of a block that is in view.
    private func inGrid(_ frame: CGRect, of view: TimelineDayView) -> CGRect? {
        let room = scroll.frame.divided(atDistance: TimelineMetrics.gutter, from: .minXEdge).remainder
        let visible = convert(frame, from: view).intersection(room)
        return visible.isEmpty ? nil : visible
    }
}
