import Foundation

/// Accessibility identifiers of the Calendar feature's screens. Each value is what a UI test finds the element by.
enum CalendarIdentifiers {

    static let screen = "calendar.screen"
    static let today = "calendar.today"
    static let calendars = "calendar.calendars"
    static let invitations = "calendar.invitations"
    static let invitationsBadge = "calendar.invitationsBadge"
    static let newItem = "calendar.newItem"
    static let back = "calendar.back"
    static let timeline = "calendar.timeline"
    static let allDayRow = "calendar.allDayRow"
    static let monthGrid = "calendar.monthGrid"
    static let yearGrid = "calendar.yearGrid"
    static let menu = "calendar.menu"
    /// Delete in the menu of the selected item.
    static let menuDelete = "calendar.menu.delete"
    static let clipboard = "calendar.clipboard"
    static let agenda = "calendar.agenda"
    static let agendaList = "calendar.agenda.list"
    /// Followed by the key of the entry: its id, or `<spaceId>:<id>` for an entry of a space,
    /// e.g. `calendar.agenda.entry.e1`.
    static let agendaEntryPrefix = "calendar.agenda.entry."
    static let agendaMore = "calendar.agenda.more"
    /// The notice that shared spaces were left out of the calendar or the list because they could not be read.
    static let spacesNotice = "calendar.spacesNotice"

    /// A day of the week strip, the month grid or the year grid.
    static func day(_ date: String) -> String { "calendar.day.\(date)" }

    /// An item of the day or the month, by its id.
    static func item(_ id: String) -> String { "calendar.item.\(id)" }
}
