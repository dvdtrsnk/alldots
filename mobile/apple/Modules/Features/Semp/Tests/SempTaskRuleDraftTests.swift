import CoreKit
import XCTest

@testable import SempFeature

final class SempTaskRuleDraftTests: XCTestCase {

    // MARK: - Rule
    func testEveryRuleComesBackUnchangedFromItsDraft() {
        let rules: [SempTaskRule] = [
            .dailyTime(time: "07:15"),
            .weekly(weekdays: [5, 1], time: "09:00"),
            .everyDays(days: 14, time: "18:30"),
            .interval(minutes: 45)
        ]
        for rule in rules { XCTAssertEqual(SempTaskRuleDraft(rule).rule, rule) }
    }

    func testSwitchingTheKindKeepsTheTimeAndTheDaysOfTheKindLeft() {
        var draft = SempTaskRuleDraft(.weekly(weekdays: [2, 4], time: "06:00"))
        draft.kind = .dailyTime
        XCTAssertEqual(draft.rule, .dailyTime(time: "06:00"))
        draft.kind = .weekly
        XCTAssertEqual(draft.rule, .weekly(weekdays: [2, 4], time: "06:00"))
    }

    func testTogglingAWeekdayAddsItInOrderAndTakesItAway() {
        var draft = SempTaskRuleDraft(.weekly(weekdays: [1, 5], time: "08:00"))
        draft.toggle(weekday: 3)
        XCTAssertEqual(draft.weekdays, [1, 3, 5])
        draft.toggle(weekday: 1)
        XCTAssertEqual(draft.weekdays, [3, 5])
    }

    // MARK: - Writing
    func testTheWeekdaysStartWithTheFirstDayOfTheCalendarsWeek() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = Locale(identifier: "en_US")
        calendar.firstWeekday = 2
        XCTAssertEqual(SempTaskRuleDraft.weekdaysInOrder(calendar: calendar), [1, 2, 3, 4, 5, 6, 7])
        calendar.firstWeekday = 1
        XCTAssertEqual(SempTaskRuleDraft.weekdaysInOrder(calendar: calendar), [7, 1, 2, 3, 4, 5, 6])
        XCTAssertEqual(SempTaskRuleDraft.weekdayName(7, short: false, calendar: calendar), "Sunday")
        XCTAssertEqual(SempTaskRuleDraft.weekdayName(1, short: true, calendar: calendar), "Mon")
    }

    func testAnIntervalTheAppDoesNotOfferIsAmongTheChoices() {
        XCTAssertFalse(SempTaskRuleDraft.intervals(including: 60).contains(45))
        XCTAssertEqual(Array(SempTaskRuleDraft.intervals(including: 45).prefix(5)), [5, 10, 15, 30, 45])
    }
}
