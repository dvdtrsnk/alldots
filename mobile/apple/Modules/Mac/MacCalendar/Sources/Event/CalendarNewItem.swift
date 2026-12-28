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
    /// The project of the new item; empty for none.
    @Published private(set) var projectId = ""
    /// The picked people of a new task of a shared project; nil leaves it to the server, which takes the person.
    @Published var assignees: [String]?
    /// When the item is, as the form was handed over.
    private(set) var draft: CalendarDraft?
    private var following: AnyCancellable?
    private var losingProject: AnyCancellable?
    private var observing: Task<Void, Never>?
    private var asker: (any CalendarAsking)?
    /// The session ended: whether the item was made is no longer waited for.
    private var isAbandoned = false
    /// Whether the refusal is on screen in a sheet of its own.
    private(set) var isTelling = false
    /// Whether the item exists; the shared form stays in its saving phase then.
    private(set) var isMade = false

    // MARK: - Init
    init(model: any NewItemScreenModel) {
        store = Store(model)
        losingProject = store.$state.map(\.projects).removeDuplicates().sink { [weak self] projects in
            guard let self, !projectId.isEmpty, !projects.contains(where: { $0.id == self.projectId }) else { return }
            projectId = ""
            assignees = nil
        }
    }

    deinit { observing?.cancel() }

    // MARK: - Methods
    var hasTitle: Bool { !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var isRefused: Bool { if case .failed = store.currentState.phase { true } else { false } }

    /// Whether the item is on its way to being made.
    var isSaving: Bool { store.currentState.phase == .saving && !isMade && !isAbandoned }

    /// The calendar the event goes to: the chosen one, else the default.
    var calendar: NewItemCalendar? {
        let calendars = store.state.calendars
        return calendars.first { $0.id == calendarId } ?? calendars.first(where: \.isDefault) ?? calendars.first
    }

    /// The chosen project.
    var project: ProjectRef? { store.state.projects.first { $0.id == projectId } }

    /// The project's tenant, when it is a shared one.
    var spaceId: String? { project?.spaceId }

    /// Puts the item into the project `id`, or none. The picked people are of one tenant.
    func choose(projectId id: String) {
        let from = spaceId
        projectId = id
        if spaceId != from { assignees = nil }
    }

    /// Something was changed: an earlier refusal no longer holds, and a repeat ends no earlier than it begins.
    func edited(_ draft: CalendarDraft) {
        if let end = repeatEnd, end < draft.day.key { repeatEnd = draft.day.key }
        if kind == .event, !NewItemRepeat.choices(for: kind).contains(repeatRule) { repeatRule = .never }
        store.send(.edited)
    }

    /// Hands the form over with the times of `draft`.
    func submit(_ draft: CalendarDraft) {
        guard hasTitle, store.currentState.phase != .saving else { return }
        self.draft = draft
        let isEvent = kind == .event
        let hasEnd = isEvent && !draft.allDay
        let repeats = isEvent && repeatRule != .never
        let endDay = draft.endDay > draft.day ? draft.endDay.key : ""
        store.send(.create(NewItemDraft(
            kind: kind,
            title: title.trimmingCharacters(in: .whitespacesAndNewlines),
            day: draft.day.key,
            timed: !draft.allDay,
            startMinutes: draft.start,
            hasEnd: hasEnd,
            endMinutes: draft.end,
            place: isEvent ? place : "",
            calendarId: isEvent ? calendar?.id ?? "" : "",
            endDay: isEvent ? endDay : "",
            notes: notes,
            url: isEvent ? url : "",
            alertMinutes: isEvent ? alertMinutes : nil,
            travelMinutes: hasEnd ? travelMinutes : nil,
            repeatRule: repeatRule,
            flagged: !isEvent && isFlagged,
            repeatEnd: repeats ? repeatEnd ?? "" : "",
            projectId: project?.id ?? "",
            assignees: !isEvent && spaceId != nil ? assignees : nil
        )))
    }

    func made() { isMade = true }

    /// Follows the creation without a page, and says so when it is refused.
    func followAlone(asker: any CalendarAsking = CalendarAlerts()) {
        guard observing == nil else { return }
        self.asker = asker
        observing = Task { [store, weak self] in
            await store.observe { effect in
                switch effect {
                case .created: self?.made()
                }
            }
        }
        following = store.$state.map(\.phase).removeDuplicates().sink { [weak self] phase in
            guard case .failed(let failure) = phase, let self else { return }
            isTelling = true
            asker.tell(failure, near: nil) { [weak self] in self?.isTelling = false }
        }
    }

    /// The session ended: nothing more is told of the form.
    func abandon() {
        isAbandoned = true
        isTelling = false
        following = nil
        observing?.cancel()
        asker?.withdraw()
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

    /// The midnight that closes a day reads as the beginning of the next one.
    var shownEndDay: CalDay { !allDay && end == Self.full ? endDay + 1 : endDay }

    /// Moves the end to the day chosen in the field, which shows `shownEndDay`, at the same time.
    mutating func moveEndDay(to newDay: CalDay) { moveEnd(to: newDay, end == Self.full ? 0 : end) }

    /// Sets the end `minutes` after the midnight the first day begins with.
    private mutating func setEnd(after minutes: Int) {
        let days = (minutes - 1) / Self.full
        endDay = day + days
        end = minutes - days * Self.full
    }

    /// An event drawn over whole days has no times of its own yet: it takes the next full hour.
    mutating func setAllDay(_ isAllDay: Bool, now: Date = .now) {
        guard isAllDay != allDay else { return }
        allDay = isAllDay
        guard !isAllDay, !hasTimes else { return }
        hasTimes = true
        start = min((Calendar.current.component(.hour, from: now) + 1) * 60, Self.full - 60)
        end = start + 60
    }
}
