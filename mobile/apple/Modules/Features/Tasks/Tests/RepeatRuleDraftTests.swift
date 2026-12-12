import CoreKit
import XCTest

@testable import TasksFeature

final class RepeatRuleDraftTests: XCTestCase {

    // MARK: - Properties
    /// A Thursday, 25 November 2027.
    private let taskDay = "2027-11-25"

    // MARK: - Switching frequency
    func testSwitchingToWeeklyPicksTheTasksWeekdaySoTheRuleCanBeSaved() {
        let rule = RepeatRuleDraft.switched(RepeatRule(frequency: .daily), to: .weekly, date: taskDay)
        XCTAssertEqual(rule.frequency, .weekly)
        XCTAssertEqual(rule.weekdays, [4])
    }

    func testSwitchingToMonthlyPicksTheTasksDayOfTheMonth() {
        let rule = RepeatRuleDraft.switched(RepeatRule(frequency: .daily), to: .monthly, date: taskDay)
        XCTAssertEqual(rule.monthDays, [25])
        XCTAssertEqual(rule.weekday, 4)
    }

    func testSwitchingToYearlyStartsOnTheTasksDateNotTheFirstOfJanuary() {
        let weekly = RepeatRule(frequency: .weekly, weekdays: [1], ordinal: 2)
        let rule = RepeatRuleDraft.switched(weekly, to: .yearly, date: taskDay)
        XCTAssertEqual(rule.month, 11)
        XCTAssertEqual(rule.day, 25)
        XCTAssertNil(rule.ordinal)
    }

    func testSwitchingKeepsTheDaysAlreadyChosen() {
        let chosen = RepeatRule(frequency: .daily, weekdays: [1, 3], monthDays: [5], month: 3, day: 8)
        XCTAssertEqual(RepeatRuleDraft.switched(chosen, to: .weekly, date: taskDay).weekdays, [1, 3])
        XCTAssertEqual(RepeatRuleDraft.switched(chosen, to: .monthly, date: taskDay).monthDays, [5])
        let yearly = RepeatRuleDraft.switched(chosen, to: .yearly, date: taskDay)
        XCTAssertEqual(yearly.month, 3)
        XCTAssertEqual(yearly.day, 8)
    }
}
