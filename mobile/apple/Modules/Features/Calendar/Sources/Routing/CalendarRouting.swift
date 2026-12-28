import CoreKit
import Foundation

/// Navigation the Calendar feature requests. The app implements it on its own navigation stacks and sheets.
@MainActor
public protocol CalendarRouting: AnyObject {

    // MARK: - Details
    /// Opens the details ("Podrobnosti") of an event or a task on `day` (`YYYY-MM-DD`). `itemId` is the id of a
    /// stored item or an occurrence id of a series (`<seriesId>@<day>`). `space` is the shared space the item belongs
    /// to, nil for the person's own.
    func showDetails(itemId: String, kind: CalendarItemKind, day: String, space: String?)

    // MARK: - Sheets
    /// Opens the calendars sheet: which calendars show, their colours and notifications.
    func showCalendars()

    /// Opens the invitations sheet.
    func showInvitations()

    /// Opens the new item sheet for `day` (`YYYY-MM-DD`), starting at `startMinutes` of the day when it is given.
    /// `onClose` runs once the sheet has closed, cancelled or saved.
    func showNewItem(day: String, startMinutes: Int?, onClose: @escaping @MainActor () -> Void)

    // MARK: - Sleep
    /// Opens the sleep of the evening `night` (`YYYY-MM-DD`) on its own sheet.
    func showSleepNight(night: String)

    /// Opens the sleep plans sheet.
    func showSleepPlan()

    // MARK: - Agenda
    /// Shows the calendar as a list from `day` (`YYYY-MM-DD`) on; `searching` puts the cursor in its search.
    func showAgenda(from day: String, searching: Bool)
}

// MARK: - Preview router
@MainActor
final class PreviewCalendarRouter: CalendarRouting {

    // MARK: - Methods
    func showDetails(itemId: String, kind: CalendarItemKind, day: String, space: String?) {}

    func showCalendars() {}

    func showInvitations() {}

    func showNewItem(day: String, startMinutes: Int?, onClose: @escaping @MainActor () -> Void) {}

    func showSleepNight(night: String) {}

    func showSleepPlan() {}

    func showAgenda(from day: String, searching: Bool) {}
}
