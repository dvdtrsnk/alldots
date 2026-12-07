import XCTest

@testable import CalendarFeature

@MainActor
final class CalendarDayTitleTests: XCTestCase {

    func testTheScrollTakesTheDaysInViewAndHowFarTheSecondCameIn() {
        let scroll = CalendarDayTitle.Scroll()
        XCTAssertNil(scroll.leading)
        XCTAssertNil(scroll.trailing)
        scroll.update(leading: "2026-12-07", trailing: "2026-12-08", progress: 0.25)
        XCTAssertEqual(scroll.leading, "2026-12-07")
        XCTAssertEqual(scroll.trailing, "2026-12-08")
        XCTAssertEqual(scroll.progress, 0.25)
    }
}
