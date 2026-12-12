import CoreKit
import XCTest

@testable import RecordingsFeature

/// What the page of an event shows of Transcripts: the recordings with the way to record or import one, and the
/// recorder.
final class MeetingStateShowingTests: XCTestCase {

    // MARK: - Types
    /// A recorder in some state, and whether it has a take or a file in hand that only its own controls can end.
    private struct Recorder {
        let name: String
        let state: RecorderState
        let holdsATake: Bool
    }

    // MARK: - Properties
    private let recorders = [
        Recorder(name: "idle", state: RecorderState(), holdsATake: false),
        Recorder(name: "recording", state: RecorderState(phase: .recording, busy: true), holdsATake: true),
        Recorder(name: "paused", state: RecorderState(phase: .paused, busy: true), holdsATake: true),
        Recorder(name: "saving", state: RecorderState(phase: .saving, busy: true), holdsATake: true),
        Recorder(name: "uploading", state: RecorderState(phase: .uploading, busy: true), holdsATake: true),
        Recorder(
            name: "the upload failed",
            state: RecorderState(phase: .failed, problem: .uploadFailed, failure: .unavailable),
            holdsATake: true
        ),
        Recorder(
            name: "the microphone is not allowed",
            state: RecorderState(phase: .failed, problem: .permissionDenied),
            holdsATake: false
        ),
        Recorder(
            name: "the microphone did not start",
            state: RecorderState(phase: .failed, problem: .startFailed),
            holdsATake: false
        ),
        Recorder(
            name: "the take left no file",
            state: RecorderState(phase: .failed, problem: .captureFailed),
            holdsATake: false
        ),
        Recorder(
            name: "the import failed",
            state: RecorderState(phase: .failed, problem: .importFailed),
            holdsATake: false
        )
    ]

    // MARK: - Recordings
    func testTheRecordingsOfTheEventShowOnlyWhileTranscriptsAreOn() {
        XCTAssertTrue(page(transcriptsEnabled: true).showsRecordings)
        XCTAssertFalse(page(transcriptsEnabled: false).showsRecordings)
    }

    // MARK: - Recorder
    func testTheRecorderShowsWhileTranscriptsAreOnWhateverItDoes() {
        for recorder in recorders {
            XCTAssertTrue(page(transcriptsEnabled: true).showsRecorder(recorder.state), recorder.name)
        }
    }

    func testTheRecorderIsLeftOutWhileTranscriptsAreOffUnlessItHoldsATakeOnlyItCanEnd() {
        for recorder in recorders {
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
