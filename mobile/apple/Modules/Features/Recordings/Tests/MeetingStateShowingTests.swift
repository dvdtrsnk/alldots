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

    // MARK: - Helpers
    private func page(transcriptsEnabled: Bool) -> MeetingState {
        MeetingState(phase: .content, title: "Client meeting", transcriptsEnabled: transcriptsEnabled)
    }
}
