import CoreKit
import MacKit
@testable import MacRecordings
import XCTest

/// What becomes of the recording in hand when the session of the person ends.
@MainActor
final class TakeCenterSessionEndTests: XCTestCase {

    // MARK: - Tests
    func testTheEndOfTheSessionLeavesTheRecordingToTheMacAndSaysWhatBecameOfIt() async {
        let held = [
            RecorderState(phase: .recording, busy: true), RecorderState(phase: .uploading, busy: true),
            RecorderState(phase: .failed, problem: .uploadFailed, failure: .unavailable)
        ]
        let ends: [(RecorderState, kept: Int, lost: Int)] = [
            (RecorderState(keptForItsPerson: true), 1, 0),
            (RecorderState(phase: .failed, problem: .uploadFailed), 0, 1),
            (RecorderState(phase: .failed, problem: .captureFailed), 0, 1)
        ]
        for state in held {
            for (end, kept, lost) in ends {
                let recorder = LeavingRecorder(end)
                let (told, center, work) = tellingCenter()
                center.record(.noEvent, models: factory(recorder))
                recorder.become(state)
                work.sessionEnded()
                XCTAssertNil(center.take)
                XCTAssertEqual(recorder.actions, [.start, .leave], "\(state.phase)")
                XCTAssertEqual([told.kept, told.lost], [kept, lost], "\(state.phase) \(end)")
            }
        }
    }

    func testTheEndOfTheSessionWithoutARecordingTellsNothing() {
        for state in [RecorderState(), RecorderState(phase: .failed, problem: .captureFailed)] {
            let recorder = LeavingRecorder(nil)
            let (told, center, work) = tellingCenter()
            center.record(.noEvent, models: factory(recorder))
            recorder.become(state)
            work.sessionEnded()
            XCTAssertNil(center.take)
            XCTAssertEqual(recorder.actions, [.start, .leave], "a late answer for the microphone starts nothing")
            XCTAssertEqual([told.kept, told.lost], [0, 0], "\(state.phase)")
        }
    }

    func testARecordingKeptJustBeforeTheSessionEndsIsToldOnce() async {
        for isSeen in [true, false] {
            let (told, center, work) = tellingCenter()
            let recorder = ScriptedRecorderScreenModel(state: RecorderState())
            let models = ScriptedScreenModelFactory()
            models.recorder = { _ in recorder }
            center.record(.noEvent, models: models)
            await until { recorder.observations == 1 }
            recorder.publish(RecorderState(phase: .recording, busy: true))
            await until { center.take?.store.state.phase == .recording }
            recorder.publish(RecorderState(keptForItsPerson: true))
            if isSeen { await until { told.kept == 1 } }
            work.sessionEnded()
            try? await Task.sleep(for: .milliseconds(200))
            XCTAssertNil(center.take)
            XCTAssertEqual([told.kept, told.lost], [1, 0], "seen: \(isSeen)")
            recorder.publish(RecorderState())
        }
    }

    // MARK: - Helpers
    private func factory(_ recorder: LeavingRecorder) -> ScriptedScreenModelFactory {
        let models = ScriptedScreenModelFactory()
        models.recorder = { _ in recorder }
        return models
    }

    private func tellingCenter() -> (Told, TakeCenter, MacOpenWork) {
        let (told, work) = (Told(), MacOpenWork())
        let center = TakeCenter(openWork: work, tellLoss: { told.lost += 1 }, tellKept: { told.kept += 1 })
        return (told, center, work)
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<200 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}

/// What the person was told of the recordings.
@MainActor
private final class Told {

    var kept = 0
    var lost = 0
}

/// A recorder that answers `leave` at once with the state it is given, as the shared one does.
@MainActor
private final class LeavingRecorder: ScreenModel {

    // MARK: - Properties
    private(set) var state = RecorderState()
    private(set) var actions: [RecorderAction] = []
    private let left: RecorderState?

    // MARK: - Init
    /// `left` is nil for one that has nothing to leave, whose state then stays.
    init(_ left: RecorderState?) { self.left = left }

    // MARK: - ScreenModel
    func states() -> AsyncStream<RecorderState> { AsyncStream { $0.finish() } }

    func effects() -> AsyncStream<RecorderEffect> { AsyncStream { $0.finish() } }

    func send(_ action: RecorderAction) {
        actions.append(action)
        if action == .leave, let left { state = left }
    }

    // MARK: - Test controls
    func become(_ state: RecorderState) { self.state = state }
}
