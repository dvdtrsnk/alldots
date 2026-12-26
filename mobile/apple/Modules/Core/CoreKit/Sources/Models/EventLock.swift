/// Why the calendar of an event of a shared project decides about it: only a person whose own calendar lets them change
/// it may change what the calendar holds of it, and trash or restore it.
public enum EventLock: CaseIterable, Equatable, Sendable {

    case organizedByOthers
    case readOnlyCalendar
    case guestsInvited
}

/// A change the server refuses because something other than the person's role in the project keeps the item as it is.
public enum LockRefusal: CaseIterable, Equatable, Sendable {

    case eventLocked
    /// The item is a copy of a health record, or a file or subpage of one.
    case recordLocked
}
