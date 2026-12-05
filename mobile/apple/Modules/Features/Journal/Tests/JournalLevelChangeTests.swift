import CoreKit
import XCTest

@testable import JournalFeature

final class JournalLevelChangeTests: XCTestCase {

    // MARK: - Tests
    func testALongerPeriodMovesThePageUpAndAShorterOneDown() {
        let cases: [(from: JournalPeriodKind, to: JournalPeriodKind, change: JournalLevelChange?)] = [
            (.day, .month, .longer),
            (.month, .year, .longer),
            (.day, .year, .longer),
            (.year, .month, .shorter),
            (.year, .day, .shorter),
            (.month, .day, .shorter),
            (.day, .day, nil),
            (.month, .month, nil)
        ]
        for item in cases {
            XCTAssertEqual(
                JournalLevelChange(from: item.from, to: item.to),
                item.change,
                "\(item.from) to \(item.to)"
            )
        }
    }
}
