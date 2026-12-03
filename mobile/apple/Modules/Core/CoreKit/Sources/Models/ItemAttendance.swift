import Foundation

/// How an attendee answered a meeting; `unknown` is an answer of the provider outside the four others.
public enum AttendeeStatus: Equatable, Sendable {

    case accepted
    case tentative
    case declined
    case needsAction
    case unknown
}

/// What the person answers to a meeting from the event sheet.
public enum AttendanceReply: Equatable, Sendable, CaseIterable {

    case accept
    case tentative
    case decline
}

/// The organizer of a meeting; `name` and `address` are the provider's and either may be missing.
public struct AttendanceOrganizer: Equatable, Sendable {

    public let name: String?
    public let address: String?
    public let isSelf: Bool

    public init(name: String?, address: String?, isSelf: Bool = false) {
        self.name = name
        self.address = address
        self.isSelf = isSelf
    }
}

/// One attendee of a meeting; `isSelf` is the person.
public struct AttendanceAttendee: Equatable, Sendable {

    public let name: String?
    public let address: String?
    public let status: AttendeeStatus
    public let isSelf: Bool

    public init(name: String?, address: String?, status: AttendeeStatus, isSelf: Bool = false) {
        self.name = name
        self.address = address
        self.status = status
        self.isSelf = isSelf
    }
}

/// Who a synced event invites and how each answered. `attendees` are in the provider's order and never hold the
/// organizer; the person's own attendee already shows an answer being sent. `canRespond` shows the answer bar, which
/// marks `answer`. A `recurring` event asks whether an answer is for this event only or for all events.
public struct ItemAttendance: Equatable, Sendable {

    public let organizer: AttendanceOrganizer?
    public let attendees: [AttendanceAttendee]
    public let canRespond: Bool
    public let recurring: Bool
    public let answer: AttendanceReply?

    public init(
        organizer: AttendanceOrganizer?,
        attendees: [AttendanceAttendee],
        canRespond: Bool = false,
        recurring: Bool = false,
        answer: AttendanceReply? = nil
    ) {
        self.organizer = organizer
        self.attendees = attendees
        self.canRespond = canRespond
        self.recurring = recurring
        self.answer = answer
    }
}
