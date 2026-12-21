import Combine
import CoreKit
import Foundation
import MacKit

/// The form of a new event or task while it is filled in. The page keeps it, so that a popover that is closed by a
/// click beside it still creates what was typed.
@MainActor
final class CalendarNewItem: ObservableObject, Identifiable {

    // MARK: - Types
    typealias Store = ScreenStore<NewItemState, NewItemAction, NewItemEffect>

    // MARK: - Properties
    let store: Store
    nonisolated var id: ObjectIdentifier { ObjectIdentifier(self) }

    // MARK: - Published Properties
    @Published var kind = NewItemKind.event
    @Published var title = ""
    @Published var place = ""
    @Published var notes = ""
    @Published var url = ""
    @Published var calendarId = ""
    @Published var alertMinutes: Int?
    @Published var travelMinutes: Int?
    @Published var repeatRule = NewItemRepeat.never
    /// The last day of the repeat, nil without an end.
    @Published var repeatEnd: String?
    @Published var isFlagged = false
    @Published private(set) var isSent = false

    // MARK: - Constants
    /// An event repeats at most monthly; the server has no yearly rule for it.
    static let eventRepeats: [NewItemRepeat] = [.never, .daily, .weekdays, .weekly, .monthly]

    // MARK: - Init
    init(model: any NewItemScreenModel) {
        store = Store(model)
    }

    // MARK: - Methods
    var hasTitle: Bool { !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// The calendar the event goes to: the chosen one, else the default.
    var calendar: NewItemCalendar? {
        let calendars = store.state.calendars
        return calendars.first { $0.id == calendarId } ?? calendars.first(where: \.isDefault) ?? calendars.first
    }

    func edited() {
        if kind == .event, !Self.eventRepeats.contains(repeatRule) { repeatRule = .never }
        store.send(.edited)
    }

    /// Hands the form over with the times of `draft`.
    func submit(_ draft: CalendarDraft) {
        guard hasTitle, store.state.phase != .saving else { return }
        isSent = true
        let isEvent = kind == .event
        // An end at midnight belongs to the day it closes, as the shared layer writes it.
        store.send(.create(NewItemDraft(
            kind: kind,
            title: title.trimmingCharacters(in: .whitespacesAndNewlines),
            day: draft.day.key,
            timed: !draft.allDay,
            startMinutes: draft.start,
            hasEnd: isEvent && !draft.allDay,
            endMinutes: draft.end,
            place: isEvent ? place : "",
            calendarId: isEvent ? calendarId : "",
            endDay: isEvent && draft.endDay > draft.day ? draft.endDay.key : "",
            notes: notes,
            url: isEvent ? url : "",
            alertMinutes: isEvent ? alertMinutes : nil,
            travelMinutes: isEvent && !draft.allDay ? travelMinutes : nil,
            repeatRule: repeatRule,
            flagged: !isEvent && isFlagged,
            repeatEnd: isEvent && repeatRule != .never ? repeatEnd ?? "" : ""
        )))
    }

    static func name(of rule: NewItemRepeat) -> String {
        switch rule {
        case .never: String(localized: "newItem.repeat.never", bundle: .module)
        case .daily: String(localized: "newItem.repeat.daily", bundle: .module)
        case .weekdays: String(localized: "newItem.repeat.weekdays", bundle: .module)
        case .weekly: String(localized: "newItem.repeat.weekly", bundle: .module)
        case .monthly: String(localized: "newItem.repeat.monthly", bundle: .module)
        case .yearly: String(localized: "newItem.repeat.yearly", bundle: .module)
        }
    }
}

// MARK: - Draft times
extension CalendarDraft {

    private static var full: Int { CalendarFormats.minutesPerDay }

    /// Moves the start and keeps the length, so the end follows, over midnight too.
    mutating func moveStart(to newDay: CalDay, _ minutes: Int) {
        let length = max((endDay - day) * Self.full + end - start, 15)
        let days = endDay - day
        day = newDay
        guard !allDay else {
            endDay = newDay + days
            return
        }
        start = minutes
        setEnd(after: minutes + length)
    }

    /// Moves the end; one that is not after the start comes a quarter of an hour after it.
    mutating func moveEnd(to newDay: CalDay, _ minutes: Int) {
        guard !allDay else {
            endDay = max(newDay, day)
            return
        }
        setEnd(after: max((newDay - day) * Self.full + minutes, start + 15))
    }

    /// Sets the end `minutes` after the midnight the first day begins with.
    private mutating func setEnd(after minutes: Int) {
        let days = (minutes - 1) / Self.full
        endDay = day + days
        end = minutes - days * Self.full
    }

    mutating func setAllDay(_ isAllDay: Bool) {
        guard isAllDay != allDay else { return }
        allDay = isAllDay
        guard !isAllDay, end <= start, endDay == day else { return }
        setEnd(after: start + 60)
    }
}
