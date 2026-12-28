import AppKit
import CoreKit
@testable import MacCalendar

/// Holds the days of a grid and records what the grid asks for.
@MainActor
final class SpyGridActions: CalendarGridActions {

    // MARK: - Properties
    var days: [CalDay: CalendarDayState] = [:]
    private(set) var gestures: [CalendarGesture] = []
    private(set) var drafts: [CalendarDraft?] = []
    private(set) var ends: [Bool] = []
    private(set) var copies: [String] = []
    private(set) var arrivals: [CalDay] = []
    private(set) var nights: [String] = []
    private(set) var openedDrafts = 0
    private(set) var expansions: [Bool] = []

    // MARK: - Content
    func state(of day: CalDay) -> CalendarDayState? { days[day] }

    func item(withId id: String) -> CalendarItem? {
        days.values.lazy.flatMap(\.items).first { $0.id == id }
    }

    // MARK: - Recorded
    func arrived(at day: CalDay) { arrivals.append(day) }
    func openSleep(night: String) { nights.append(night) }
    func drag(_ gesture: CalendarGesture) { gestures.append(gesture) }
    func endDrag(commit: Bool) { ends.append(commit) }
    func draw(_ draft: CalendarDraft?) { drafts.append(draft) }
    func openDraft() { openedDrafts += 1 }
    func allDayRowChanged(isExpanded: Bool) { expansions.append(isExpanded) }

    func copy(_ item: CalendarItem, to day: CalDay, minutes: Int?, allDay: Bool) {
        copies.append([item.id, day.key, minutes.map(String.init) ?? "-", "\(allDay)"].joined(separator: " "))
    }

    // MARK: - Not of interest
    func openDay(_ day: CalDay) { }
    func setHourHeight(_ height: CGFloat) { }
    func select(_ item: CalendarItem?, on day: CalDay, opens: Bool) { }
    func toggle(taskId: String, inEventId: String?) { }
    func openTask(id: String, on day: CalDay) { }
    func menu(for target: CalendarMenuTarget) -> NSMenu? { nil }
    func edit(_ command: CalendarEditCommand) { }
    func canEdit(_ command: CalendarEditCommand) -> Bool { false }
    func create(on day: CalDay) { }
    func list(_ day: CalDay) { }
    func place(anchor: CGRect?) { }
}
