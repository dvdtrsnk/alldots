import AppKit
import CoreKit

/// A new event that is being drawn or filled in and does not exist yet.
struct CalendarDraft: Equatable {

    /// The identifier the drawn block has; no stored item has it.
    static let itemId = "calendar.draft"

    var day: CalDay
    var endDay: CalDay
    var allDay = false
    var start = 0
    var end = 60
    /// Whether the times were chosen; an event drawn over whole days has none.
    var hasTimes = true
    var title = ""
    /// `#RRGGBB` of the calendar it would go to; empty until one is known.
    var color = ""
}

// MARK: - Drawn
extension CalendarDraft {

    /// The draft as an item, so that it is drawn as one.
    var item: CalendarItem {
        CalendarItem(
            id: Self.itemId,
            kind: .event,
            title: title.isEmpty ? String(localized: "calendar.newEvent", bundle: .module) : title,
            color: color,
            date: day.key,
            endDate: endDay > day ? endDay.key : nil,
            allDay: allDay,
            startMinutes: allDay ? nil : start,
            endMinutes: allDay ? nil : end,
            hasEnd: true,
            editable: false,
            timeFrom: allDay ? nil : start,
            timeTo: allDay ? nil : end
        )
    }
}

/// The place of the pointer a menu was asked for.
enum CalendarMenuTarget: Equatable {

    case item(CalendarItem, day: CalDay)
    case empty(day: CalDay, minutes: Int?)
}

/// What the Edit menu does with the selected item.
enum CalendarEditCommand {

    case cut, copy, paste, delete
}

/// What the grids of the calendar ask of the page: they draw and follow the pointer, and the page decides and talks to
/// the shared layer.
@MainActor
protocol CalendarGridActions: AnyObject {

    // MARK: - Content
    func state(of day: CalDay) -> CalendarDayState?
    func item(withId id: String) -> CalendarItem?

    // MARK: - Moving around
    /// The grid now shows the days from `day` on, or is on its way there.
    func arrived(at day: CalDay)
    func openDay(_ day: CalDay)
    func setHourHeight(_ height: CGFloat)
    /// The all-day row was given a height of its own, or its usual one back.
    func allDayRowChanged(isExpanded: Bool)

    // MARK: - Items
    /// An item was clicked, or nothing. `opens` when the click also shows its details.
    func select(_ item: CalendarItem?, on day: CalDay, opens: Bool)
    func toggle(taskId: String, inEventId: String?)
    func openTask(id: String, on day: CalDay)
    func openSleep(night: String)
    func menu(for target: CalendarMenuTarget) -> NSMenu?

    /// A command of the Edit menu while the grid has the keyboard, and whether there is something it can act on.
    func edit(_ command: CalendarEditCommand)
    func canEdit(_ command: CalendarEditCommand) -> Bool

    // MARK: - Dragging
    func drag(_ gesture: CalendarGesture)
    func endDrag(commit: Bool)
    /// Makes a copy of the item where it was dropped; without `minutes` with its own times or, `allDay`, without any.
    func copy(_ item: CalendarItem, to day: CalDay, minutes: Int?, allDay: Bool)

    // MARK: - New event
    func draw(_ draft: CalendarDraft?)
    /// Opens the form of a new event on `day`, which begins at the next full hour.
    func create(on day: CalDay)
    /// The draft is drawn: its form opens beside it.
    func openDraft()

    // MARK: - Popover
    /// Shows every item of a day whose cell has no room for them.
    func list(_ day: CalDay)
    /// Where the opened item or the draft lies in the grid, for what stands beside it; nil once it is out of sight.
    func place(anchor: CGRect?)
}
