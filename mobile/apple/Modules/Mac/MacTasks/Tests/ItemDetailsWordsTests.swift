import CoreKit
import XCTest

@testable import MacTasks

/// What the details say about the item: before it is deleted, in its history, under a repeat that is locked and by the
/// name of a time field.
final class ItemDetailsWordsTests: XCTestCase {

    // MARK: - Deletion
    func testARepeatingItemAsksInItsOwnWordsAndTheImpactNamesWhatGoes() {
        let task = ItemDetailsState(phase: .content, kind: .task)
        let event = ItemDetailsState(phase: .content, kind: .event)
        var series = event
        series.repeating = true
        XCTAssertEqual(Set([task, event, series].map(ItemDeletion.title)).count, 3)

        var full = task
        full.repeats = .weekly
        full.files = [EntityRef(id: "f1", title: "A"), EntityRef(id: "f2", title: "B")]
        XCTAssertTrue(ItemDeletion.impact(of: full).contains(ItemDeletion.impact(of: task)))
        XCTAssertTrue(ItemDeletion.impact(of: full).contains("2"))
        XCTAssertNotEqual(ItemDeletion.impact(of: event), ItemDeletion.impact(of: task))
    }

    // MARK: - History
    func testEveryHistoryLineHasItsWordsWithTheNameAndTheTime() {
        let kinds: [ItemHistoryKind] = [
            .planned, .notDone, .dateChanged, .timeChanged, .reopened, .hosted, .unhosted, .done, .wontDo
        ]
        for kind in kinds {
            let text = HistoryWords.text(for: entry(kind))
            XCTAssertFalse(text.isEmpty || text.contains("history.") || text.contains("%"), text)
        }
        XCTAssertTrue(HistoryWords.text(for: entry(.hosted)).contains("Offsite"))
        XCTAssertTrue(HistoryWords.text(for: entry(.timeChanged)).contains("9:00\u{2013}10:00"))
    }

    private func entry(_ kind: ItemHistoryKind) -> ItemHistoryEntry {
        ItemHistoryEntry(
            kind: kind, day: "2026-10-22", otherDay: "2026-10-20", time: "9:00-10:00", eventName: "Offsite"
        )
    }

    // MARK: - Repeat
    func testTheRepeatOfAClosedOccurrenceIsLockedAndOneThatDoesNotRepeatIsNot() {
        var state = ItemDetailsState(phase: .content, done: true, repeats: .weekly)
        XCTAssertEqual(state.repeatLock, .done)
        state.missed = true
        XCTAssertEqual(state.repeatLock, .missed)
        state = ItemDetailsState(phase: .content, skipped: true, repeats: .weekly)
        XCTAssertEqual(state.repeatLock, .skipped)
        state.repeats = .never
        XCTAssertNil(state.repeatLock)
    }

    // MARK: - Notices and fields
    func testARefusedChangeAndTheEndsOfATimeAreNamed() {
        XCTAssertTrue(TasksWords.notSaved(.rejected).hasPrefix("Could not save. "))
        XCTAssertEqual(TimeField.Part.allCases.map(\.title), ["Start time", "End time"])
    }

    // MARK: - Schedule
    func testATimeNeedsADayAndAnEndNeedsAStart() {
        let schedule = TaskSchedule(date: "2026-10-22", timeFrom: "09:00", timeTo: "10:00")
        XCTAssertEqual(schedule.on(nil), TaskSchedule())
        XCTAssertEqual(schedule.on("2026-10-23").timeTo, "10:00")
        XCTAssertNil(schedule.from(nil).timeTo)
        XCTAssertEqual(schedule.typing(from: "930", to: "later").timeFrom, "09:30")
        XCTAssertEqual(schedule.typing(from: "930", to: "later").timeTo, "10:00")
    }
}
