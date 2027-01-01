import CoreKit
import SwiftUI
import XCTest

@testable import RecordingsFeature

/// What the screens say of a recording that was interrupted.
final class InterruptionMessageTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testARecordingThatIsUploadedAtOnceIsSaidOnce() async throws {
        let model = ScriptedRecorderScreenModel(state: RecorderState(phase: .recording, busy: true))
        let recorder = RecorderViewModel(model: model)
        let isShown = Self.message().isShown(for: recorder, holdsItBack: false)
        XCTAssertFalse(isShown.wrappedValue)
        model.publish(RecorderState(interrupted: true))
        try await eventually { isShown.wrappedValue }
        isShown.wrappedValue = false
        XCTAssertFalse(isShown.wrappedValue)
        XCTAssertEqual(model.actions, [])
    }

    @MainActor
    func testClosingItDuringTheUploadLeavesTheUploadAloneAndIsNotSaidAgainAtItsEnd() async throws {
        let model = ScriptedRecorderScreenModel(
            state: RecorderState(phase: .uploading, busy: true, interrupted: true)
        )
        let recorder = RecorderViewModel(model: model)
        let message = Self.message()
        XCTAssertFalse(message.isShown(for: recorder, holdsItBack: true).wrappedValue, "a question comes first")
        let isShown = message.isShown(for: recorder, holdsItBack: false)
        XCTAssertTrue(isShown.wrappedValue)
        isShown.wrappedValue = false
        XCTAssertEqual(model.actions, [], "a discard would throw the upload away")
        for end in [RecorderState(interrupted: true), RecorderState(ownPlace: true, interrupted: true)] {
            model.publish(end)
            try await eventually { recorder.state == end }
            message.wrappedValue.follow(recorder.state)
            XCTAssertFalse(isShown.wrappedValue)
        }
    }

    func testTheNextRecordingThatIsInterruptedIsSaidAgain() {
        var message = InterruptionMessage()
        message.close()
        message.follow(RecorderState(phase: .recording, busy: true))
        XCTAssertTrue(message.isDue(RecorderState(interrupted: true)))
    }

    // MARK: - Helpers
    /// The message as a screen holds it.
    @MainActor
    private static func message() -> Binding<InterruptionMessage> {
        let held = Held()
        return Binding(get: { held.message }, set: { held.message = $0 })
    }
}

@MainActor
private final class Held {

    var message = InterruptionMessage()
}
