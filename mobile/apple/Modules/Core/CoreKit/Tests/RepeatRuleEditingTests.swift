@testable import CoreKit
import SharedSDK
import XCTest

/// Checks that every call of the repeat editor reaches the shared rules and comes back whole; the rules themselves are
/// tested in Kotlin.
final class RepeatRuleEditingTests: XCTestCase {

    // MARK: - Properties
    /// A Thursday.
    private let day = "2027-11-25"
    private let daily = CoreKit.RepeatRule(frequency: .daily)

    // MARK: - Tests
    func testEveryEndingRoundTrips() {
        let shared: [SharedSDK.RepeatEnding] = SharedSDK.RepeatEnding.allCases
        for ending in shared { XCTAssertEqual(CoreKit.RepeatEnding(ending).shared, ending) }
        XCTAssertEqual(CoreKit.RepeatEnding.allCases.count, shared.count)
    }

    func testARuleIsStartedSwitchedAndSaved() {
        XCTAssertEqual(CoreKit.RepeatRule.initial(.weekly, rule: nil, day: day).weekdays, [4])
        XCTAssertEqual(CoreKit.RepeatRule.initial(.custom, rule: daily, day: day), daily)
        XCTAssertEqual(daily.switched(to: .monthly, day: day).monthDays, [25])
        XCTAssertTrue(daily.withBasis(afterCompletion: true, day: day).afterCompletion)
        let saved = daily.normalized(ending: .afterCount, dates: [], day: day)
        XCTAssertEqual(saved.count, 1)
        XCTAssertEqual(saved.ending, .afterCount)
        let dates = CoreKit.RepeatRule(frequency: .dates)
            .normalized(ending: .never, dates: ["2027-12-02", "2027-12-01"], day: day)
        XCTAssertEqual(dates.dates, ["2027-12-01", "2027-12-02"])
    }

    func testTheEditorKnowsWhatItOffers() {
        XCTAssertEqual(daily.frequencies, [.daily, .weekly, .monthly, .yearly, .dates])
        XCTAssertTrue(daily.allowsSkippingWeekends)
        XCTAssertEqual(daily.maxInterval, 365)
        XCTAssertEqual(CoreKit.RepeatRule.daysInMonth(2), 29)
        XCTAssertFalse(CoreKit.RepeatRule(frequency: .weekly).isValid)
        XCTAssertEqual(daily.preview(from: day).first, day)
    }
}
