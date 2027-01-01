import CoreKit
import XCTest

@testable import RecordingsFeature

/// What the screens say of a recording that was interrupted.
final class InterruptionMessageTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testARecordingThatIsUploadedAtOnceIsSaidOnce() async throws {
        let model = ScriptedRecorderScreenModel(state: RecorderState(phase: .recording, busy: true))
        let recorder = RecorderViewModel(model: model)
        var message = InterruptionMessage()
        XCTAssertFalse(message.isDue(recorder.state))
        model.publish(RecorderState(interrupted: true))
        try await eventually { message.isDue(recorder.state) }
        message.close()
        XCTAssertFalse(message.isDue(recorder.state))
        XCTAssertEqual(model.actions, [])
    }

    @MainActor
    func testClosingItDuringTheUploadLeavesTheUploadAloneAndIsNotSaidAgainAtItsEnd() async throws {
        let model = ScriptedRecorderScreenModel(
            state: RecorderState(phase: .uploading, busy: true, interrupted: true)
        )
        let recorder = RecorderViewModel(model: model)
        var message = InterruptionMessage()
        XCTAssertTrue(message.isDue(recorder.state))
        message.close()
        XCTAssertEqual(model.actions, [], "a discard would throw the upload away")
        for end in [RecorderState(interrupted: true), RecorderState(ownPlace: true, interrupted: true)] {
            model.publish(end)
            try await eventually { recorder.state == end }
            message.follow(recorder.state)
            XCTAssertFalse(message.isDue(recorder.state))
        }
    }

    func testTheNextRecordingThatIsInterruptedIsSaidAgain() {
        var message = InterruptionMessage()
        message.close()
        message.follow(RecorderState(phase: .recording, busy: true))
        XCTAssertTrue(message.isDue(RecorderState(interrupted: true)))
    }
}
