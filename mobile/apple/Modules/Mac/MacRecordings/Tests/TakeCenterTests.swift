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

    func testAFileThatIsUploadedBeforeAnybodyLookedEndsTheRecording() async {
        let center = TakeCenter()
        center.importFile(
            URL(fileURLWithPath: "/tmp/short.m4a"), for: .noEvent, models: models, navigator: MacNavigator()
        )
        XCTAssertEqual(recorder.actions, [.importFile(path: "/tmp/short.m4a")])
        recorder.emit(.uploaded)
        await until { center.take == nil }
        XCTAssertNil(center.take)
        XCTAssertEqual(center.uploads, 1)
    }

    func testAQuestionForTheMicrophoneThatNobodyAnswersCanBeGivenUp() async {
        let center = TakeCenter()
        center.record(.noEvent, models: models, navigator: MacNavigator())
        center.cancelStart()
        XCTAssertNil(center.take)

        center.record(.noEvent, models: models, navigator: MacNavigator())
        await until { self.recorder.observations > 0 }
        await publish(RecorderState(phase: .recording, busy: true), to: center)
        center.cancelStart()
        XCTAssertNotNil(center.take, "a recording that runs is not given up")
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
        // Where the page is and whether the app is in front, for a recording and for a message of a refused one.
        let places: [(shown: Bool, active: Bool)] = [(true, true), (false, true), (true, false), (false, false)]
        let floats = { (state: RecorderState?) in
            places.map { TakeCenter.needsWindow(state, isShownOnPage: $0.shown, isAppActive: $0.active) }
        }
        XCTAssertEqual(floats(recording), [false, true, true, true])
        XCTAssertEqual(floats(refused), [false, true, false, true])
        XCTAssertEqual(floats(RecorderState()), [false, false, false, false])
        XCTAssertEqual(floats(nil), [false, false, false, false])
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
