import XCTest

@testable import DesignSystem

final class TaskMarkTapRuleTests: XCTestCase {

    private let start = Date(timeIntervalSinceReferenceDate: 1_000)

    func testAFirstTapToggles() {
        XCTAssertEqual(TaskMarkTapRule.tap(previous: nil, now: start), .toggle)
    }

    func testASecondTapRightAfterTheFirstSkips() {
        let second = start.addingTimeInterval(TaskMarkTapRule.quickWindow / 2)
        XCTAssertEqual(TaskMarkTapRule.tap(previous: start, now: second), .skip)
    }

    func testATapAfterTheWindowToggles() {
        let late = start.addingTimeInterval(TaskMarkTapRule.quickWindow)
        XCTAssertEqual(TaskMarkTapRule.tap(previous: start, now: late), .toggle)
    }
}
