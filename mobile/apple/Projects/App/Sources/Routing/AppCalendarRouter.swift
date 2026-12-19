import CalendarFeature
import CoreKit

/// Routes of the Calendar feature: its sheets and the sleep sheets over the Calendar tab's stack.
@MainActor
final class AppCalendarRouter {

    // MARK: - Dependencies
    private let context: NavigationContext

    // MARK: - Properties
    /// What the calendar asked to happen once the new item sheet it opened has closed.
    private var newItemClosed: (@MainActor () -> Void)?

    // MARK: - Init
    init(context: NavigationContext) {
        self.context = context
    }
}

// MARK: - Methods
extension AppCalendarRouter {

    /// The new item sheet closed, cancelled or saved: what the calendar asked for then happens, once.
    func newItemSheetClosed() {
        let closed = newItemClosed
        newItemClosed = nil
        closed?()
    }
}

// MARK: - Protocol conformance
extension AppCalendarRouter: CalendarRouting {

    /// Opens Podrobnosti for an event or a task; the other kinds of the calendar (birthdays, holidays, sleep) have
    /// no details sheet.
    func showDetails(itemId: String, kind: CalendarItemKind, day: String, space: String?) {
        switch kind {
        case .event: context.showDetails(kind: .event, id: itemId, from: .calendar, space: space)
        case .task: context.showDetails(kind: .task, id: itemId, from: .calendar, space: space)
        case .birthday, .holiday, .sleep, .trace: break
        }
    }

    func showCalendars() {
        context.presentSheet(.calendars, from: .calendar)
    }

    func showInvitations() {
        context.presentSheet(.invitations, from: .calendar)
    }

    func showNewItem(day: String, startMinutes: Int?, onClose: @escaping @MainActor () -> Void) {
        newItemClosed?()
        newItemClosed = onClose
        context.presentSheet(.newItem(day: day, startMinutes: startMinutes), from: .calendar)
    }

    func showSleepNight(night: String) {
        context.presentSheet(.sleepNight(night: night), from: .calendar)
    }

    func showSleepPlan() {
        context.presentSheet(.sleepPlan(night: nil), from: .calendar)
    }

    func showAgenda(from day: String, searching: Bool) {
        context.push(.calendarAgenda(day: day, searching: searching), in: .calendar)
    }
}
