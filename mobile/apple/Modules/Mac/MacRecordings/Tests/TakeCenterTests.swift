import CoreKit
import MacKit
@testable import MacRecordings
import XCTest

@MainActor
final class TakeCenterTests: XCTestCase {

    // MARK: - Properties
    private let recorder = ScriptedRecorderScreenModel(state: RecorderState())
    private let asked = AskedEvents()

    private lazy var models: ScriptedScreenModelFactory = {
        let (recorder, asked) = (recorder, asked)
        let models = ScriptedScreenModelFactory()
        models.recorder = { eventId in
            asked.ids.append(eventId)
            return recorder
        }
        return models
    }()

    // MARK: - Tests
    func testARecordingStaysWhilePagesComeAndGoAndEndsWhenItIsUploaded() async {
        let center = TakeCenter(openWork: MacOpenWork())
        center.record(.event(id: "e", title: "Meeting", spaceId: nil), models: models)
        XCTAssertEqual(asked.ids, ["e"])
        XCTAssertEqual(recorder.actions, [.start])
        await until { self.recorder.observations == 1 }

        // Idle until the microphone is allowed, which must not read as the end.
        XCTAssertNotNil(center.take)
        await publish(RecorderState(phase: .recording, busy: true), to: center)
        center.record(.noEvent, models: models)
        XCTAssertEqual(recorder.actions, [.start], "a second recording does not touch the one in hand")

        await publish(RecorderState(phase: .uploading, busy: true), to: center)
        recorder.publish(RecorderState())
        await until { center.take == nil && center.uploads == 1 }
        XCTAssertNil(center.take)
        XCTAssertEqual(center.uploads, 1)
    }

    func testARecordingHandedToTheOwnPlaceIsToldOnceAndEnds() async {
        var told = 0
        let center = TakeCenter(openWork: MacOpenWork(), tellOwnPlace: { told += 1 })
        center.record(.noEvent, models: models)
        await until { self.recorder.observations == 1 }
        await publish(RecorderState(phase: .uploading, busy: true), to: center)
        recorder.publish(RecorderState(ownPlace: true))
        await until { center.take == nil && told == 1 }
        XCTAssertNil(center.take)
        XCTAssertEqual(told, 1)
        XCTAssertEqual(center.uploads, 0, "the file did not reach the project")
        XCTAssertEqual(recorder.actions.last, .discard)
    }

    func testARecordingKeptForItsPersonIsToldOnceAndCountsNoUpload() async {
        for last in [RecorderPhase.uploading, .failed] {
            var (told, toldOwnPlace) = (0, 0)
            let center = TakeCenter(
                openWork: MacOpenWork(), tellOwnPlace: { toldOwnPlace += 1 }, tellKept: { told += 1 }
            )
            let observed = recorder.observations
            center.record(.noEvent, models: models)
            await until { self.recorder.observations == observed + 1 }
            await publish(RecorderState(phase: last, busy: last == .uploading), to: center)
            recorder.publish(RecorderState(keptForItsPerson: true))
            await until { center.take == nil && told == 1 }
            XCTAssertNil(center.take)
            XCTAssertEqual(told, 1)
            XCTAssertEqual(toldOwnPlace, 0)
            XCTAssertEqual(center.uploads, 0, "the server does not have the file")
            XCTAssertEqual(recorder.actions.last, .discard)
            recorder.publish(RecorderState())
        }
    }

    func testAFileThatIsUploadedBeforeAnybodyLookedEndsTheRecording() async {
        let center = TakeCenter(openWork: MacOpenWork())
        center.importFile(
            URL(fileURLWithPath: "/tmp/short.m4a"), for: .noEvent, models: models
        )
        XCTAssertEqual(recorder.actions, [.importFile(path: "/tmp/short.m4a")])
        recorder.emit(.uploaded)
        await until { center.take == nil }
        XCTAssertNil(center.take)
        XCTAssertEqual(center.uploads, 1)
    }

    func testAQuestionForTheMicrophoneThatNobodyAnswersCanBeGivenUp() async {
        let center = TakeCenter(openWork: MacOpenWork())
        center.record(.noEvent, models: models)
        center.cancelStart()
        XCTAssertNil(center.take)
        XCTAssertEqual(recorder.actions, [.start, .discard], "an answer that comes later starts nothing")

        center.record(.noEvent, models: models)
        await until { self.recorder.observations > 0 }
        await publish(RecorderState(phase: .recording, busy: true), to: center)
        center.cancelStart()
        XCTAssertNotNil(center.take, "a recording that runs is not given up")
    }

    func testARefusedMicrophoneStaysUntilItIsClosedAndANewRecordingCanStart() async {
        let center = TakeCenter(openWork: MacOpenWork())
        center.record(.noEvent, models: models)
        await until { self.recorder.observations == 1 }
        await publish(RecorderState(phase: .failed, problem: .permissionDenied), to: center)
        XCTAssertNotNil(center.take)
        recorder.publish(RecorderState())
        await until { center.take == nil }
        XCTAssertNil(center.take)
        XCTAssertEqual(center.uploads, 0)
    }

    func testTheEndOfTheSessionDropsTheRecordingAndSaysSo() async {
        var losses = 0
        let work = MacOpenWork()
        let center = TakeCenter(openWork: work, tellLoss: { losses += 1 })
        center.record(.noEvent, models: models)
        await until { self.recorder.observations == 1 }
        work.sessionEnded()
        XCTAssertNil(center.take)
        XCTAssertEqual(losses, 0, "nothing was recorded yet")

        center.record(.noEvent, models: models)
        await until { self.recorder.observations == 2 }
        await publish(RecorderState(phase: .recording, busy: true), to: center)
        work.sessionEnded()
        XCTAssertNil(center.take)
        XCTAssertEqual(recorder.actions.last, .discard)
        XCTAssertEqual(losses, 1)
    }

    func testOnlyARecordingThatWouldBeLostIsAskedAbout() {
        let cases: [(RecorderState, TakeQuestion.Kind?)] = [
            (RecorderState(), nil), (RecorderState(phase: .failed, problem: .permissionDenied), nil),
            (RecorderState(phase: .recording, busy: true), .recording), (RecorderState(phase: .paused), .recording),
            (RecorderState(phase: .saving), .sending), (RecorderState(phase: .uploading), .sending),
            (RecorderState(phase: .failed, problem: .uploadFailed, failure: .unavailable), .unsent(.unavailable))
        ]
        for (state, kind) in cases { XCTAssertEqual(TakeQuestion(state)?.kind, kind, "\(state.phase)") }
    }

    func testStayingKeepsTheRecordingAndDiscardingEndsIt() async {
        for (answer, leaves) in [(TakeQuestion.Answer.stay, false), (.discard, true)] {
            let work = MacOpenWork()
            let center = TakeCenter(openWork: work, ask: { _ in answer })
            await startRecording(in: center)
            XCTAssertTrue(work.hasWork)
            let left = await work.finish()
            XCTAssertEqual(left, leaves)
            XCTAssertEqual(center.take == nil, leaves)
            XCTAssertEqual(recorder.actions.last, leaves ? .discard : .start, "the microphone closes at once")
            recorder.publish(RecorderState())
        }
    }

    func testSavingStopsTheRecordingAndLeavesOnceItIsOnTheServer() async {
        let center = TakeCenter(openWork: MacOpenWork(), ask: { _ in .save })
        await startRecording(in: center)
        let leaving = Task { await center.finish() }
        await until { self.recorder.actions.last == .stop }
        await publish(RecorderState(phase: .uploading, busy: true), to: center)
        recorder.publish(RecorderState())
        recorder.emit(.uploaded)
        let left = await leaving.value
        XCTAssertTrue(left)
        XCTAssertEqual(center.uploads, 1)
    }

    func testARecordingThatWasToBeSavedAndLeftNoFileKeepsTheAppAndItsMessage() async {
        let center = TakeCenter(openWork: MacOpenWork(), ask: { _ in .save })
        await startRecording(in: center)
        let leaving = Task { await center.finish() }
        await until { self.recorder.actions.last == .stop }
        await publish(RecorderState(phase: .failed, problem: .captureFailed, canRetry: true), to: center)
        let left = await leaving.value
        XCTAssertFalse(left)
        XCTAssertEqual(center.take?.store.state.problem, .captureFailed)
    }

    func testARecordingIsShownOnThePageItIsFor() {
        XCTAssertEqual(TakePurpose.noEvent.page, .recordings)
        XCTAssertEqual(TakePurpose.event(id: "e", title: "Meeting", spaceId: nil).page, .meeting(eventId: "e"))
    }

    func testARecordingForAnEventOfASharedProjectStaysInItsTenant() async {
        let (recorder, asked) = (recorder, asked)
        let models = ScriptedScreenModelFactory()
        models.space = { spaceId in
            let space = ScriptedSpaceScreenModelFactory(spaceId)
            space.recorder = { eventId in
                asked.ids.append("\(spaceId):\(eventId ?? "")")
                return recorder
            }
            return space
        }
        let center = TakeCenter(openWork: MacOpenWork())
        let purpose = TakePurpose.event(id: "e", title: "Meeting", spaceId: "s")
        center.record(purpose, models: models)
        XCTAssertEqual(asked.ids, ["s:e"])
        XCTAssertEqual(purpose.page, .meeting(eventId: "e", spaceId: "s"))
        XCTAssertFalse(purpose.isFor(.event(id: "e", title: nil, spaceId: nil)))
        XCTAssertFalse(purpose.isFor(.event(id: "e", title: nil, spaceId: "other")))
        XCTAssertTrue(purpose.isFor(.event(id: "e", title: nil, spaceId: "s")))
    }

    func testARetryThatStartsAMomentLaterIsNotAskedAboutAgain() async {
        var kinds: [TakeQuestion.Kind] = []
        let center = TakeCenter(openWork: MacOpenWork(), ask: {
            kinds.append($0.kind)
            return kinds.count == 1 ? .save : .stay
        })
        await startRecording(in: center)
        recorder.publish(RecorderState(phase: .failed, problem: .uploadFailed))
        let leaving = Task { await center.finish() }
        await until { self.recorder.actions.last == .retry }
        try? await Task.sleep(for: .milliseconds(400))
        await publish(RecorderState(phase: .uploading, busy: true), to: center)
        recorder.publish(RecorderState())
        recorder.emit(.uploaded)
        let left = await leaving.value
        XCTAssertTrue(left)
        XCTAssertEqual(kinds, [.unsent(nil)])
    }

    func testARecordingThatCannotBeSentIsAskedAboutAgain() async {
        var kinds: [TakeQuestion.Kind] = []
        let answers: [TakeQuestion.Answer] = [.save, .save, .stay]
        let recorder = recorder
        let center = TakeCenter(openWork: MacOpenWork(), patience: .milliseconds(300), ask: {
            kinds.append($0.kind)
            // The recorder answers a retry at once; this one is only slow.
            if kinds.count == 2 { recorder.publish(RecorderState(phase: .uploading, busy: true)) }
            return answers[kinds.count - 1]
        })
        await startRecording(in: center)
        recorder.publish(RecorderState(phase: .uploading, busy: true))
        let leaving = Task { await center.finish() }
        await until { kinds.count == 1 }
        recorder.publish(RecorderState(phase: .failed, problem: .uploadFailed, failure: .unavailable))
        let left = await leaving.value
        XCTAssertFalse(left)
        XCTAssertEqual(kinds, [.sending, .unsent(.unavailable), .sending])
        XCTAssertEqual(recorder.actions.last, .retry)
        XCTAssertNotNil(center.take)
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
    private func startRecording(in center: TakeCenter) async {
        let before = recorder.observations
        center.record(.noEvent, models: models)
        await until { self.recorder.observations == before + 1 }
        await publish(RecorderState(phase: .recording, busy: true), to: center)
    }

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
