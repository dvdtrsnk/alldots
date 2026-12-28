import SharedSDK
import XCTest

@testable import CoreKit

private typealias Details = SharedItemDetailsScreenModel

/// Checks every branch of the mappings of an event's attendance with Kotlin values built here. Both modules declare
/// these type names, so each is qualified with its module.
final class SharedAttendanceMappingTests: XCTestCase {

    // MARK: - Tests
    func testEveryAttendeeStatusIsMapped() {
        let statuses: [(SharedSDK.AttendeeStatus, CoreKit.AttendeeStatus)] = [
            (.accepted, .accepted), (.tentative, .tentative), (.declined, .declined),
            (.needsAction, .needsAction), (.unknown, .unknown)
        ]
        for (shared, native) in statuses {
            XCTAssertEqual(CoreKit.AttendeeStatus(shared), native)
        }
    }

    func testEveryReplyIsMappedBothWays() {
        let replies: [(SharedSDK.AttendanceReply, CoreKit.AttendanceReply)] = [
            (.accept, .accept), (.tentative, .tentative), (.decline, .decline)
        ]
        for (shared, native) in replies {
            XCTAssertEqual(CoreKit.AttendanceReply(shared), native)
            XCTAssertEqual(native.shared, shared)
        }
    }

    func testTheOrganizerAndTheAttendeesAreMappedWithWhatTheyHave() {
        let attendance = CoreKit.ItemAttendance(
            SharedSDK.ItemAttendance(
                organizer: SharedSDK.AttendanceOrganizer(name: "Daniel", address: "daniel@example.test", isSelf: false),
                attendees: [
                    SharedSDK.AttendanceAttendee(
                        name: "Me", address: "me@x.test", status: .tentative, isSelf: true, personId: nil
                    ),
                    SharedSDK.AttendanceAttendee(
                        name: nil, address: "eva@x.test", status: .needsAction, isSelf: false, personId: "p-eva"
                    )
                ],
                canRespond: true,
                recurring: true,
                answer: .tentative,
                canInvite: true,
                canRemove: true,
                invitesByMail: false,
                changeAsksOccurrence: true
            )
        )
        XCTAssertEqual(
            attendance.organizer,
            CoreKit.AttendanceOrganizer(name: "Daniel", address: "daniel@example.test")
        )
        XCTAssertEqual(
            attendance.attendees,
            [
                CoreKit.AttendanceAttendee(name: "Me", address: "me@x.test", status: .tentative, isSelf: true),
                CoreKit.AttendanceAttendee(
                    name: nil,
                    address: "eva@x.test",
                    status: .needsAction,
                    personId: "p-eva",
                    removalAddress: "eva@x.test"
                )
            ]
        )
        XCTAssertTrue(attendance.canRespond)
        XCTAssertTrue(attendance.recurring)
        XCTAssertEqual(attendance.answer, .tentative)
        XCTAssertTrue(attendance.canInvite)
        XCTAssertTrue(attendance.canRemove)
        XCTAssertFalse(attendance.invitesByMail)
        XCTAssertTrue(attendance.changeAsksOccurrence)
    }

    func testAMeetingWithoutOrganizerOrAnswerMapsToNil() {
        let attendance = CoreKit.ItemAttendance(
            SharedSDK.ItemAttendance(
                organizer: nil,
                attendees: [
                    SharedSDK.AttendanceAttendee(
                        name: "Eva", address: nil, status: .unknown, isSelf: false, personId: nil
                    )
                ],
                canRespond: false,
                recurring: false,
                answer: nil,
                canInvite: false,
                canRemove: false,
                invitesByMail: true,
                changeAsksOccurrence: false
            )
        )
        XCTAssertNil(attendance.organizer)
        XCTAssertNil(attendance.answer)
        XCTAssertNil(attendance.attendees.first?.personId)
        XCTAssertFalse(attendance.canRespond)
        XCTAssertFalse(attendance.recurring)
        XCTAssertFalse(attendance.canInvite)
        XCTAssertFalse(attendance.canRemove)
        XCTAssertTrue(attendance.invitesByMail)
        XCTAssertFalse(attendance.changeAsksOccurrence)
    }

    func testAnInviteeIsMappedBothWays() {
        let invitees = [
            CoreKit.Invitee(address: "eva@x.test", name: "Eva", personId: "p-eva"),
            CoreKit.Invitee(address: "new@x.test", name: nil, personId: nil)
        ]
        for invitee in invitees {
            let shared = invitee.shared
            XCTAssertEqual(shared.address, invitee.address)
            XCTAssertEqual(shared.name, invitee.name)
            XCTAssertEqual(shared.personId, invitee.personId)
            XCTAssertEqual(CoreKit.Invitee(shared), invitee)
        }
    }

    // MARK: - Podrobnosti
    @MainActor
    func testTheInviteeChangesOpeningAPersonAndShowingItAreMapped() throws {
        let eva = CoreKit.Invitee(address: "eva@x.test", name: "Eva", personId: "p-eva")
        for (onlyOccurrence, mailboxId) in [(true, nil), (false, "m2")] as [(Bool, String?)] {
            let invite = try XCTUnwrap(
                Details.action(.invite([eva], onlyOccurrence: onlyOccurrence, mailboxId: mailboxId))
                    as? SharedSDK.ItemDetailsActionInvite
            )
            XCTAssertEqual(invite.invitees.map(CoreKit.Invitee.init), [eva])
            XCTAssertEqual(invite.onlyOccurrence, onlyOccurrence)
            XCTAssertEqual(invite.mailboxId, mailboxId)

            let remove = try XCTUnwrap(
                Details.action(.removeAttendee(address: "petr@x.test", onlyOccurrence: onlyOccurrence))
                    as? SharedSDK.ItemDetailsActionRemoveAttendee
            )
            XCTAssertEqual(remove.address, "petr@x.test")
            XCTAssertEqual(remove.onlyOccurrence, onlyOccurrence)
        }
        let open = try XCTUnwrap(Details.action(.openPerson("p-eva")) as? SharedSDK.ItemDetailsActionOpenPerson)
        XCTAssertEqual(open.personId, "p-eva")
        XCTAssertEqual(
            Details.effect(SharedSDK.ItemDetailsEffectShowPerson(personId: "p-eva")),
            .showPerson(personId: "p-eva")
        )
    }
}
