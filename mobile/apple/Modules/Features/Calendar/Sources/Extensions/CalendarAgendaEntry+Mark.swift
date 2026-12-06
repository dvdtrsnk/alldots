import CoreKit
import Foundation

// MARK: - Mark
extension CalendarAgendaEntry {

    /// The symbol before the title: a calendar for an event; for a task a filled ring once done, a dashed ring when it
    /// was missed, as in the calendar and the task's details, else an empty ring.
    var symbolName: String {
        switch kind {
        case .event: "calendar"
        case .task where done: "smallcircle.filled.circle"
        case .task where missed: "circle.dashed"
        case .task: "circle"
        }
    }

    /// `nesplněno`, for an occurrence of a repeating task that was not done on its day.
    var missedDescription: String? {
        kind == .task && missed ? String(localized: "calendar.task.missed", bundle: .module) : nil
    }
}
