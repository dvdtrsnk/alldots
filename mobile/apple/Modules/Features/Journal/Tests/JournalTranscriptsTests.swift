import CoreKit
import XCTest

@testable import JournalFeature

final class JournalTranscriptsTests: XCTestCase {

    // MARK: - The mark of a ready transcript
    func testTheMarkOfAReadyTranscriptShowsOnlyWhileTranscriptsAreOn() {
        let event = JournalEvent(id: "e1", title: "Standup", place: "Office", hasTranscript: true)
        XCTAssertEqual(JournalEventRow.meta(of: event, transcriptsEnabled: false), "Office")
        let marked = JournalEventRow.meta(of: event, transcriptsEnabled: true)
        XCTAssertTrue(marked.hasPrefix("Office · "))
        XCTAssertGreaterThan(marked.count, "Office · ".count)
    }

    func testAnEventWithoutATranscriptHasNoMarkWhateverTheSwitch() {
        let event = JournalEvent(id: "e1", title: "Standup", place: "Office", hasTranscript: false)
        XCTAssertEqual(JournalEventRow.meta(of: event, transcriptsEnabled: true), "Office")
        XCTAssertEqual(JournalEventRow.meta(of: event, transcriptsEnabled: false), "Office")
    }

    func testAnEventWithoutAPlaceStillNamesWhatTheRowIsWhileTranscriptsAreOff() {
        let plain = JournalEvent(id: "e1", title: "Standup", hasTranscript: false)
        let recorded = JournalEvent(id: "e2", title: "Standup", hasTranscript: true)
        let name = JournalEventRow.meta(of: plain, transcriptsEnabled: true)
        XCTAssertFalse(name.isEmpty)
        XCTAssertEqual(JournalEventRow.meta(of: recorded, transcriptsEnabled: false), name)
        XCTAssertTrue(JournalEventRow.meta(of: recorded, transcriptsEnabled: true).hasPrefix("\(name) · "))
    }

    // MARK: - The switch through a page turn
    func testAPeriodShownKeepsTheSwitchOfTheDiary() {
        for enabled in [true, false] {
            let diary = JournalState(
                phase: .content,
                selection: JournalSelection(kind: .day, start: "2026-11-23"),
                today: "2026-11-24",
                transcriptsEnabled: enabled
            )
            let next = diary.showing(JournalPeriodContent(shown: JournalSelection(kind: .day, start: "2026-11-24")))
            XCTAssertEqual(next.transcriptsEnabled, enabled)
        }
    }
}
