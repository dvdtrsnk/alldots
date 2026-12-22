import Combine
import CoreKit
import MacKit

/// The changes of the calendars page on their way to the shared model, which takes one at a time and ignores the
/// others: each waits for the one before it. A refused one holds the rest until the person has seen why.
@MainActor
final class CalendarWrites: ObservableObject {

    // MARK: - Properties
    private var waiting: [CalendarListAction] = []
    /// The lasting ids of calendars by the ones the device gave them.
    private var lasting: [String: String] = [:]

    // MARK: - Methods
    func send(_ action: CalendarListAction, to store: CalendarListStore) {
        waiting.append(action)
        next(in: store)
    }

    /// Sends what waits as far as the model takes it; call it when the model may be free again.
    func next(in store: CalendarListStore) {
        while !waiting.isEmpty, !store.currentState.busy, !store.currentState.problem {
            store.write(waiting.removeFirst().replacing(lasting))
        }
    }

    /// The calendar `old` is called `new` from now on, in what waits too.
    func replaced(_ old: String, with new: String) {
        if old != new { lasting[old] = new }
    }

    /// Sends the rest when the page has gone; what waits behind a refused change is dropped.
    func finish(in store: CalendarListStore) {
        guard !waiting.isEmpty else { return }
        Task {
            for _ in 0..<200 where !waiting.isEmpty {
                next(in: store)
                try? await Task.sleep(for: .milliseconds(50))
            }
        }
    }
}

// MARK: - Ids
private extension CalendarListAction {

    func replacing(_ ids: [String: String]) -> CalendarListAction {
        switch self {
        case .change(let change): .change(change.replacing(ids))
        case .requestDelete(let id): .requestDelete(calendarId: ids[id] ?? id)
        default: self
        }
    }
}

private extension CalendarListChange {

    func replacing(_ ids: [String: String]) -> CalendarListChange {
        switch self {
        case .toggleHidden(let id): .toggleHidden(calendarId: ids[id] ?? id)
        case .rename(let id, let name): .rename(calendarId: ids[id] ?? id, name: name)
        case .setColor(let id, let color): .setColor(calendarId: ids[id] ?? id, color: color)
        case .setNotify(let id, let notify): .setNotify(calendarId: ids[id] ?? id, notify: notify)
        case .useRemoteColor(let id): .useRemoteColor(calendarId: ids[id] ?? id)
        }
    }
}
