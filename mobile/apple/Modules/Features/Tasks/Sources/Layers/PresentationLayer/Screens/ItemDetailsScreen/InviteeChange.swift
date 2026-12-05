import CoreKit
import Foundation

/// A change of an event's invitees the person asked for: invite the picked people (from `mailboxId` for an event
/// that invites by mail), or remove the attendee with `address`. A recurring event first asks whether the change is
/// for this event only or for all events.
enum InviteeChange: Equatable {

    case invite([Invitee], mailboxId: String?)
    case remove(address: String)

    /// The action that makes the change, for this occurrence alone when `onlyOccurrence`.
    func action(onlyOccurrence: Bool) -> ItemDetailsAction {
        switch self {
        case .invite(let invitees, let mailboxId):
            .invite(invitees, onlyOccurrence: onlyOccurrence, mailboxId: mailboxId)
        case .remove(let address):
            .removeAttendee(address: address, onlyOccurrence: onlyOccurrence)
        }
    }

    /// The action sent at once; `nil` when the event asks first whether the change is for this event only.
    func immediateAction(in attendance: ItemAttendance) -> ItemDetailsAction? {
        attendance.changeAsksOccurrence ? nil : action(onlyOccurrence: false)
    }

    /// The address a swipe on `attendee` removes: `nil` when the event lets no one be removed, for the person
    /// themselves and for an attendee without an address.
    static func removableAddress(of attendee: AttendanceAttendee, in attendance: ItemAttendance) -> String? {
        guard attendance.canRemove, !attendee.isSelf else { return nil }
        return attendee.address
    }
}
