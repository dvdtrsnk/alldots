import SharedSDK
import XCTest

@testable import CoreKit

private typealias Details = SharedItemDetailsScreenModel

final class SharedRepeatRuleMappingTests: XCTestCase {

    @MainActor
    func testDetailsMapsTheRepeatRuleAction() throws {
        let rule = RepeatRule(frequency: .weekly, interval: 2, weekdays: [1, 5], until: "2027-03-31")
        let action = try XCTUnwrap(
            Details.action(.setRepeatRule(rule)) as? SharedSDK.ItemDetailsActionSetRepeatRule
        )
        XCTAssertEqual(action.rule.frequency, .weekly)
        XCTAssertEqual(action.rule.interval, 2)
        XCTAssertFalse(action.rule.afterCompletion)
        XCTAssertEqual(action.rule.weekdays.map(\.intValue), [1, 5])
        XCTAssertEqual(action.rule.until, "2027-03-31")
        XCTAssertNil(action.rule.count)
        XCTAssertNil(action.revision)
        let counted = try XCTUnwrap(
            Details.action(.setRepeatRule(RepeatRule(frequency: .daily, afterCompletion: true, count: 3), revision: 2))
                as? SharedSDK.ItemDetailsActionSetRepeatRule
        )
        XCTAssertEqual(counted.rule.frequency, .daily)
        XCTAssertTrue(counted.rule.afterCompletion)
        XCTAssertEqual(counted.rule.count?.intValue, 3)
        XCTAssertEqual(counted.revision?.intValue, 2)
    }

    @MainActor
    func testDetailsMapsTheMonthYearAndDateFieldsOfARepeatRule() throws {
        let rules = [
            RepeatRule(frequency: .daily, interval: 4, skipWeekends: true),
            RepeatRule(frequency: .monthly, monthDays: [15, -1]),
            RepeatRule(frequency: .monthly, monthPattern: .weekday, ordinal: -1, weekday: 5),
            RepeatRule(frequency: .monthly, monthPattern: .workday, ordinal: 1),
            RepeatRule(frequency: .yearly, ordinal: 4, weekday: 4, month: 11),
            RepeatRule(frequency: .yearly, month: 12, day: 24),
            RepeatRule(frequency: .dates, dates: ["2026-12-10", "2026-12-24"])
        ]
        for rule in rules {
            let action = try XCTUnwrap(
                Details.action(.setRepeatRule(rule)) as? SharedSDK.ItemDetailsActionSetRepeatRule
            )
            XCTAssertEqual(RepeatRule(action.rule), rule)
        }
    }
}
