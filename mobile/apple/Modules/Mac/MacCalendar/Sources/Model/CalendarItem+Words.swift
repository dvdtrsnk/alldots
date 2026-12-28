import CoreKit
import Foundation

// MARK: - Kind
extension CalendarItem {

    /// An item that can be put elsewhere. The trace of a past day stays on its day; only its time can change.
    var isMovable: Bool { editable }

    var isTask: Bool { kind == .task }

    /// A task with a check mark that can be changed; a trace only tells what happened.
    var canToggle: Bool { kind == .task && editable }

    /// Done, or one the person decided not to do.
    var isClosed: Bool { done || skipped }

    /// Only a mark of a day that is over: the trace of a carried-over task or a missed one.
    var isGhost: Bool { kind == .trace || missed }

    /// Whether the item has details that can be opened and changed.
    var hasDetails: Bool { kind == .event || kind == .task }

    var firstDay: CalDay? { CalDay(key: date) }

    /// The last day the item is on.
    var lastDay: CalDay? { endDate.flatMap(CalDay.init(key:)) ?? firstDay }

    /// The minutes of its day the item is drawn over. Its own end goes before the one the server works out, which stays
    /// the old one while a move of the event waits in the queue of the device.
    var drawnRange: ClosedRange<Int>? {
        guard let startMinutes else { return nil }
        let own = hasEnd && endDate == nil ? timeTo : nil
        return startMinutes...max(own ?? endMinutes ?? startMinutes, startMinutes)
    }

    /// The title on one line.
    var shownTitle: String {
        let line = title.split(whereSeparator: \.isNewline).joined(separator: " ")
        return line.isEmpty ? String(localized: "calendar.untitled", bundle: .module) : line
    }

    /// The object Semp takes, for an item that is one.
    @MainActor var sempTarget: SempTarget? {
        switch kind {
        case .task: SempTarget(kind: .task, title: shownTitle, meta: timeText, itemId: id, spaceId: spaceId)
        case .event: SempTarget(kind: .event, title: shownTitle, meta: timeText, itemId: id, spaceId: spaceId)
        case .birthday, .holiday, .sleep, .trace: nil
        }
    }
}

// MARK: - Words
extension CalendarItem {

    /// `10:00–11:30`, the item's own times whichever of its days it is drawn on; only the start without an end.
    @MainActor var timeText: String? {
        guard !allDay, let start = timeFrom ?? startMinutes else { return nil }
        guard let end = timeTo, hasEnd || endDate != nil else { return CalendarFormats.clock(start) }
        return CalendarFormats.range(start, end)
    }

    /// What the state of the item adds to its title: that it was carried over, missed or done elsewhere.
    @MainActor var note: String? {
        if let traceNoteText { return traceNoteText }
        if missed { return String(localized: "calendar.task.missed", bundle: .module) }
        if let hostEventTitle, !done { return Self.words("calendar.hostedFrom", hostEventTitle) }
        return carriedFrom.map { Self.words("calendar.carriedFrom", Self.dayName($0)) }
    }

    /// Whether the note is a warning and not only a remark.
    var noteWarns: Bool { trace == nil && (missed || (hostEventTitle != nil && !done)) }

    @MainActor private var traceNoteText: String? {
        switch trace {
        case nil: nil
        case .carried: String(localized: "calendar.trace.carried", bundle: .module)
        case .missed: String(localized: "calendar.trace.missed", bundle: .module)
        case .done: Self.words("calendar.trace.done", Self.dayName(traceNote))
        case .wontDoOn: Self.words("calendar.trace.wontDo", Self.dayName(traceNote))
        case .movedToEvent: Self.words("calendar.trace.movedToEvent", traceNote ?? "")
        }
    }

    /// What VoiceOver and the tooltip say.
    @MainActor var spoken: String {
        [shownTitle, allDay ? String(localized: "calendar.allDay", bundle: .module) : timeText, place, note]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
    }

    @MainActor
    static func dayName(_ key: String?) -> String {
        key.flatMap(CalDay.init(key:)).map(CalendarFormats.shortDay) ?? ""
    }

    static func words(_ key: String.LocalizationValue, _ argument: String) -> String {
        String(format: String(localized: key, bundle: .module), locale: .current, argument)
    }
}

// MARK: - Rights
extension CalendarItem {

    /// The person can only read the project of this event, so the ring of a task in it takes no click. A calendar lock
    /// makes an event read only for an editor too, who still closes the task there.
    var onlyReads: Bool { spaceId != nil && !editable && calendarLock == nil }
}

// MARK: - Task in an event
extension CalendarEventTask {

    var isDone: Bool { state == .done }

    /// Its state is changed where it was finished, so the check mark here is locked.
    var isLocked: Bool { state == .doneElsewhere }

    @MainActor var stateNote: String? {
        switch state {
        case .open, .done: return nil
        case .missed: return String(localized: "calendar.task.missed", bundle: .module)
        case .moved: return CalendarItem.words("calendar.task.moved", note ?? "")
        case .doneElsewhere:
            // The server gives the name of the other event, or the day the task was completed on.
            guard let note, let day = CalDay(key: note) else {
                return CalendarItem.words("calendar.task.doneIn", note ?? "")
            }
            return CalendarItem.words("calendar.task.doneOn", CalendarFormats.shortDay(day))
        }
    }
}
