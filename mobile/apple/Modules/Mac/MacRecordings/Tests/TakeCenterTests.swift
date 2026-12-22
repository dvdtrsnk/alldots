import CoreKit
import MacKit
@testable import MacRecordings
import XCTest

@MainActor
final class TakeCenterTests: XCTestCase {

    // MARK: - Properties
    private let recorder = ScriptedRecorderScreenModel(state: RecorderState())
    private let session = ScriptedSessionScreenModel(
        state: .signedIn(SessionUser(email: "a@b.cz", role: "user", serverUrl: "http://localhost"))
    )
    private let asked = AskedEvents()

    private lazy var models: ScriptedScreenModelFactory = {
        let (recorder, session, asked) = (recorder, session, asked)
        let models = ScriptedScreenModelFactory()
        models.recorder = { eventId in
            asked.ids.append(eventId)
            return recorder
        }
        models.session = { session }
        return models
    }()

    // MARK: - Tests
    func testARecordingStaysWhilePagesComeAndGoAndEndsWhenItIsUploaded() async {
        let center = TakeCenter()
        center.record(.event(id: "e", title: "Meeting"), models: models, navigator: MacNavigator())
        XCTAssertEqual(asked.ids, ["e"])
        XCTAssertEqual(recorder.actions, [.start])
        await until { self.recorder.observations == 1 }

        // Idle until the microphone is allowed, which must not read as the end.
        XCTAssertNotNil(center.take)
        await publish(RecorderState(phase: .recording, busy: true), to: center)
        center.record(.noEvent, models: models, navigator: MacNavigator())
        XCTAssertEqual(recorder.actions, [.start], "a second recording does not touch the one in hand")

        await publish(RecorderState(phase: .uploading, busy: true), to: center)
        recorder.publish(RecorderState())
        await until { center.take == nil && center.uploads == 1 }
        XCTAssertNil(center.take)
        XCTAssertEqual(center.uploads, 1)
    }

    func testARefusedMicrophoneStaysUntilItIsClosedAndANewRecordingCanStart() async {
        let center = TakeCenter()
        center.record(.noEvent, models: models, navigator: MacNavigator())
        await until { self.recorder.observations == 1 }
        await publish(RecorderState(phase: .failed, problem: .permissionDenied), to: center)
        XCTAssertNotNil(center.take)
        recorder.publish(RecorderState())
        await until { center.take == nil }
        XCTAssertNil(center.take)
        XCTAssertEqual(center.uploads, 0)
    }

    func testSigningOutDropsTheRecording() async {
        let center = TakeCenter()
        center.record(.noEvent, models: models, navigator: MacNavigator())
        await until { self.recorder.observations == 1 && self.session.observations == 1 }
        await publish(RecorderState(phase: .recording, busy: true), to: center)
        session.publish(.signedOut)
        await until { center.take == nil }
        XCTAssertNil(center.take)
    }

    func testTheRecordingFloatsOnlyWhileNoPageInFrontShowsIt() {
        let recording = RecorderState(phase: .recording, busy: true)
        let refused = RecorderState(phase: .failed, problem: .permissionDenied)
        let cases: [(RecorderState?, shown: Bool, active: Bool, floats: Bool)] = [
            (nil, false, true, false), (RecorderState(), false, true, false), (recording, true, true, false),
            (recording, false, true, true), (recording, true, false, true), (refused, true, false, false),
            (refused, false, true, true)
        ]
        for (state, shown, active, floats) in cases {
            XCTAssertEqual(
                TakeCenter.needsWindow(state, isShownOnPage: shown, isAppActive: active), floats,
                "\(String(describing: state?.phase)) shown \(shown) active \(active)"
            )
        }
    }

    // MARK: - Helpers
    private func publish(_ state: RecorderState, to center: TakeCenter) async {
        recorder.publish(state)
        await until { center.take?.store.state == state }
        XCTAssertEqual(center.take?.store.state, state)
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<200 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}

/// The events the recorders were asked for.
@MainActor
private final class AskedEvents {

    var ids: [String?] = []
}
