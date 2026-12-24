import CoreKit
import MacKit
@testable import MacRecordings
import XCTest

/// Where the pages of the recordings go.
@MainActor
final class RecordingEffectsTests: XCTestCase {

    private let models = ScriptedScreenModelFactory()

    func testTheRecordingsOpenATranscriptAndLeave() async throws {
        let model = ScriptedRecordingsScreenModel(state: RecordingsState(phase: .content, recordings: [.preview]))
        models.recordings = { model }
        let page = try ShownPage(MacRecordingsPages.view(for: .recordings, models: models))
        await page.check(model, [
            (.openTranscript(recordingId: "r"), .open(.transcript(recordingId: "r"), .current)), (.close, .leave)
        ])
        page.close()
    }

    func testATranscriptOpensItsEventAndLeaves() async throws {
        let model = ScriptedTranscriptScreenModel(state: TranscriptState(phase: .content, status: .done))
        models.transcript = { _ in model }
        let page = try ShownPage(MacRecordingsPages.view(for: .transcript(recordingId: "r"), models: models))
        await page.check(model, [
            (.openEvent(eventId: "e"), .open(.meeting(eventId: "e"), .current)), (.close, .leave)
        ])
        page.close()
    }

    func testATranscriptThatClosesStopsWhatItPlays() async throws {
        for isPlaying in [true, false] {
            let model = ScriptedTranscriptScreenModel(state: TranscriptState(
                phase: .content, status: .done, player: TranscriptPlayer(available: true, playing: isPlaying)
            ))
            models.transcript = { _ in model }
            let page = try ShownPage(MacRecordingsPages.view(for: .transcript(recordingId: "r"), models: models))
            await page.until { model.observations > 0 }
            page.close()
            await page.until { !model.actions.isEmpty || !isPlaying }
            XCTAssertEqual(model.actions, isPlaying ? [.togglePlay] : [])
        }
    }

    func testEscapeClearsTheSearchOfATranscriptAndThenLeavesIt() async throws {
        let model = ScriptedTranscriptScreenModel(state: TranscriptState(
            phase: .content, status: .done, tab: .transcript, query: "plan", readable: true
        ))
        models.transcript = { _ in model }
        let page = try ShownPage(MacRecordingsPages.view(for: .transcript(recordingId: "r"), models: models))
        defer { page.close() }
        let field = try await page.startSearch()
        XCTAssertEqual(field.stringValue, "plan")

        field.currentEditor()?.doCommand(by: #selector(NSResponder.cancelOperation(_:)))
        await page.until { !model.actions.isEmpty }
        XCTAssertEqual(model.actions, [.search("")])
        XCTAssertTrue(page.isTyping)

        var state = model.state
        state.query = ""
        model.publish(state)
        await page.until { field.stringValue.isEmpty }
        field.currentEditor()?.doCommand(by: #selector(NSResponder.cancelOperation(_:)))
        await page.until { !page.isTyping }
        XCTAssertFalse(page.isTyping)
        XCTAssertEqual(model.actions, [.search("")])
    }

    func testAnEventAsksForItsNotesAndOpensWhatBelongsToIt() async throws {
        let model = ScriptedMeetingScreenModel(state: MeetingState(phase: .content, title: "Planning"))
        models.meeting = { _ in model }
        let page = try ShownPage(MacRecordingsPages.view(for: .meeting(eventId: "e"), models: models))
        await page.check(model, [
            (.showTask(taskId: "t"), .open(.item(kind: .task, id: "t"), .peek)),
            (.showRecording(recordingId: "r"), .open(.transcript(recordingId: "r"), .current)),
            (.showDetails(eventId: "d"), .open(.item(kind: .event, id: "d"), .peek))
        ])
        XCTAssertEqual(model.actions, [.openNotes])
        page.close()
    }
}
