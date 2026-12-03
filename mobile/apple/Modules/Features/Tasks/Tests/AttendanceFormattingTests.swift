import CoreKit
import SwiftUI
import XCTest

@testable import TasksFeature

/// The Invited section and the answer bar of the event sheet: what they list, how they write and mark each answer,
/// and when an answer is sent at once.
final class AttendanceFormattingTests: XCTestCase {

    // MARK: - Properties
    private let five = (0..<5).map { AttendanceAttendee(name: "P\($0)", address: nil, status: .accepted) }

    // MARK: - Section
    func testTheSectionTitleCountsTheAttendees() {
        XCTAssertEqual(AttendanceFormatting.invitedTitle(count: 3), "Invited (3)")
    }

    func testTheSectionListsFourAttendeesAndOffersTheRestOnAPage() {
        let four = Array(five.prefix(4))
        XCTAssertEqual(AttendanceFormatting.preview(four).shown, four)
        XCTAssertFalse(AttendanceFormatting.preview(four).hasMore)
        XCTAssertEqual(AttendanceFormatting.preview(five).shown, four)
        XCTAssertTrue(AttendanceFormatting.preview(five).hasMore)
        XCTAssertEqual(AttendanceFormatting.preview([]).shown, [])
    }

    func testAPersonIsNamedByNameThenAddressThenAsUnnamed() {
        XCTAssertEqual(AttendanceFormatting.displayName(name: "Eva Malá", address: "eva@x.test"), "Eva Malá")
        XCTAssertEqual(AttendanceFormatting.displayName(name: " ", address: "eva@x.test"), "eva@x.test")
        XCTAssertEqual(AttendanceFormatting.displayName(name: nil, address: nil), "No name")
        XCTAssertEqual(AttendanceFormatting.initials(name: "eva malá novák", address: nil), "EM")
        XCTAssertEqual(AttendanceFormatting.initials(name: nil, address: "petr@x.test"), "P")
        XCTAssertEqual(AttendanceFormatting.initials(name: nil, address: nil), "")
    }

    func testEveryAnswerHasItsSymbolAndWords() {
        XCTAssertEqual(AttendanceFormatting.symbol(.accepted), "checkmark.circle.fill")
        XCTAssertEqual(AttendanceFormatting.symbol(.declined), "xmark.circle.fill")
        XCTAssertEqual(AttendanceFormatting.symbol(.tentative), "questionmark.circle.fill")
        XCTAssertEqual(AttendanceFormatting.symbol(.needsAction), "circle.dashed")
        XCTAssertEqual(AttendanceFormatting.symbol(.unknown), "circle.dashed")
        XCTAssertEqual(AttendanceFormatting.tint(.accepted), .green)
        XCTAssertEqual(AttendanceFormatting.tint(.tentative), .orange)
        XCTAssertEqual(AttendanceFormatting.tint(.declined), .red)
        XCTAssertEqual(AttendanceFormatting.tint(.needsAction), .secondary)
        XCTAssertEqual(
            [.accepted, .tentative, .declined, .needsAction, .unknown].map(AttendanceFormatting.statusLabel),
            ["Accepted", "Maybe", "Declined", "No answer", "No answer"]
        )
    }

    // MARK: - Bar
    @MainActor
    func testTheBarOffersAcceptMaybeAndDeclineInOrder() {
        XCTAssertEqual(AttendanceReply.allCases.map(AttendanceFormatting.replyTitle), ["Accept", "Maybe", "Decline"])
        XCTAssertEqual(
            AttendanceReply.allCases.map(AttendanceAnswerBar.identifier),
            ["taskDetails.attendance.accept", "taskDetails.attendance.tentative", "taskDetails.attendance.decline"]
        )
    }

    @MainActor
    func testASingleEventIsAnsweredAtOnceForTheWholeMeeting() {
        let single = ItemAttendance(organizer: nil, attendees: five, canRespond: true, recurring: false)
        for reply in AttendanceReply.allCases {
            XCTAssertEqual(
                AttendanceAnswerBar.immediateAction(for: reply, in: single),
                .answerAttendance(reply, onlyOccurrence: false)
            )
        }
    }

    @MainActor
    func testARecurringEventAsksFirst() {
        let recurring = ItemAttendance(organizer: nil, attendees: five, canRespond: true, recurring: true)
        for reply in AttendanceReply.allCases {
            XCTAssertNil(AttendanceAnswerBar.immediateAction(for: reply, in: recurring))
        }
    }
}
