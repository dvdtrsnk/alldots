@preconcurrency internal import SharedSDK

// MARK: - ItemAttendance
extension ItemAttendance {

    init(_ attendance: SharedSDK.ItemAttendance) {
        self.init(
            organizer: attendance.organizer.map(AttendanceOrganizer.init),
            attendees: attendance.attendees.map {
                AttendanceAttendee($0, removalAddress: attendance.removableAddress(attendee: $0))
            },
            canRespond: attendance.canRespond,
            recurring: attendance.recurring,
            answer: attendance.answer.map(AttendanceReply.init),
            canInvite: attendance.canInvite,
            canRemove: attendance.canRemove,
            invitesByMail: attendance.invitesByMail,
            changeAsksOccurrence: attendance.changeAsksOccurrence
        )
    }
}

// MARK: - AttendanceOrganizer
extension AttendanceOrganizer {

    init(_ organizer: SharedSDK.AttendanceOrganizer) {
        self.init(name: organizer.name, address: organizer.address, isSelf: organizer.isSelf)
    }
}

// MARK: - AttendanceAttendee
extension AttendanceAttendee {

    init(_ attendee: SharedSDK.AttendanceAttendee, removalAddress: String?) {
        self.init(
            name: attendee.name,
            address: attendee.address,
            status: AttendeeStatus(attendee.status),
            isSelf: attendee.isSelf,
            personId: attendee.personId,
            removalAddress: removalAddress
        )
    }
}

// MARK: - Invitee
extension Invitee {

    init(_ invitee: SharedSDK.Invitee) {
        self.init(address: invitee.address, name: invitee.name, personId: invitee.personId)
    }

    /// The Kotlin invitee of this Swift invitee.
    var shared: SharedSDK.Invitee {
        SharedSDK.Invitee(address: address, name: name, personId: personId)
    }
}

// MARK: - AttendeeStatus
extension AttendeeStatus {

    init(_ status: SharedSDK.AttendeeStatus) {
        switch status {
        case .accepted: self = .accepted
        case .tentative: self = .tentative
        case .declined: self = .declined
        case .needsAction: self = .needsAction
        case .unknown: self = .unknown
        }
    }
}

// MARK: - AttendanceReply
extension AttendanceReply {

    init(_ reply: SharedSDK.AttendanceReply) {
        switch reply {
        case .accept: self = .accept
        case .tentative: self = .tentative
        case .decline: self = .decline
        }
    }

    /// The Kotlin reply of this Swift reply.
    var shared: SharedSDK.AttendanceReply {
        switch self {
        case .accept: .accept
        case .tentative: .tentative
        case .decline: .decline
        }
    }
}
