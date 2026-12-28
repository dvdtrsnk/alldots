@testable import MacCalendar
import XCTest

@MainActor
final class CalendarGridViewTests: XCTestCase {

    func testAnItemLeavesTheGridAtASideAndOverTheTopButNotAtItsEdgeOrBelow() {
        let grid = CalendarGridView(frame: CGRect(x: 0, y: 0, width: 700, height: 500))
        for point in [CGPoint(x: -13, y: 200), CGPoint(x: 713, y: 200), CGPoint(x: 300, y: -21)] {
            XCTAssertTrue(grid.isOutside(point), "\(point)")
        }
        let kept = [
            CGPoint(x: 300, y: 200), CGPoint(x: -5, y: 200), CGPoint(x: 300, y: -15), CGPoint(x: 300, y: 540)
        ]
        for point in kept {
            XCTAssertFalse(grid.isOutside(point), "\(point)")
        }
    }
}
