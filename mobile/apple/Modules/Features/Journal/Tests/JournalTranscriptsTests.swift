import CoreKit
import XCTest

@testable import JournalFeature

final class JournalTranscriptsTests: XCTestCase {

    // MARK: - The mark of a ready transcript
    func testTheMarkOfAReadyTranscriptShowsOnlyWhileTranscriptsAreOn() {
        let event = JournalEvent(id: "e1", title: "Standup", place: "Office", hasTranscript: true)
        XCTAssertEqual(diary(transcriptsEnabled: false).meta(of: event), "Office")
        let marked = diary(transcriptsEnabled: true).meta(of: event)
        XCTAssertTrue(marked.hasPrefix("Office · "))
        XCTAssertGreaterThan(marked.count, "Office · ".count)
    }

    func testAnEventWithoutATranscriptHasNoMarkWhateverTheSwitch() {
        let event = JournalEvent(id: "e1", title: "Standup", place: "Office", hasTranscript: false)
        XCTAssertEqual(diary(transcriptsEnabled: true).meta(of: event), "Office")
        XCTAssertEqual(diary(transcriptsEnabled: false).meta(of: event), "Office")
    }

    func testAnEventWithoutAPlaceStillNamesWhatTheRowIsWhileTranscriptsAreOff() {
        let plain = JournalEvent(id: "e1", title: "Standup", hasTranscript: false)
        let recorded = JournalEvent(id: "e2", title: "Standup", hasTranscript: true)
        let name = diary(transcriptsEnabled: true).meta(of: plain)
        XCTAssertFalse(name.isEmpty)
        XCTAssertEqual(diary(transcriptsEnabled: false).meta(of: recorded), name)
        XCTAssertTrue(diary(transcriptsEnabled: true).meta(of: recorded).hasPrefix("\(name) · "))
    }

    // MARK: - The switch through a page turn
    func testAPeriodShownKeepsTheSwitchOfTheDiary() {
        for enabled in [true, false] {
            let next = diary(transcriptsEnabled: enabled)
                .showing(JournalPeriodContent(shown: JournalSelection(kind: .day, start: "2026-11-24")))
            XCTAssertEqual(next.transcriptsEnabled, enabled)
        }
    }

    // MARK: - Helpers
    private func diary(transcriptsEnabled: Bool) -> JournalState {
        JournalState(
            phase: .content,
            selection: JournalSelection(kind: .day, start: "2026-11-23"),
            today: "2026-11-24",
            transcriptsEnabled: transcriptsEnabled
        )
    }
}
