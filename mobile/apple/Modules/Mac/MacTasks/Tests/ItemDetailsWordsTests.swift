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
    func testEveryReasonARepeatIsLockedForHasItsOwnSentence() {
        let hints = [RepeatLock.done, .skipped, .missed].map {
            Bundle.module.localizedString(forKey: $0.hintKey, value: nil, table: nil)
        }
        XCTAssertEqual(Set(hints).count, 3)
        XCTAssertFalse(hints.contains { $0.hasPrefix("details.") })
    }

    // MARK: - Notices and fields
    func testARefusedChangeAndTheEndsOfATimeAreNamed() {
        XCTAssertTrue(TasksWords.notSaved(.rejected).hasPrefix("Could not save. "))
        XCTAssertEqual(TimeField.Part.allCases.map(\.title), ["Start time", "End time"])
    }

    // MARK: - Synced calendars
    func testEveryBindingLineNamesThePersonWhereKnownAndIsInBothLanguages() throws {
        let anna = MemberView(userId: "1", name: "Anna", former: false)
        for member in [anna, nil] {
            var state = ItemDetailsState(phase: .content, kind: .event)
            state.cancelled = true
            state.bindings = [ItemBindingRole.sourceOfTruth, .observer, .attendee].map {
                ItemBinding(role: $0, member: member)
            }
            state.bindingEnded = true
            state.bindingReadOnly = true
            let lines = ItemBindingLine.lines(of: state)
            XCTAssertEqual(lines.count, 6)
            XCTAssertEqual(Set(lines.map(\.text)).count, 6)
            XCTAssertEqual(lines.filter { $0.text.contains("Anna") }.count, member == nil ? 0 : 4)
        }
        var readOnly = ItemDetailsState(phase: .content, kind: .event, readOnly: true)
        readOnly.bindingReadOnly = true
        XCTAssertEqual(ItemBindingLine.lines(of: readOnly), [])
        let keys = ["synced", "observer", "attendee", "readOnly"].flatMap { ["\($0)", "\($0)Unnamed"] }
        for language in ["en", "cs"] {
            let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"))
            let bundle = try XCTUnwrap(Bundle(path: path))
            for key in (keys + ["cancelled", "ended"]).map({ "details.binding." + $0 }) {
                XCTAssertNotEqual(bundle.localizedString(forKey: key, value: "?", table: nil), "?", "\(language) \(key)")
            }
        }
    }

    /// The line of the calendar's lock says why, so the line of the binding does not say it again.
    func testALockedEventHasNoReadOnlyBindingLine() {
        let cases: [(lock: EventLock?, readOnly: Bool, lines: Int)] = [
            (nil, false, 1), (.organizedByOthers, false, 0), (nil, true, 0), (.organizedByOthers, true, 0)
        ]
        for (lock, readOnly, lines) in cases {
            var state = ItemDetailsState(phase: .content, kind: .event, readOnly: readOnly)
            state.bindingReadOnly = true
            state.calendarLock = lock
            XCTAssertEqual(ItemBindingLine.lines(of: state).count, lines, "\(String(describing: lock)) \(readOnly)")
        }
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
