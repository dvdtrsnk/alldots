import AppKit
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

    // MARK: - Shared projects
    func testARecordingOfASharedProjectOpensThereAndItsEventAndTranscriptToo() async throws {
        let list = ScriptedRecordingsScreenModel(state: RecordingsState(phase: .content, recordings: [.preview]))
        models.recordings = { list }
        let recordings = try ShownPage(MacRecordingsPages.view(for: .recordings, models: models))
        await recordings.check(list, [
            (
                .openTranscript(recordingId: "r", spaceId: "s"),
                .open(.transcript(recordingId: "r", spaceId: "s"), .current)
            )
        ])
        recordings.close()

        let transcript = ScriptedTranscriptScreenModel(state: TranscriptState(phase: .content, status: .done))
        let meeting = ScriptedMeetingScreenModel(state: MeetingState(phase: .content, title: "Planning"))
        models.space = { spaceId in
            let space = ScriptedSpaceScreenModelFactory(spaceId)
            space.transcript = { _ in transcript }
            space.meeting = { _ in meeting }
            return space
        }
        let page = try ShownPage(
            MacRecordingsPages.view(for: .transcript(recordingId: "r", spaceId: "s"), models: models)
        )
        await page.check(
            transcript, [(.openEvent(eventId: "e"), .open(.meeting(eventId: "e", spaceId: "s"), .current))]
        )
        page.close()
        let event = try ShownPage(MacRecordingsPages.view(for: .meeting(eventId: "e", spaceId: "s"), models: models))
        await event.check(meeting, [
            (.showTask(taskId: "t"), .open(.item(kind: .task, id: "t", spaceId: "s"), .peek)),
            (.showRecording(recordingId: "r"), .open(.transcript(recordingId: "r", spaceId: "s"), .current)),
            (.showDetails(eventId: "d"), .open(.item(kind: .event, id: "d", spaceId: "s"), .peek))
        ])
        event.close()
    }

    func testTheProjectIsAskedForOnlyWhenItCanBeSet() async throws {
        for canSetProject in [false, true] {
            let model = ScriptedTranscriptScreenModel(state: TranscriptState(
                phase: .content, status: .done, readable: true, canSetProject: canSetProject
            ))
            models.transcript = { _ in model }
            let host = try ShownPage(MacRecordingsPages.view(for: .transcript(recordingId: "r"), models: models))
            await host.until { model.observations > 0 }
            let identifiers = host.identifiers()
            XCTAssertEqual(identifiers.contains(MacRecordingsIdentifiers.project), canSetProject)
            host.close()
        }
    }

    func testAPageThatCanOnlyBeReadOffersNoRecordingImportTaskOrMove() async throws {
        for readOnly in [true, false] {
            let model = ScriptedMeetingScreenModel(state: MeetingState(
                phase: .content, title: "Planning", transcriptsEnabled: true, readOnly: readOnly
            ))
            models.meeting = { _ in model }
            let host = try ShownPage(MacRecordingsPages.view(for: .meeting(eventId: "e"), models: models))
            await host.until { model.observations > 0 }
            await host.until { host.identifiers().contains(MacRecordingsIdentifiers.meeting) }
            let identifiers = host.identifiers()
            for identifier in [
                MacRecordingsIdentifiers.record, MacRecordingsIdentifiers.importButton,
                MacRecordingsIdentifiers.newTask
            ] {
                XCTAssertEqual(identifiers.contains(identifier), !readOnly, identifier)
            }
            host.close()
        }
    }

    func testAnEventPageAndATranscriptGiveSempATargetOfTheirTenant() async throws {
        models.space = { spaceId in
            let space = ScriptedSpaceScreenModelFactory(spaceId)
            space.transcript = { _ in
                ScriptedTranscriptScreenModel(state: TranscriptState(phase: .content, title: "Plan", status: .done))
            }
            space.meeting = { _ in ScriptedMeetingScreenModel(state: MeetingState(phase: .content, title: "Plan")) }
            return space
        }
        let transcript = try await ShownPage.subject(of: .transcript(recordingId: "r", spaceId: "s"), models)
        XCTAssertEqual(transcript, SempTarget(kind: .recording, title: "Plan", itemId: "r", spaceId: "s"))
        let event = try await ShownPage.subject(of: .meeting(eventId: "e", spaceId: "s"), models)
        XCTAssertEqual(event, SempTarget(kind: .event, title: "Plan", itemId: "e", spaceId: "s"))
    }

    func testTheQuestionAboutAMoveWaitsForThePickerToBeGoneAndIsAnswered() async throws {
        let offer = ItemMoveOffer(
            itemId: "r", title: "Plan", projectId: "p", projectTitle: "Cottage", audience: .othersSee, contents: nil
        )
        for isConfirmed in [true, false] {
            var state = TranscriptState(
                phase: .content, status: .done, readable: true, picker: TranscriptProjectPicker(phase: .ready),
                move: ItemMoveView(offer: offer), canSetProject: true
            )
            let model = ScriptedTranscriptScreenModel(state: state)
            models.transcript = { _ in model }
            let page = try ShownPage(MacRecordingsPages.view(for: .transcript(recordingId: "r"), models: models))
            defer { page.close() }
            await page.until { model.observations > 0 }
            XCTAssertNil(page.sheet, "the question waits while the picker is on screen")
            state.picker = nil
            model.publish(state)
            await page.until { !page.sheetButtons.isEmpty }
            let isCancel = { (button: NSButton) in button.keyEquivalent == "\u{1b}" }
            let button = try XCTUnwrap(page.sheetButtons.first { isCancel($0) != isConfirmed })
            button.performClick(nil)
            await page.until { !model.actions.isEmpty }
            XCTAssertEqual(model.actions.last, .project(isConfirmed ? .confirmMove : .dismissMove))
        }
    }

    func testAProjectThatFailsToAnswerIsNamedOverTheListAlsoAnEmptyOne() async throws {
        for (recordings, unavailable) in [([RecordingRow.preview], ["Cottage"]), ([], ["Cottage"]), ([], [])] {
            let model = ScriptedRecordingsScreenModel(state: RecordingsState(
                phase: .content, recordings: recordings, unavailableProjects: unavailable
            ))
            models.recordings = { model }
            let page = try ShownPage(MacRecordingsPages.view(for: .recordings, models: models))
            defer { page.close() }
            await page.until { model.observations > 0 }
            try await Task.sleep(for: .milliseconds(100))
            XCTAssertEqual(
                page.identifiers().contains(MacRecordingsIdentifiers.unavailable), !unavailable.isEmpty
            )
        }
    }
}
