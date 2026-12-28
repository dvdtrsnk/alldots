import CoreKit
import Foundation

// MARK: - Copy
extension CalendarItem {

    /// What a trace says about the chain of a carried-over task on its day.
    @MainActor var traceDescription: String? {
        guard let trace else { return nil }
        switch trace {
        case .carried: return String(localized: "calendar.trace.carried", bundle: .module)
        case .missed: return String(localized: "calendar.trace.missed", bundle: .module)
        case .done:
            return String(
                format: String(localized: "calendar.trace.done", bundle: .module),
                locale: .current,
                dayName(traceNote)
            )
        case .wontDoOn:
            return String(
                format: String(localized: "calendar.trace.wontDo", bundle: .module),
                locale: .current,
                dayName(traceNote)
            )
        case .movedToEvent:
            return String(
                format: String(localized: "calendar.trace.movedToEvent", bundle: .module),
                locale: .current,
                traceNote ?? ""
            )
        }
    }

    /// `přesunuto z čt 15. 10.`, for a task that was carried to this day. A missed task stays on its own day.
    @MainActor var carriedDescription: String? {
        guard !missed else { return nil }
        return carriedFrom.map {
            String(format: String(localized: "calendar.carriedFrom", bundle: .module), locale: .current, dayName($0))
        }
    }

    /// `nesplněno`, for an occurrence of a repeating task that was not done on its day.
    var missedDescription: String? {
        missed ? String(localized: "calendar.task.missed", bundle: .module) : nil
    }

    /// `z Schůzka s klientem · nesplněno`, for a task that was put into an event that ended without it being done.
    @MainActor var hostedDescription: String? {
        guard let hostEventTitle, !done else { return nil }
        return String(
            format: String(localized: "calendar.hostedFrom", bundle: .module),
            locale: .current,
            hostEventTitle
        )
    }

    /// Done, or one the person decided not to do: a task that is no longer open.
    var isClosed: Bool { done || skipped }

    /// The label of the checkbox in front of a task.
    var toggleLabel: String {
        let key = isClosed ? "calendar.toggle.open" : "calendar.toggle.done"
        return String(
            format: String(localized: String.LocalizationValue(key), bundle: .module),
            locale: .current,
            title
        )
    }

    @MainActor
    private func dayName(_ day: String?) -> String {
        day.map(CalendarDates.shortDate) ?? ""
    }
}

// MARK: - Task in an event
extension CalendarEventTask {

    /// The label of the checkbox in front of the task.
    var toggleLabel: String {
        let key = isDone ? "calendar.toggle.open" : "calendar.toggle.done"
        return String(
            format: String(localized: String.LocalizationValue(key), bundle: .module),
            locale: .current,
            title
        )
    }

    /// What the state of the task says next to it, or nil for an open or a done task.
    @MainActor var stateNote: String? {
        switch state {
        case .open, .done: nil
        case .missed: String(localized: "calendar.task.missed", bundle: .module)
        case .moved:
            String(
                format: String(localized: "calendar.task.moved", bundle: .module),
                locale: .current,
                note ?? ""
            )
        case .doneElsewhere: doneElsewhereNote
        }
    }

    @MainActor private var doneElsewhereNote: String {
        // The server gives the name of the other event, or the day a task was completed on.
        if let note, CalendarDates.date(note) != nil {
            return String(
                format: String(localized: "calendar.task.doneOn", bundle: .module),
                locale: .current,
                CalendarDates.shortDate(note)
            )
        }
        return String(format: String(localized: "calendar.task.doneIn", bundle: .module), locale: .current, note ?? "")
    }

    /// Done in this event: a task completed elsewhere, on its own row or in another event, was not done here.
    var isDone: Bool { state == .done }

    /// Done or given up somewhere else: its state is changed there, so its checkbox here is locked.
    var isLocked: Bool { state == .doneElsewhere }

    /// Whether the note says the task was not done in this event: missed there, or done somewhere else.
    var isNotDoneHere: Bool { state == .missed || state == .doneElsewhere }
}
