import CoreKit
@testable import MacJournal
import XCTest

final class JournalPagerSlotsTests: XCTestCase {

    // MARK: - Properties
    private let sunday = JournalSelection(kind: .day, start: "2026-11-22")
    private let monday = JournalSelection(kind: .day, start: "2026-11-23")
    private let tuesday = JournalSelection(kind: .day, start: "2026-11-24")
    private let wednesday = JournalSelection(kind: .day, start: "2026-11-25")
    private let november = JournalSelection(kind: .month, start: "2026-11-01")

    // MARK: - At rest
    func testTheLiveSlotShowsTheDiaryAndTheOthersThePeriodsBesideIt() {
        let slots = JournalPagerSlots()
        let state = diary(monday, before: sunday, after: tuesday)
        XCTAssertEqual(shown(slots, state), [sunday, monday, tuesday])
        XCTAssertEqual(shown(slots, diary(monday)), [nil, monday, nil], "Nothing beside it has been read")
    }

    // MARK: - A swipe, which turns before the diary follows
    func testASwipeKeepsBothPagesUntilTheDiaryFollows() {
        var slots = JournalPagerSlots()
        let old = diary(monday, before: sunday, after: tuesday)
        slots.begin(.later, from: old, to: nil)
        XCTAssertEqual(slots.live, 2)
        XCTAssertEqual(shown(slots, old), [nil, monday, tuesday])
        let new = diary(tuesday, before: monday, after: wednesday)
        slots.follow(new)
        XCTAssertEqual(shown(slots, new)[1...], [monday, tuesday])
        slots.settle()
        XCTAssertEqual(slots.places, [1, -1, 0])
        XCTAssertEqual(shown(slots, new), [wednesday, monday, tuesday])
    }

    func testASwipeToAPageNotReadYetShowsNothingUntilItIs() {
        var slots = JournalPagerSlots()
        let old = diary(monday)
        slots.begin(.later, from: old, to: nil)
        XCTAssertEqual(shown(slots, old), [nil, monday, nil], "Not Monday again")
        var waiting = old
        waiting.selection = tuesday
        slots.follow(waiting)
        XCTAssertEqual(shown(slots, waiting), [nil, monday, nil])
        let new = diary(tuesday)
        slots.follow(new)
        XCTAssertEqual(shown(slots, new), [nil, monday, tuesday])
    }

    func testTurningBackBeforeTheDiaryFollowedShowsThePageLeftFirst() {
        var slots = JournalPagerSlots()
        let start = diary(monday, before: sunday, after: tuesday)
        slots.begin(.later, from: start, to: nil)
        slots.settle()
        slots.begin(.earlier, from: start, to: nil)
        slots.settle()
        slots.follow(start)
        XCTAssertEqual(slots.live, 1)
        XCTAssertEqual(shown(slots, start)[1], monday)
    }

    // MARK: - A period selected elsewhere
    func testATurnToAPeriodFurtherAwayDoesNotBringTheNeighbour() {
        var slots = JournalPagerSlots()
        let old = diary(monday, before: sunday, after: tuesday)
        slots.begin(.later, from: old, to: wednesday)
        var waiting = old
        waiting.selection = wednesday
        slots.follow(waiting)
        XCTAssertEqual(shown(slots, waiting), [nil, monday, nil])
    }

    func testAMonthComesFromAboveOverTheDayThatLeaves() {
        var slots = JournalPagerSlots()
        let old = diary(monday, before: sunday, after: tuesday)
        slots.begin(.longer, from: old, to: november)
        let new = diary(november)
        slots.follow(new)
        XCTAssertEqual(slots.live, 0)
        XCTAssertEqual(shown(slots, new), [november, monday, nil])
        slots.settle()
        XCTAssertEqual(slots.places, [0, 1, -1])
        XCTAssertEqual(shown(slots, new), [november, nil, nil])
    }

    // MARK: - Ways
    func testTheWayFollowsTheAxis() {
        let cases: [(JournalSelection, JournalSelection, JournalTurnWay?)] = [
            (monday, tuesday, .later), (monday, sunday, .earlier), (monday, november, .longer),
            (november, monday, .shorter), (monday, monday, nil)
        ]
        for (old, new, way) in cases { XCTAssertEqual(JournalTurnWay(from: old, to: new), way) }
        let size = CGSize(width: 100, height: 50)
        XCTAssertEqual(JournalTurnWay.later.start(in: size), CGPoint(x: 100, y: 0))
        XCTAssertEqual(JournalTurnWay.longer.start(in: size), CGPoint(x: 0, y: -50))
    }

    // MARK: - Helpers
    private func shown(_ slots: JournalPagerSlots, _ state: JournalState) -> [JournalSelection?] {
        (0..<3).map { slots.content(of: $0, in: state)?.shown }
    }

    private func diary(
        _ shown: JournalSelection,
        before: JournalSelection? = nil,
        after: JournalSelection? = nil
    ) -> JournalState {
        JournalState(
            phase: .content,
            selection: shown,
            today: "2026-11-24",
            shown: shown,
            before: before.map { JournalPeriodContent(shown: $0) },
            after: after.map { JournalPeriodContent(shown: $0) }
        )
    }
}
