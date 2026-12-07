import XCTest

@testable import CalendarFeature

@MainActor
final class CalendarDayScrollTests: XCTestCase {

    func testBeforeAnyReportTheRestingDayShowsWithItsHeight() {
        let scroll = CalendarDayScroll()
        scroll.measure(allDay: 40, of: "2026-12-07")
        XCTAssertEqual(scroll.visibleDay(resting: "2026-12-07"), "2026-12-07")
        XCTAssertEqual(
            scroll.visibleAllDayHeights(resting: "2026-12-07"), CalendarAllDayEdge(first: 40, second: 40, split: 1)
        )
        XCTAssertNil(scroll.place(of: "2026-12-07"))
    }

    func testAnUnmeasuredDayHasNoHeight() {
        XCTAssertEqual(CalendarDayScroll().allDayHeight(of: "2026-12-07"), 0)
    }

    func testWhileThePagesMoveEachDayLiesWithItsPageAndKeepsItsHeight() {
        let scroll = CalendarDayScroll()
        scroll.measure(allDay: 40, of: "2026-12-07")
        scroll.measure(allDay: 0.5, of: "2026-12-08")
        scroll.update(leading: "2026-12-07", trailing: "2026-12-08", progress: 0.25)
        XCTAssertEqual(scroll.place(of: "2026-12-07"), -0.25)
        XCTAssertEqual(scroll.place(of: "2026-12-08"), 0.75)
        XCTAssertNil(scroll.place(of: "2026-12-09"), "Not in view")
        XCTAssertEqual(
            scroll.visibleAllDayHeights(resting: "2026-12-08"), CalendarAllDayEdge(first: 40, second: 0.5, split: 0.75)
        )
        XCTAssertEqual(scroll.visibleDay(resting: "2026-12-08"), "2026-12-07", "Most of the first page is in view")
        scroll.update(leading: "2026-12-07", trailing: "2026-12-08", progress: 0.75)
        XCTAssertEqual(scroll.visibleDay(resting: "2026-12-07"), "2026-12-08")
    }

    func testAtRestTheSecondPageIsOutOfView() {
        let scroll = CalendarDayScroll()
        scroll.measure(allDay: 40, of: "2026-12-08")
        scroll.measure(allDay: 10, of: "2026-12-09")
        scroll.update(leading: "2026-12-08", trailing: "2026-12-09", progress: 0)
        XCTAssertEqual(scroll.place(of: "2026-12-08"), 0)
        XCTAssertNil(scroll.place(of: "2026-12-09"))
        XCTAssertEqual(
            scroll.visibleAllDayHeights(resting: "2026-12-08"), CalendarAllDayEdge(first: 40, second: 40, split: 1)
        )
    }

    func testWhileTwoAreasOfTheSameHeightAreInViewTheEdgeIsTheRestingOne() {
        let scroll = CalendarDayScroll()
        scroll.measure(allDay: 40, of: "2026-12-07")
        scroll.measure(allDay: 40, of: "2026-12-08")
        scroll.update(leading: "2026-12-07", trailing: "2026-12-08", progress: 0.3)
        XCTAssertTrue(scroll.isMoving)
        XCTAssertEqual(
            scroll.visibleAllDayHeights(resting: "2026-12-07"), CalendarAllDayEdge(first: 40, second: 40, split: 1)
        )
    }

    func testAMeasureDuringAMoveMovesTheEdge() {
        let scroll = CalendarDayScroll()
        scroll.update(leading: "2026-12-07", trailing: "2026-12-08", progress: 0.5)
        scroll.measure(allDay: 30, of: "2026-12-08")
        XCTAssertEqual(
            scroll.visibleAllDayHeights(resting: "2026-12-07"), CalendarAllDayEdge(first: 0, second: 30, split: 0.5)
        )
        scroll.update(leading: "2026-12-07", trailing: "2026-12-08", progress: 0)
        XCTAssertFalse(scroll.isMoving)
        XCTAssertEqual(
            scroll.visibleAllDayHeights(resting: "2026-12-07"), CalendarAllDayEdge(first: 0, second: 0, split: 1)
        )
    }

    func testAMeasureReplacesTheDaysHeight() {
        let scroll = CalendarDayScroll()
        scroll.measure(allDay: 40, of: "2026-12-07")
        scroll.measure(allDay: 70, of: "2026-12-07")
        XCTAssertEqual(scroll.allDayHeight(of: "2026-12-07"), 70)
    }
}

final class CalendarAllDayEdgeTests: XCTestCase {

    func testTheEdgeShiftsBothSidesAndKnowsItsHighest() {
        let edge = CalendarAllDayEdge(first: 10, second: 30, split: 0.4).shifted(by: -5)
        XCTAssertEqual(edge, CalendarAllDayEdge(first: 5, second: 25, split: 0.4))
        XCTAssertEqual(edge.highest, 25)
    }
}
