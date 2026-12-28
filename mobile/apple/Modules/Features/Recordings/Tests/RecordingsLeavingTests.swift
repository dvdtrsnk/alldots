import CoreKit
import XCTest

@testable import RecordingsFeature

/// When the recordings and the transcript leave their stack because Transcripts was switched off, and what a recorder
/// that holds a take keeps the recordings for.
final class RecordingsLeavingTests: XCTestCase {

    // MARK: - Recordings
    @MainActor
    func testTheCloseEffectMarksTheRecordingsAsClosingAndOtherEffectsDoNot() async throws {
        let router = RouterSpy()
        let model = ScriptedRecordingsScreenModel(state: RecordingsState())
        let viewModel = RecordingsViewModel(model: model, router: router)
        XCTAssertFalse(viewModel.isClosing)
        model.emit(.openTranscript(recordingId: "r1"))
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { router.calls == ["transcript:r1"] }
        XCTAssertFalse(viewModel.isClosing)
        model.emit(.close)
        try await eventually { viewModel.isClosing }
        XCTAssertEqual(router.calls, ["transcript:r1"], "A closing screen opens nothing")
    }

    @MainActor
    func testTheCloseEffectRaisedBeforeObservationIsTakenByTheNextObserver() async throws {
        let model = ScriptedRecordingsScreenModel(state: RecordingsState())
        let viewModel = RecordingsViewModel(model: model, router: RouterSpy())
        model.emit(.close)
        XCTAssertFalse(viewModel.isClosing)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { viewModel.isClosing }
    }

    @MainActor
    func testTheRecordingsLeaveOnlyWhileClosingAndWithoutATakeInHand() {
        let model = ScriptedRecordingsScreenModel(state: RecordingsState())
        let viewModel = RecordingsViewModel(model: model, router: RouterSpy())
        for recorder in RecorderInHand.every {
            XCTAssertFalse(viewModel.leaves(recorder: recorder.state), "Transcripts on, \(recorder.name)")
        }
    }

    @MainActor
    func testAClosingRecordingsScreenKeepsARecorderThatHoldsATakeAndLeavesOtherwise() async throws {
        let model = ScriptedRecordingsScreenModel(state: RecordingsState())
        let viewModel = RecordingsViewModel(model: model, router: RouterSpy())
        model.emit(.close)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { viewModel.isClosing }
        for recorder in RecorderInHand.every {
            XCTAssertEqual(viewModel.leaves(recorder: recorder.state), !recorder.holdsATake, recorder.name)
        }
    }

    @MainActor
    func testACoveredRecordingsScreenTakesTheStateOfTheModelThatFinishedWhenItAppears() {
        let finished = RecordingsState(phase: .content)
        let model = ScriptedRecordingsScreenModel(
            state: RecordingsState(phase: .content, recordings: [recording("r1")])
        )
        let viewModel = RecordingsViewModel(model: model, router: RouterSpy())
        XCTAssertEqual(viewModel.state.recordings.count, 1)
        // Nothing observes the covered screen, so the model's state moves on without the view model.
        model.publish(finished)
        XCTAssertEqual(viewModel.state.recordings.count, 1)
        viewModel.takeCurrentState()
        XCTAssertEqual(viewModel.state, finished)
    }

    // MARK: - Transcript
    @MainActor
    func testTheCloseEffectMarksTheTranscriptAsClosingAndTheEventEffectDoesNot() async throws {
        let router = RouterSpy()
        let model = ScriptedTranscriptScreenModel(state: TranscriptState())
        let viewModel = TranscriptViewModel(model: model, router: router)
        XCTAssertFalse(viewModel.isClosing)
        model.emit(.openEvent(eventId: "e1"))
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { router.calls == ["event:e1"] }
        XCTAssertFalse(viewModel.isClosing)
        model.emit(.close)
        try await eventually { viewModel.isClosing }
        XCTAssertEqual(router.calls, ["event:e1"])
    }

    @MainActor
    func testACoveredTranscriptTakesTheStateOfTheModelThatFinishedWhenItAppears() {
        let model = ScriptedTranscriptScreenModel(state: TranscriptState(phase: .content, title: "Client meeting"))
        let viewModel = TranscriptViewModel(model: model, router: RouterSpy())
        XCTAssertEqual(viewModel.state.title, "Client meeting")
        model.publish(TranscriptState())
        XCTAssertEqual(viewModel.state.title, "Client meeting")
        viewModel.takeCurrentState()
        XCTAssertEqual(viewModel.state, TranscriptState())
    }

    // MARK: - Helpers
    private func recording(_ id: String) -> RecordingRow {
        RecordingRow(
            id: id,
            name: "N",
            date: nil,
            durationSeconds: nil,
            status: .done,
            pairing: .unpaired,
            eventName: nil,
            shortSummary: nil,
            processing: false
        )
    }
}
