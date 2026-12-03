import SharedSDK
import XCTest

@testable import CoreKit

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
                    SharedSDK.AttendanceAttendee(name: "Me", address: "me@x.test", status: .tentative, isSelf: true),
                    SharedSDK.AttendanceAttendee(name: nil, address: "eva@x.test", status: .needsAction, isSelf: false)
                ],
                canRespond: true,
                recurring: true,
                answer: .tentative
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
                CoreKit.AttendanceAttendee(name: nil, address: "eva@x.test", status: .needsAction)
            ]
        )
        XCTAssertTrue(attendance.canRespond)
        XCTAssertTrue(attendance.recurring)
        XCTAssertEqual(attendance.answer, .tentative)
    }

    func testAMeetingWithoutOrganizerOrAnswerMapsToNil() {
        let attendance = CoreKit.ItemAttendance(
            SharedSDK.ItemAttendance(
                organizer: nil,
                attendees: [SharedSDK.AttendanceAttendee(name: "Eva", address: nil, status: .unknown, isSelf: false)],
                canRespond: false,
                recurring: false,
                answer: nil
            )
        )
        XCTAssertNil(attendance.organizer)
        XCTAssertNil(attendance.answer)
        XCTAssertFalse(attendance.canRespond)
        XCTAssertFalse(attendance.recurring)
    }
}
