import CoreKit
import MacKit
@testable import MacRecordings
import XCTest

/// What the Mac says of a recording that was interrupted.
@MainActor
final class TakeCenterInterruptionTests: XCTestCase {

    private struct End {

        let name: String
        let states: [RecorderState]
        /// Whether the effect of the upload comes before the state that says what happened.
        var isEffectFirst = false
        let told: [String]
    }

    // MARK: - Tests
    func testAnInterruptedRecordingIsToldOnceWhateverBecomesOfIt() async {
        let uploading = RecorderState(phase: .uploading, busy: true, interrupted: true)
        let uploaded = RecorderState(interrupted: true)
        let ends = [
            End(name: "uploaded", states: [uploading, uploaded], told: ["interrupted"]),
            End(name: "uploaded at once", states: [uploaded], told: ["interrupted"]),
            End(name: "the effect first", states: [uploaded], isEffectFirst: true, told: ["interrupted"]),
            End(
                name: "handed over", states: [RecorderState(ownPlace: true, interrupted: true)],
                told: ["interrupted", "own place"]
            ),
            End(
                name: "kept", states: [RecorderState(keptForItsPerson: true, interrupted: true)],
                told: ["interrupted", "kept"]
            )
        ]
        for end in ends {
            let recorder = ScriptedRecorderScreenModel(state: RecorderState())
            let (told, center, _) = tellingCenter()
            center.record(.noEvent, models: factory(recorder))
            await until { recorder.observations == 1 }
            recorder.publish(RecorderState(phase: .recording, busy: true))
            await until { center.take?.store.state.phase == .recording }
            if end.isEffectFirst { recorder.emit(.uploaded) }
            for state in end.states {
                recorder.publish(state)
                await until { center.take == nil || center.take?.store.state == state }
            }
            await until { center.take == nil && told.messages.count == end.told.count }
            XCTAssertNil(center.take, end.name)
            XCTAssertEqual(told.messages, end.told, end.name)
        }
    }

    func testAnInterruptionJustBeforeTheSessionEndsIsToldBeforeTheRecorderIsLetGo() {
        let uploading = RecorderState(phase: .uploading, busy: true, interrupted: true)
        let recorder = ScriptedRecorderScreenModel(state: RecorderState())
        let (told, center, work) = tellingCenter()
        center.record(.noEvent, models: factory(recorder))
        recorder.publish(uploading)
        work.sessionEnded()
        XCTAssertNil(center.take)
        XCTAssertEqual(told.messages, ["interrupted"])
        XCTAssertEqual(recorder.actions, [.start, .leave])
    }

    func testQuittingWaitsUntilWhatBecameOfTheSavedRecordingIsRead() async {
        let recorder = ScriptedRecorderScreenModel(state: RecorderState())
        let told = Told()
        let center = TakeCenter(
            openWork: MacOpenWork(), ask: { _ in .save }, tellOwnPlace: { told.messages.append("own place") },
            tellInterruption: { told.messages.append("interrupted") },
            messagesClosed: {
                told.waitedFor = told.messages
                while !told.isRead { try? await Task.sleep(for: .milliseconds(10)) }
            }
        )
        center.record(.noEvent, models: factory(recorder))
        await until { recorder.observations == 1 }
        recorder.publish(RecorderState(phase: .uploading, busy: true, interrupted: true))
        await until { center.take?.store.state.phase == .uploading }
        let leaving = Task {
            let left = await center.finish()
            told.hasLeft = true
            return left
        }
        recorder.publish(RecorderState(ownPlace: true, interrupted: true))
        await until { told.waitedFor != nil || told.hasLeft }
        XCTAssertEqual(told.waitedFor, ["interrupted", "own place"])
        XCTAssertFalse(told.hasLeft, "the app stays while a message is open")
        told.isRead = true
        let left = await leaving.value
        XCTAssertTrue(left)
    }

    // MARK: - Helpers
    private func factory(_ recorder: ScriptedRecorderScreenModel) -> ScriptedScreenModelFactory {
        let models = ScriptedScreenModelFactory()
        models.recorder = { _ in recorder }
        return models
    }

    private func tellingCenter() -> (Told, TakeCenter, MacOpenWork) {
        let (told, work) = (Told(), MacOpenWork())
        let center = TakeCenter(
            openWork: work, tellOwnPlace: { told.messages.append("own place") },
            tellKept: { told.messages.append("kept") }, tellInterruption: { told.messages.append("interrupted") }
        )
        return (told, center, work)
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<200 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}

/// What the person was told, in order.
@MainActor
private final class Told {

    var messages: [String] = []
    /// What was told when leaving began to wait for the messages.
    var waitedFor: [String]?
    var isRead = false
    var hasLeft = false
}
