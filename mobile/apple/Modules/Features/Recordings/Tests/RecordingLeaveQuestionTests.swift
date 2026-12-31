import CoreKit
import SwiftUI
import XCTest

@testable import RecordingsFeature

/// The question asked before a screen or sheet with a recorder closes. No screen observes the recorder here, as none
/// does while another one covers it.
final class RecordingLeaveQuestionTests: XCTestCase {

    // MARK: - Decision
    @MainActor
    func testClosingRunsAtOnceWithoutATakeAndAsksWithOne() {
        for recorder in RecorderInHand.every {
            let asked = Asked(recorder.state)
            asked.ask()
            XCTAssertEqual(asked.closes, recorder.holdsATake ? 0 : 1, recorder.name)
            XCTAssertEqual(asked.question.isAsking, recorder.holdsATake, recorder.name)
            XCTAssertEqual(asked.question.isHeld, recorder.holdsATake, recorder.name)
        }
    }

    // MARK: - Answers
    @MainActor
    func testStaySendsNothingAndClosesNothing() {
        let asked = Asked(Self.uploading)
        asked.ask()
        asked.question.hide()
        asked.question.stay()
        XCTAssertEqual(asked.model.actions, [])
        XCTAssertEqual(asked.closes, 0)
        XCTAssertFalse(asked.question.isAsking)
    }

    @MainActor
    func testDiscardSendsDiscardOnceAndThenClosesOnceAlsoWhenTheDialogWentFirst() {
        let asked = Asked(Self.uploading)
        asked.ask()
        asked.question.hide()
        asked.question.discard()
        asked.question.discard()
        XCTAssertEqual(asked.model.actions, [.discard])
        XCTAssertEqual(asked.closes, 1)
        XCTAssertFalse(asked.question.isAsking)
    }

    // MARK: - The recorder moves on
    @MainActor
    func testAnOpenQuestionGoesAwayAndClosesNothingWhenTheRecorderBecomesIdle() async throws {
        let asked = Asked(Self.uploading)
        asked.ask()
        asked.model.publish(RecorderState())
        try await eventually { !asked.question.isAsking }
        XCTAssertFalse(asked.question.isHeld)
        asked.question.discard()
        XCTAssertEqual(asked.model.actions, [])
        XCTAssertEqual(asked.closes, 0)
    }

    @MainActor
    func testAnOpenQuestionStaysWhenTheUploadFails() async throws {
        let asked = Asked(Self.uploading)
        asked.ask()
        asked.model.publish(RecorderState(phase: .failed, elapsedSeconds: 7, problem: .uploadFailed))
        try await eventually { asked.recorder.state.phase == .failed }
        XCTAssertTrue(asked.question.isAsking)
        XCTAssertTrue(asked.question.isHeld)
        XCTAssertEqual(asked.closes, 0)
    }

    @MainActor
    func testAForgottenPageHoldsNothing() {
        let asked = Asked(Self.uploading)
        asked.ask()
        asked.question.forget()
        XCTAssertFalse(asked.question.isAsking)
        XCTAssertFalse(asked.question.isHeld)
        asked.ask()
        XCTAssertEqual(asked.closes, 1)
        XCTAssertEqual(asked.model.actions, [])
    }

    // MARK: - The host
    @MainActor
    func testAHostThatIsTornDownLetsGoOfWhatWasAskedFor() async throws {
        let asked = Asked(Self.uploading)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        defer { window.isHidden = true }
        var appeared = false
        window.rootViewController = UIHostingController(
            rootView: Color.clear.asksBeforeLeavingRecording(asked.question).onAppear { appeared = true }
        )
        window.makeKeyAndVisible()
        try await eventually { appeared }
        asked.ask()
        window.rootViewController = UIViewController()
        try await eventually { !asked.question.isAsking }
        // The dialog going first keeps what was asked for, the host going does not.
        try await Task.sleep(for: .milliseconds(100))
        asked.question.discard()
        XCTAssertEqual(asked.closes, 0)
    }

    // MARK: - Helpers
    private static let uploading = RecorderState(phase: .uploading, busy: true)
}

/// A question that follows a recorder in `state`, and how often what was asked for ran.
@MainActor
private final class Asked {

    // MARK: - Properties
    let model: ScriptedRecorderScreenModel
    let recorder: RecorderViewModel
    let question = RecordingLeaveQuestion()
    private(set) var closes = 0

    // MARK: - Init
    init(_ state: RecorderState) {
        model = ScriptedRecorderScreenModel(state: state)
        recorder = RecorderViewModel(model: model)
        question.follow(recorder)
    }

    // MARK: - Methods
    func ask() {
        question.ask { self.closes += 1 }
    }
}
