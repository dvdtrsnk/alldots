import CoreKit
@testable import MacJournal
import XCTest

final class JournalMovingTests: XCTestCase {

    // MARK: - Direction
    func testAScrollIsSidewaysOrVerticalForGoodAfterItsFirstPoints() {
        var direction = JournalScrollDirection()
        XCTAssertEqual(direction.add(CGSize(width: 1, height: 1)), .undecided)
        XCTAssertEqual(direction.add(CGSize(width: -4, height: 1)), .sideways)
        XCTAssertEqual(direction.add(CGSize(width: 0, height: 90)), .sideways)
        XCTAssertEqual(direction.travel, CGSize(width: -3, height: 2))
        var other = JournalScrollDirection()
        XCTAssertEqual(other.add(CGSize(width: 3, height: 3)), .vertical)
    }

    // MARK: - Swipe
    func testASwipeTurnsPastAThirdOrAfterAFlickItsWay() {
        let cases: [(offset: CGFloat, width: CGFloat, speed: CGFloat, steps: Int?)] = [
            (-180, 1_200, 0, 1), (180, 1_200, 0, -1), (-170, 1_200, 0, nil), (-120, 300, 0, 1),
            (-20, 1_200, -600, 1), (20, 1_200, 600, -1), (-20, 1_200, 600, nil), (0, 1_200, 900, nil), (-500, 0, 0, nil)
        ]
        for (offset, width, speed, steps) in cases {
            XCTAssertEqual(JournalSwipeRule.steps(offset: offset, width: width, speed: speed), steps, "\(offset) \(speed)")
        }
    }

    func testFingersThatCaughtATurnGoToThePageTheirSpeedCarriesThemTo() {
        XCTAssertNil(JournalSwipeRule.steps(caught: -400, width: 1_000, speed: 0))
        XCTAssertEqual(JournalSwipeRule.steps(caught: -400, width: 1_000, speed: -1_000), 1)
        XCTAssertEqual(JournalSwipeRule.steps(caught: 600, width: 1_000, speed: 0), -1)
        XCTAssertNil(JournalSwipeRule.steps(caught: 600, width: 0, speed: 0))
    }

    func testTheSpeedIsThatOfTheLastTenthOfASecond() {
        var samples = JournalSpeedSamples()
        samples.add(0, at: 0)
        samples.add(100, at: 1)
        samples.add(120, at: 1.05)
        XCTAssertEqual(samples.speed(at: 1.05), 400, accuracy: 0.01)
        XCTAssertEqual(samples.speed(at: 2), 0, "The fingers stood still before they lifted")
    }

    // MARK: - Path
    func testTheWayDownLeadsBackToTheDayThePersonCameFrom() {
        var path = JournalPath()
        let day = JournalSelection(kind: .day, start: "2026-10-16")
        let month = JournalSelection(kind: .month, start: "2026-10-01")
        let year = JournalSelection(kind: .year, start: "2026-01-01")
        path.follow(day)
        XCTAssertEqual(path.longer(than: day), month)
        XCTAssertEqual(path.longer(than: month), year)
        XCTAssertNil(path.longer(than: year))
        XCTAssertEqual(path.shorter(than: year, today: "2026-12-21"), month)
        XCTAssertEqual(path.shorter(than: month, today: "2026-12-21"), day)
        XCTAssertNil(path.shorter(than: day, today: "2026-12-21"))
    }

    func testTheWayDownIntoAnotherPeriodLeadsToTodayOrToItsStart() {
        var path = JournalPath()
        path.follow(JournalSelection(kind: .day, start: "2024-10-16"))
        let december = JournalSelection(kind: .month, start: "2026-12-01")
        XCTAssertEqual(path.shorter(than: december, today: "2026-12-21")?.start, "2026-12-21")
        XCTAssertEqual(path.shorter(than: december, today: "2027-01-02")?.start, "2026-12-01")
        let year = JournalSelection(kind: .year, start: "2026-01-01")
        XCTAssertEqual(path.shorter(than: year, today: "2026-12-21")?.start, "2026-12-01")
        XCTAssertEqual(path.shorter(than: year, today: "2027-01-02")?.start, "2026-01-01")
    }

    // MARK: - Page refs
    func testAPageOfAnyKindSelectsThePeriodThatShowsIt() {
        let cases: [(JournalPeriodKind, String, JournalPeriodKind, String)] = [
            (.day, "2026-10-16", .day, "2026-10-16"), (.month, "2026-10", .month, "2026-10-01"),
            (.year, "2026", .year, "2026-01-01"), (.quarter, "2026-Q4", .year, "2026-01-01"),
            (.week, "2026-W42", .month, "2026-10-01"), (.week, "2026-W53", .month, "2026-12-01"),
            (.week, "2027-W01", .month, "2027-01-01"), (.week, "2020-W01", .month, "2020-01-01")
        ]
        for (kind, period, shownKind, start) in cases {
            let selection = JournalPageRef(kind: kind, period: period).selection
            XCTAssertEqual(selection, JournalSelection(kind: shownKind, start: start), period)
        }
        XCTAssertNil(JournalPageRef(kind: .day, period: "2026-10").selection)
        XCTAssertNil(JournalPageRef(kind: .week, period: "nonsense").selection)
    }

    func testAPeriodOfTheAxisNamesItsPage() {
        XCTAssertEqual(JournalPageRef(JournalSelection(kind: .day, start: "2026-10-16")).period, "2026-10-16")
        XCTAssertEqual(JournalPageRef(JournalSelection(kind: .month, start: "2026-10-01")).period, "2026-10")
        XCTAssertEqual(JournalPageRef(JournalSelection(kind: .year, start: "2026-01-01")).period, "2026")
    }
}
