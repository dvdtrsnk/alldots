import XCTest

@testable import CalendarFeature

final class CalendarMonthZoomTests: XCTestCase {

    // MARK: - Density
    func testTheHeightDecidesWhatADayShows() {
        XCTAssertEqual(CalendarMonthZoom.density(69), .compact)
        XCTAssertEqual(CalendarMonthZoom.density(88.9), .compact)
        XCTAssertEqual(CalendarMonthZoom.density(89), .stacked)
        XCTAssertEqual(CalendarMonthZoom.density(118.9), .stacked)
        XCTAssertEqual(CalendarMonthZoom.density(119), .details)
        XCTAssertEqual(CalendarMonthZoom.density(345), .details)
    }

    // MARK: - Pinched
    func testTheHeightFollowsTheVerticalDistanceOneToOne() {
        XCTAssertEqual(CalendarMonthZoom.pinched(from: 69, startDistance: 100, distance: 200), 138)
        XCTAssertEqual(CalendarMonthZoom.pinched(from: 200, startDistance: 100, distance: 50), 100)
    }

    func testAPinchStopsAtTheCompactAndTheLargestHeight() {
        XCTAssertEqual(CalendarMonthZoom.pinched(from: 89, startDistance: 100, distance: 10), 69)
        XCTAssertEqual(CalendarMonthZoom.pinched(from: 300, startDistance: 100, distance: 400), 345)
    }

    func testFingersThatBeganLevelCloseTheMonth() {
        XCTAssertEqual(CalendarMonthZoom.pinched(from: 252, startDistance: 0, distance: 0), 69)
        XCTAssertEqual(CalendarMonthZoom.pinched(from: 252, startDistance: 0, distance: 40), 69)
    }

    // MARK: - Anchor
    func testTheAnchorLiesHigherAboveTheFingersOnADetailedWeek() {
        XCTAssertEqual(CalendarMonthZoom.anchorLift(startHeight: 69), 107)
        XCTAssertEqual(CalendarMonthZoom.anchorLift(startHeight: 89), 107)
        XCTAssertEqual(CalendarMonthZoom.anchorLift(startHeight: 119), 134)
        XCTAssertEqual(CalendarMonthZoom.anchorLift(startHeight: 328), 134)
    }

    // MARK: - Settling
    func testASettlingWeekStartsSlowlyAndIsNearlyStillInAFifthOfASecond() {
        XCTAssertEqual(CalendarMonthZoom.settled(after: 0), 0)
        XCTAssertEqual(CalendarMonthZoom.settled(after: 1.0 / 60), 0.07, accuracy: 0.01)
        XCTAssertEqual(CalendarMonthZoom.settled(after: 0.1), 0.74, accuracy: 0.01)
        XCTAssertGreaterThan(CalendarMonthZoom.settled(after: 0.2), 0.96)
        XCTAssertEqual(CalendarMonthZoom.settled(after: 0.5), 1, "It ends")
    }

    // MARK: - Resting
    func testACompactOrStackedWeekRestsAtItsOneHeight() {
        XCTAssertEqual(CalendarMonthZoom.resting(72), 69)
        XCTAssertEqual(CalendarMonthZoom.resting(88), 69)
        XCTAssertEqual(CalendarMonthZoom.resting(92), 89)
        XCTAssertEqual(CalendarMonthZoom.resting(116), 89)
    }

    func testADetailedWeekRestsAtTheWholeLineBelow() {
        XCTAssertEqual(CalendarMonthZoom.resting(121), 119)
        XCTAssertEqual(CalendarMonthZoom.resting(143), 138)
        XCTAssertEqual(CalendarMonthZoom.resting(213), 195)
        XCTAssertEqual(CalendarMonthZoom.resting(282), 271)
        XCTAssertEqual(CalendarMonthZoom.resting(345), 328, "The largest height rests a line lower")
    }

    func testAStoredHeightIsMadeOneAWeekRestsAt() {
        XCTAssertEqual(CalendarMonthZoom.restored(0), 69)
        XCTAssertEqual(CalendarMonthZoom.restored(500), 328)
        XCTAssertEqual(CalendarMonthZoom.restored(200), 195)
        XCTAssertEqual(CalendarMonthZoom.restored(.nan), 69)
        XCTAssertEqual(CalendarMonthZoom.restored(.infinity), 69)
    }

    func testTheStoredHeightIsReadOrCompactWithoutOne() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "CalendarMonthZoomTests"))
        defaults.removePersistentDomain(forName: "CalendarMonthZoomTests")
        defer { defaults.removePersistentDomain(forName: "CalendarMonthZoomTests") }
        XCTAssertEqual(CalendarMonthZoom.storedHeight(in: defaults), 69)
        defaults.set(252.0, forKey: CalendarMonthZoom.storageKey)
        XCTAssertEqual(CalendarMonthZoom.storedHeight(in: defaults), 252)
    }

    // MARK: - Day fit
    func testADayShowsEveryItemThatFitsAndCountsTheRest() {
        XCTAssertEqual(CalendarDayFit.count(2, room: 38, line: 19, more: 12), 2, "Both fit, nothing to count")
        XCTAssertEqual(CalendarDayFit.count(5, room: 65, line: 19, more: 12), 2, "Room is kept for the count")
        XCTAssertEqual(CalendarDayFit.count(5, room: 5, line: 19, more: 12), 0)
        XCTAssertEqual(CalendarDayFit.count(0, room: 100, line: 19, more: 12), 0)
    }

    func testTheSpareRoomLetsTheFirstItemsGrowWhole() {
        XCTAssertEqual(CalendarDayFit.whole(2, spare: 46, growth: 27), 1)
        XCTAssertEqual(CalendarDayFit.whole(2, spare: 84, growth: 27), 2, "No more than are shown")
        XCTAssertEqual(CalendarDayFit.whole(2, spare: 0, growth: 27), 0)
        XCTAssertEqual(CalendarDayFit.whole(2, spare: -10, growth: 27), 0)
    }
}
