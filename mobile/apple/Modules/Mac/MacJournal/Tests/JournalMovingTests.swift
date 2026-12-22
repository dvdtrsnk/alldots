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
        let wide: [(offset: CGFloat, speed: CGFloat, steps: Int?)] = [
            (-180, 0, 1), (180, 0, -1), (-170, 0, nil), (-20, -600, 1), (20, 600, -1), (-20, 600, nil), (0, 900, nil)
        ]
        for (offset, speed, steps) in wide {
            let turn = JournalSwipeRule.steps(offset: offset, width: 1_200, speed: speed)
            XCTAssertEqual(turn, steps, "\(offset) at \(speed)")
        }
        XCTAssertEqual(JournalSwipeRule.steps(offset: -120, width: 300, speed: 0), 1, "A third of a narrow page")
        XCTAssertNil(JournalSwipeRule.steps(offset: -500, width: 0, speed: 0))
    }

    func testFingersThatCaughtATurnGoToThePageTheirSpeedCarriesThemTo() {
        XCTAssertNil(JournalSwipeRule.steps(caught: -400, width: 1_000, speed: 0))
        XCTAssertEqual(JournalSwipeRule.steps(caught: -400, width: 1_000, speed: -400), nil)
        XCTAssertEqual(JournalSwipeRule.steps(caught: 0, width: 1_400, speed: -600), 1, "A second flick turns on")
        XCTAssertEqual(JournalSwipeRule.steps(caught: 600, width: 1_000, speed: 0), -1)
        XCTAssertEqual(JournalSwipeRule.steps(caught: -480, width: 1_000, speed: -300), 1)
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

    // MARK: - Draft
    @MainActor
    func testACaptureThatWentThroughLeavesWhatWasTypedSince() {
        let draft = JournalCaptureDraft()
        draft.text = "milk"
        draft.submitted = "milk"
        draft.captured()
        XCTAssertEqual(draft.text, "")
        draft.submitted = "bread"
        draft.text = "bread and butter"
        draft.captured()
        XCTAssertEqual(draft.text, " and butter")
        draft.submitted = "tea"
        draft.text = "coffee"
        draft.captured()
        XCTAssertEqual(draft.text, "coffee")
    }

    // MARK: - Inbox
    @MainActor
    func testALongInboxStartsWithItsLatestItems() {
        XCTAssertEqual([0, 12, 13, 47].map(JournalInboxSection.hiddenCount), [0, 0, 5, 39])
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
        let cases: [(JournalPeriodKind, String, JournalSelection)] = [
            (.day, "2026-10-16", JournalSelection(kind: .day, start: "2026-10-16")),
            (.month, "2026-10", JournalSelection(kind: .month, start: "2026-10-01")),
            (.year, "2026", JournalSelection(kind: .year, start: "2026-01-01")),
            (.quarter, "2026-Q4", JournalSelection(kind: .year, start: "2026-01-01")),
            (.week, "2026-W42", JournalSelection(kind: .month, start: "2026-10-01")),
            (.week, "2026-W53", JournalSelection(kind: .month, start: "2026-12-01")),
            (.week, "2027-W01", JournalSelection(kind: .month, start: "2027-01-01")),
            (.week, "2020-W01", JournalSelection(kind: .month, start: "2020-01-01"))
        ]
        for (kind, period, selection) in cases {
            XCTAssertEqual(JournalPageRef(kind: kind, period: period).selection, selection, period)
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
