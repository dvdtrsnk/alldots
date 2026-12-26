import CoreKit
import MacKit
@testable import MacRecordings
import XCTest

@MainActor
final class MacRecordingsPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        let pages: [MacDestination] = [.recordings, .transcript(recordingId: "r"), .meeting(eventId: "e")]
        for page in pages { XCTAssertNotNil(MacRecordingsPages.view(for: page, models: models), "\(page)") }
        XCTAssertNil(MacRecordingsPages.view(for: .habits, models: models))
        XCTAssertNotNil(MacRecordingsPages.quickCreate(.recording(), models: models))
        XCTAssertNil(MacRecordingsPages.quickCreate(.task(), models: models))
    }

    func testTimesAndDaysReadAsOnTheIPhone() {
        XCTAssertEqual(RecordingFormatting.clock(185), "3:05")
        XCTAssertEqual(RecordingFormatting.clock(4_867), "1:21:07")
        XCTAssertEqual(RecordingFormatting.clock(-3), "0:00")
        XCTAssertEqual(RecordingFormatting.eventTimes(from: "10:00", to: "11:30"), "10:00\u{2013}11:30")
        XCTAssertNil(RecordingFormatting.eventTimes(from: nil, to: nil))
        XCTAssertEqual(RecordingFormatting.due("soon"), "soon")
        XCTAssertNil(RecordingFormatting.when("not a date"))
    }

    func testTheSearchMarksEveryPlaceWhateverTheCase() {
        let marked = TranscriptHighlight.mark(" ano ", in: "Ano, ano. Možná.")
        let places = marked.runs.filter { $0.backgroundColor != nil }.map { String(marked[$0.range].characters) }
        XCTAssertEqual(places, ["Ano", "ano"])
        XCTAssertTrue(TranscriptHighlight.mark(" ", in: "Ano").runs.allSatisfy { $0.backgroundColor == nil })
    }

    func testASkipStaysInsideTheRecording() {
        let model = ScriptedTranscriptScreenModel(state: TranscriptState(
            phase: .content, durationSeconds: 60, player: TranscriptPlayer(available: true, position: 50)
        ))
        let store = TranscriptStore(model)
        store.skip(15)
        store.skip(-55)
        store.skip(-15)
        XCTAssertEqual(model.actions, [.seek(seconds: 60), .seek(seconds: 0), .seek(seconds: 35)])
    }

    func testAPageOfATenantHasNoPageYet() {
        let models = ScriptedScreenModelFactory()
        for page in [MacDestination.transcript(recordingId: "r", spaceId: "s"), .meeting(eventId: "e", spaceId: "s")] {
            XCTAssertNil(MacRecordingsPages.view(for: page, models: models), "\(page)")
        }
    }
}
