import CoreKit
import NavigatorUI
import XCTest

@testable import Alldots

/// The recordings and a transcript leave the real NavigatorUI stack of their tab on their own when Transcripts is
/// switched off, as the screens of the other app modules do, except that the recordings stay while their recorder holds
/// a take, which only the recorder's own controls can end.
final class AppModuleSwitchOffRecordingsTests: XCTestCase {

    // MARK: - Recordings
    @MainActor
    func testTheRecordingsThatAskToCloseLeaveTheStackWithAnIdleRecorderAndTheScreenBelowThemStays() async throws {
        let recordings = ScriptedRecordingsScreenModel(state: RecordingsState(phase: .content))
        let models = SignedInModels()
        models.scriptedRecordings = recordings
        models.scriptedRecorder = ScriptedRecorderScreenModel(state: RecorderState())
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)
        scene.navigation.push(.pending(title: "Other"), in: .overview)
        scene.navigation.push(.recordings(tab: .overview), in: .overview)
        XCTAssertEqual(overview.navigator.count, 2)

        recordings.emit(.close)

        try await eventually { overview.navigator.count == 1 }
        XCTAssertEqual(overview.navigator.count, 1, "Only the recordings leave")
        try await eventually { window.stackTitle == "Other" }
        XCTAssertEqual(window.stackTitle, "Other")
        window.close()
    }

    @MainActor
    func testTheRecordingsThatAskToCloseStayWhileTheRecorderHoldsATakeAndLeaveWhenItEnds() async throws {
        let recordings = ScriptedRecordingsScreenModel(state: RecordingsState(phase: .content))
        let recorder = ScriptedRecorderScreenModel(state: RecorderState(phase: .recording, busy: true))
        let models = SignedInModels()
        models.scriptedRecordings = recordings
        models.scriptedRecorder = recorder
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)
        scene.navigation.push(.recordings(tab: .overview), in: .overview)
        try await eventually { recordings.observations > 0 && recorder.observations > 0 }

        recordings.emit(.close)
        // Nothing is to happen, so there is no condition to wait for: the pause is long enough for a screen that
        // ignored the take to have left.
        try await Task.sleep(for: .milliseconds(800))
        XCTAssertEqual(overview.navigator.count, 1, "The recordings stay while a take is open")

        recorder.publish(RecorderState(phase: .failed, problem: .uploadFailed, failure: .unavailable))
        try await Task.sleep(for: .milliseconds(800))
        XCTAssertEqual(overview.navigator.count, 1, "The recordings stay while a file that failed to upload is kept")

        recorder.publish(RecorderState())
        try await eventually { overview.navigator.isEmpty }
        XCTAssertTrue(overview.navigator.isEmpty, "The recordings leave once the take is over")
        window.close()
    }

    @MainActor
    func testCoveredRecordingsLeaveOnceTheTranscriptAboveThemHasLeftToo() async throws {
        let recordings = ScriptedRecordingsScreenModel(state: RecordingsState(phase: .content))
        let transcript = ScriptedTranscriptScreenModel(state: TranscriptState(phase: .content, title: "Client meeting"))
        let models = SignedInModels()
        models.scriptedRecordings = recordings
        models.scriptedRecorder = ScriptedRecorderScreenModel(state: RecorderState())
        models.scriptedTranscripts = ["r1": transcript]
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)
        scene.navigation.push(.recordings(tab: .overview), in: .overview)
        try await eventually { recordings.observations > 0 }
        scene.navigation.push(.transcript(recordingId: "r1", tab: .overview), in: .overview)
        try await eventually { transcript.observations > 0 }
        XCTAssertEqual(overview.navigator.count, 2)

        let observedWhileOnTop = recordings.observations
        recordings.emit(.close)
        // Nothing is to happen, so there is no condition to wait for.
        try await Task.sleep(for: .milliseconds(800))
        XCTAssertEqual(recordings.observations, observedWhileOnTop, "Covered recordings must not observe")
        XCTAssertEqual(overview.navigator.count, 2, "The transcript above the recordings stays")

        transcript.emit(.close)

        try await eventually { overview.navigator.isEmpty }
        XCTAssertTrue(overview.navigator.isEmpty, "The transcript leaves, and the recordings once it is gone")
        window.close()
    }

    // MARK: - Transcript
    @MainActor
    func testATranscriptThatAsksToCloseLeavesTheStackAndTheScreenBelowItStays() async throws {
        let transcript = ScriptedTranscriptScreenModel(state: TranscriptState(phase: .content, title: "Client meeting"))
        let models = SignedInModels()
        models.scriptedTranscripts = ["r1": transcript]
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)
        scene.navigation.push(.pending(title: "Other"), in: .overview)
        scene.navigation.push(.transcript(recordingId: "r1", tab: .overview), in: .overview)
        XCTAssertEqual(overview.navigator.count, 2)

        transcript.emit(.close)

        try await eventually { overview.navigator.count == 1 }
        XCTAssertEqual(overview.navigator.count, 1, "Only the transcript leaves")
        try await eventually { window.stackTitle == "Other" }
        XCTAssertEqual(window.stackTitle, "Other")
        window.close()
    }
}

// MARK: - Helpers
private extension AppModuleSwitchOffRecordingsTests {

    /// The stack registered for the Overview tab, once the tab's stack appeared and registered.
    @MainActor
    func registeredStack(of scene: AppComposition) async throws -> NavigatorStackAdapter {
        try await eventually { scene.navigation.stack(for: .overview) != nil }
        return try XCTUnwrap(
            scene.navigation.stack(for: .overview) as? NavigatorStackAdapter,
            "The Overview tab must register its NavigatorUI stack"
        )
    }
}
