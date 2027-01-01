import CoreKit
import XCTest

@testable import RecordingsFeature

/// Waits until `condition` holds, for at most two seconds.
@MainActor
func eventually(_ condition: @MainActor () -> Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
    for _ in 0..<200 {
        if condition() { return }
        try await Task.sleep(for: .milliseconds(10))
    }
    XCTFail("The condition did not hold in time", file: file, line: line)
}

/// A flag a test task sets on the main actor.
@MainActor
final class RefreshFlag {

    // MARK: - Properties
    var finished = false
}

/// A router that remembers what the screens asked it to show.
@MainActor
final class RouterSpy: RecordingsRouting {

    // MARK: - Properties
    private(set) var calls: [String] = []

    // MARK: - Protocol conformance
    func showTranscript(recordingId: String, spaceId: String?) {
        calls.append("transcript:\(recordingId)" + (spaceId.map { ":\($0)" } ?? ""))
    }

    func showEvent(eventId: String) {
        calls.append("event:\(eventId)")
    }

    func showNotes(eventId: String) {
        calls.append("notes:\(eventId)")
    }

    func showTask(taskId: String) {
        calls.append("task:\(taskId)")
    }

    func showEventDetails(eventId: String) {
        calls.append("details:\(eventId)")
    }
}

/// A recorder in some state, and whether it has a take or a file in hand that only its own controls can end.
struct RecorderInHand {

    // MARK: - Properties
    let name: String
    let state: RecorderState
    let holdsATake: Bool

    /// Every state a recorder can be in, with whether it holds a take.
    static let every = [
        RecorderInHand(name: "idle", state: RecorderState(), holdsATake: false),
        RecorderInHand(name: "recording", state: RecorderState(phase: .recording, busy: true), holdsATake: true),
        RecorderInHand(name: "paused", state: RecorderState(phase: .paused, busy: true), holdsATake: true),
        RecorderInHand(name: "saving", state: RecorderState(phase: .saving, busy: true), holdsATake: true),
        RecorderInHand(name: "uploading", state: RecorderState(phase: .uploading, busy: true), holdsATake: true),
        RecorderInHand(
            name: "the upload failed",
            state: RecorderState(phase: .failed, problem: .uploadFailed, failure: .unavailable),
            holdsATake: true
        ),
        RecorderInHand(
            name: "the microphone is not allowed",
            state: RecorderState(phase: .failed, problem: .permissionDenied),
            holdsATake: false
        ),
        RecorderInHand(
            name: "the microphone did not start",
            state: RecorderState(phase: .failed, problem: .startFailed),
            holdsATake: false
        ),
        RecorderInHand(
            name: "another recording runs",
            state: RecorderState(phase: .failed, problem: .anotherRecording),
            holdsATake: false
        ),
        RecorderInHand(
            name: "the take left no file",
            state: RecorderState(phase: .failed, problem: .captureFailed),
            holdsATake: false
        ),
        RecorderInHand(
            name: "the import failed",
            state: RecorderState(phase: .failed, problem: .importFailed),
            holdsATake: false
        )
    ]
}
