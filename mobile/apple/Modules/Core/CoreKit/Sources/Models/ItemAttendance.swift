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

/// One attendee of a meeting; `isSelf` is the person, `personId` the People item that has their address.
/// `removalAddress` is what the attendee is removed by, `nil` when they cannot be.
public struct AttendanceAttendee: Equatable, Sendable {

    public let name: String?
    public let address: String?
    public let status: AttendeeStatus
    public let isSelf: Bool
    public let personId: String?
    public let removalAddress: String?

    public init(
        name: String?,
        address: String?,
        status: AttendeeStatus,
        isSelf: Bool = false,
        personId: String? = nil,
        removalAddress: String? = nil
    ) {
        self.name = name
        self.address = address
        self.status = status
        self.isSelf = isSelf
        self.personId = personId
        self.removalAddress = removalAddress
    }
}

/// Who an event invites and how each answered. `attendees` are in the provider's order and never hold the organizer;
/// the person's own attendee already shows an answer being sent, and invitees being added or removed already show so.
/// `canRespond` shows the answer bar, which marks `answer`. A `recurring` event asks whether an answer is for this
/// event only or for all events, and `changeAsksOccurrence` the same before invitees are added or removed.
/// `canInvite` offers adding invitees and `canRemove` removing them. `invitesByMail` is an event outside an account
/// calendar, which invites People from one of the person's mailboxes.
public struct ItemAttendance: Equatable, Sendable {

    public let organizer: AttendanceOrganizer?
    public let attendees: [AttendanceAttendee]
    public let canRespond: Bool
    public let recurring: Bool
    public let answer: AttendanceReply?
    public let canInvite: Bool
    public let canRemove: Bool
    public let invitesByMail: Bool
    public let changeAsksOccurrence: Bool

    public init(
        organizer: AttendanceOrganizer?,
        attendees: [AttendanceAttendee],
        canRespond: Bool = false,
        recurring: Bool = false,
        answer: AttendanceReply? = nil,
        canInvite: Bool = false,
        canRemove: Bool = false,
        invitesByMail: Bool = false,
        changeAsksOccurrence: Bool = false
    ) {
        self.organizer = organizer
        self.attendees = attendees
        self.canRespond = canRespond
        self.recurring = recurring
        self.answer = answer
        self.canInvite = canInvite
        self.canRemove = canRemove
        self.invitesByMail = invitesByMail
        self.changeAsksOccurrence = changeAsksOccurrence
    }
}

/// Someone the person picked to invite: `address` is invited, `personId` is the People item that has it, if any.
public struct Invitee: Equatable, Sendable {

    public let address: String
    public let name: String?
    public let personId: String?

    public init(address: String, name: String?, personId: String?) {
        self.address = address
        self.name = name
        self.personId = personId
    }
}
