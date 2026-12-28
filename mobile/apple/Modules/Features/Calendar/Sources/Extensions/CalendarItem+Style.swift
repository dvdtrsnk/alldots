import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Style
extension CalendarItem {

    /// The colour of the item's calendar, or the app's accent for an item without one, such as the new event a long
    /// press holds. The accent is the fixed colour, not `Color.accentColor`: that one follows the view's tint, which
    /// the system dims to near black while a sheet is presented over the day.
    var tint: Color {
        Color(hex: color) ?? Self.fallbackTint
    }

    static let fallbackTint = Theme.Colors.appAccent

    /// Whether the item is a task, which has a checkbox instead of a time block's bar.
    var isTask: Bool { kind == .task }

    /// Whether a person can tick the item off: a task that is not a read-only trace.
    var canToggle: Bool { kind == .task && editable }

    /// Whether the rings of the tasks inside this event can be tapped: not in an event of a shared project that the
    /// person cannot edit, unless its calendar locks it, for an editor closes the tasks of such an event too.
    var offersTaskRings: Bool { spaceId == nil || editable || calendarLock != nil }

    /// The title as one line, as the system Calendar shows it: a line break in a stored title reads as a space.
    var displayTitle: String {
        title.split(whereSeparator: \.isNewline).joined(separator: " ")
    }

    /// The identity of the item on one day: a multi-day event is drawn on every day it spans. It follows the item's
    /// key, not its id, so an occurrence a write stores under another id stays the same view.
    var identity: String { "\(key)@\(date)" }

    /// Whether the item is only a mark of a day that is over: a trace of a carried-over task, or a missed task.
    var isGhost: Bool { kind == .trace || missed }
}

// MARK: - Description
extension CalendarItem {

    /// The start of a timed item alone, as the month shows it.
    @MainActor var startText: String? {
        startMinutes.map { CalendarDates.clock(minutes: $0) }
    }

    /// The time of a timed item, `10:00–11:30`, or just the start when it has no end of its own.
    @MainActor var timeText: String? {
        guard let startMinutes, let endMinutes else { return nil }
        if hasEnd { return CalendarDates.range(from: startMinutes, to: endMinutes) }
        return CalendarDates.clock(minutes: startMinutes)
    }
}

// MARK: - Carried
extension CalendarItem {

    /// The same item drawn on another day, alone in its column, as it is while a finger carries it there.
    func alone(on day: String) -> CalendarItem {
        CalendarItem(
            id: id, key: key, kind: kind, title: title, color: color, date: day, endDate: nil, allDay: false,
            startMinutes: startMinutes, endMinutes: endMinutes, hasEnd: hasEnd, done: done, missed: missed,
            skipped: skipped, place: place, tentative: tentative, editable: editable, column: 0, columns: 1, depth: 0,
            tasks: tasks, hostEventTitle: hostEventTitle, carriedFrom: carriedFrom, trace: trace, traceNote: traceNote,
            timeFrom: timeFrom, timeTo: timeTo, repeating: repeating
        )
    }
}
