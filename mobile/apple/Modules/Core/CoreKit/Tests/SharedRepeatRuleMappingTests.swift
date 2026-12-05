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
        let counted = try XCTUnwrap(
            Details.action(.setRepeatRule(RepeatRule(frequency: .daily, afterCompletion: true, count: 3)))
                as? SharedSDK.ItemDetailsActionSetRepeatRule
        )
        XCTAssertEqual(counted.rule.frequency, .daily)
        XCTAssertTrue(counted.rule.afterCompletion)
        XCTAssertEqual(counted.rule.count?.intValue, 3)
    }
}
