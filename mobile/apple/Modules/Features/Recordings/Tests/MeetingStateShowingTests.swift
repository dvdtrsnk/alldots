import CoreKit
import XCTest

@testable import RecordingsFeature

/// What the page of an event shows of Transcripts: the recordings with the way to record or import one, and the
/// recorder.
final class MeetingStateShowingTests: XCTestCase {

    // MARK: - Recordings
    func testTheRecordingsOfTheEventShowOnlyWhileTranscriptsAreOn() {
        XCTAssertTrue(page(transcriptsEnabled: true).showsRecordings)
        XCTAssertFalse(page(transcriptsEnabled: false).showsRecordings)
    }

    // MARK: - Recorder
    func testTheRecorderShowsWhileTranscriptsAreOnWhateverItDoes() {
        for recorder in RecorderInHand.every {
            XCTAssertTrue(page(transcriptsEnabled: true).showsRecorder(recorder.state), recorder.name)
        }
    }

    func testTheRecorderIsLeftOutWhileTranscriptsAreOffUnlessItHoldsATakeOnlyItCanEnd() {
        for recorder in RecorderInHand.every {
            XCTAssertEqual(
                page(transcriptsEnabled: false).showsRecorder(recorder.state),
                recorder.holdsATake,
                recorder.name
            )
        }
    }

    // MARK: - Space
    func testAViewersPageOfASpaceEventHasNoRecorderUnlessItHoldsATakeOnlyItCanEnd() {
        for recorder in RecorderInHand.every {
            XCTAssertEqual(
                page(transcriptsEnabled: true, inSpace: true, readOnly: true).showsRecorder(recorder.state),
                recorder.holdsATake,
                "viewer, \(recorder.name)"
            )
            XCTAssertTrue(
                page(transcriptsEnabled: true, inSpace: true, readOnly: false).showsRecorder(recorder.state),
                "editor, \(recorder.name)"
            )
        }
    }

    func testAViewerOffersNoChangeAndAnEditorsPageDoes() {
        XCTAssertFalse(page(transcriptsEnabled: true, inSpace: true, readOnly: true).offersChanges)
        XCTAssertTrue(page(transcriptsEnabled: true, inSpace: true, readOnly: false).offersChanges)
        XCTAssertTrue(page(transcriptsEnabled: true).offersChanges)
    }

    func testTheAttendeesWhoAreNotListedAsPeopleAreNamedOnce() {
        var state = page(transcriptsEnabled: true, inSpace: true)
        state.people = [MeetingPersonRow(id: "p1", name: "Ann")]
        state.attendance = ItemAttendance(
            organizer: AttendanceOrganizer(name: "Bob", address: "bob@example.test"),
            attendees: [
                AttendanceAttendee(name: "Ann", address: nil, status: .accepted),
                AttendanceAttendee(name: "Bob", address: "bob@example.test", status: .accepted),
                AttendanceAttendee(name: nil, address: "cy@example.test", status: .tentative),
                AttendanceAttendee(name: "Ann B.", address: nil, status: .accepted, personId: "p1")
            ],
            canRespond: false, recurring: false, answer: nil, canInvite: false, canRemove: false,
            invitesByMail: false, changeAsksOccurrence: false
        )

        XCTAssertEqual(state.invitedNames, ["Bob", "cy@example.test"])
        XCTAssertEqual(page(transcriptsEnabled: true).invitedNames, [])
    }

    // MARK: - Helpers
    private func page(transcriptsEnabled: Bool, inSpace: Bool = false, readOnly: Bool = false) -> MeetingState {
        MeetingState(
            phase: .content,
            title: "Client meeting",
            transcriptsEnabled: transcriptsEnabled,
            inSpace: inSpace,
            readOnly: readOnly
        )
    }
}
