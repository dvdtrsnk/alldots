import Foundation

/// A space the person can move a personal event into.
public struct ShareSpace: Equatable, Hashable, Identifiable, Sendable {

    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// Why the server refused to move a personal event into a space; the event stays as it was.
public enum EventShareRefusal: CaseIterable, Equatable, Sendable {

    /// The event or the space is unknown, or the person is no member of the space.
    case notFound
    /// The person only reads the space.
    case spaceReadOnly
    /// The event is not on a calendar of an internet account.
    case notAccountCalendar
    /// The calendar of the event takes no changes.
    case readOnlyCalendar
    /// The event belongs to an invitation.
    case invitation
    /// The event has content that cannot move with it.
    case linkedContent
    /// The project is not one of the space's.
    case projectNotInSpace
}
