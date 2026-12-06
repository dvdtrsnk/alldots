import Foundation

/// Opening the screens the calendar does not show itself.
public enum CalendarOpen: Equatable, Sendable {

    case calendars
    case invitations
    /// A new item on `day`, starting at `startMinutes` of the day when it is given.
    case newItem(day: String, startMinutes: Int? = nil)
    /// The new item sheet closed, saved or cancelled.
    case newItemClosed
    case sleep(night: String)
    /// The calendar as a list from `day` (`YYYY-MM-DD`) on.
    case agenda(day: String)
}
