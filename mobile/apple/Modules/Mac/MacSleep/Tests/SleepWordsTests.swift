import CoreKit
@testable import MacSleep
import XCTest

/// The words of the sleep pages, the list of triggers they edit and the steps of the dial.
@MainActor
final class SleepWordsTests: XCTestCase {

    private func trigger(_ id: String, _ anchor: SleepTriggerAnchor = .alarm, _ offset: Int = 0)
        -> SleepShortcutTrigger {
        SleepShortcutTrigger(id: id, anchor: anchor, offsetMinutes: offset, code: id)
    }

    func testAListOfTriggersAddsReplacesAndRemovesById() {
        let list = [trigger("a"), .sleepModeOn(id: "on")]
        XCTAssertEqual(list.custom.map(\.id), ["a"])
        XCTAssertEqual(list.sleepModeOn?.id, "on")
        XCTAssertEqual(list.saving(trigger("b")).map(\.id), ["a", "on", "b"])
        XCTAssertEqual(list.saving(trigger("a", .bedtime, 5)).map(\.offsetMinutes), [5, 0])
        XCTAssertEqual(list.removing(id: "a").map(\.id), ["on"])
        XCTAssertEqual(list.removing(id: "x"), list)
    }

    func testEveryMomentOfATriggerHasWordsOfItsOwn() {
        let triggers = [SleepTriggerAnchor.alarm, .bedtime].flatMap { anchor in
            [-15, 0, 15].map { trigger("a", anchor, $0) }
        }
        XCTAssertEqual(Set(triggers.map(SleepTriggerText.line)).count, 6)
        XCTAssertEqual(Set(triggers.map(SleepTriggerText.shortcutName)).count, 6)
        for trigger in triggers where trigger.offsetMinutes != 0 {
            XCTAssertTrue(SleepTriggerText.line(of: trigger).contains("15"))
        }
    }

    func testTimesAndLengthsReadAsAClock() {
        XCTAssertEqual(SleepFormat.time(405), "6:45")
        XCTAssertEqual(SleepFormat.time(1_440), "0:00")
        XCTAssertEqual(SleepFormat.time(-15), "23:45")
        XCTAssertFalse(SleepFormat.duration(45).contains("0"))
        XCTAssertFalse(SleepFormat.duration(480).contains("0"))
        XCTAssertTrue(SleepFormat.duration(465).contains("7") && SleepFormat.duration(465).contains("45"))
        XCTAssertTrue(SleepFormat.lead(30).contains("30"))
        XCTAssertFalse(SleepFormat.lead(60).contains("60"))
    }

    func testTheGoalIsMetOverOrUnder() {
        let words = [0, 30, -30].map(SleepFormat.goalDifference)
        XCTAssertEqual(Set(words).count, 3)
        XCTAssertTrue(words[1].contains("30") && words[2].contains("30"))
    }

    func testTheDaysOfAPlanAreNamedTogetherWhereTheyHaveAName() {
        XCTAssertEqual(SleepFormat.days([5, 4, 3, 2, 1]), SleepFormat.days([1, 2, 3, 4, 5]))
        let named: [[Int]] = [[], [1, 2, 3, 4, 5], [6, 7], [1, 2, 3, 4, 5, 6, 7]]
        XCTAssertEqual(Set(named.map(SleepFormat.days)).count, 4)
        XCTAssertTrue(SleepFormat.days([7, 2]).contains(SleepFormat.weekdayShort(7)))
        XCTAssertFalse(SleepFormat.days([2, 7]).hasPrefix(SleepFormat.weekdayShort(7)))
    }

    func testVoiceOverMovesAnEndByOneStepAndEndsTheChange() {
        var sent: [SleepAction] = []
        var ends = 0
        let actions = SleepDialActions(send: { sent.append($0) }, onEnd: { ends += 1 })
        actions.adjust(.bed, at: 1_380, stepMinutes: 5, isLater: true)
        actions.adjust(.wake, at: 405, stepMinutes: 5, isLater: false)
        XCTAssertEqual(sent, [.draft(.moveDial(.bed, minutes: 1_385)), .draft(.moveDial(.wake, minutes: 400))])
        XCTAssertEqual(ends, 2)
    }
}
