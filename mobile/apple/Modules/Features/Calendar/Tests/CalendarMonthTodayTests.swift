import XCTest

@testable import CalendarFeature

@MainActor
final class CalendarMonthTodayTests: XCTestCase {

    private let viewport = CGRect(x: 0, y: 200, width: 402, height: 674)

    func testTodayOpensOnlyWhenItsNumberIsOnTheScreen() {
        let cases: [(week: CGRect?, isShown: Bool, name: String)] = [
            (nil, false, "Not laid out"),
            (CGRect(x: 0, y: 400, width: 402, height: 328), true, "In the middle"),
            (CGRect(x: 0, y: 200, width: 402, height: 328), true, "At the top"),
            (CGRect(x: 0, y: 100, width: 402, height: 328), false, "Its number under the title"),
            (CGRect(x: 0, y: 740, width: 402, height: 328), true, "Its number just above the bars"),
            (CGRect(x: 0, y: 760, width: 402, height: 328), false, "Its number under the bars")
        ]
        for item in cases {
            XCTAssertEqual(
                CalendarMonthToday.isShown(week: item.week, viewport: viewport, bottomInset: 87),
                item.isShown,
                item.name
            )
        }
    }

    func testAWeekTheMonthTopLeavesOffTheScreenIsScrolledToItself() {
        XCTAssertTrue(CalendarMonthToday.fitsBelowMonthTop(index: 4, rowHeight: 69, room: 587))
        XCTAssertTrue(CalendarMonthToday.fitsBelowMonthTop(index: 1, rowHeight: 328, room: 587))
        XCTAssertFalse(CalendarMonthToday.fitsBelowMonthTop(index: 2, rowHeight: 328, room: 587))
    }
}
