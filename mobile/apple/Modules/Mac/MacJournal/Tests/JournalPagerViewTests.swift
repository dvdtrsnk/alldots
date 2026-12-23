import AppKit
import CoreKit
@testable import MacJournal
import SwiftUI
import XCTest

@MainActor
final class JournalPagerViewTests: XCTestCase {

    // MARK: - Properties
    private let monday = JournalSelection(kind: .day, start: "2026-11-23")
    private let tuesday = JournalSelection(kind: .day, start: "2026-11-24")
    private let wednesday = JournalSelection(kind: .day, start: "2026-11-25")

    // MARK: - Turning
    func testAPeriodSelectedElsewhereTurnsThePageAndKeepsTheOneThatLeaves() {
        let pager = makePager()
        pager.paper?.scrolls[1].offset = 300
        pager.update(diary(tuesday, before: monday, after: wednesday))
        XCTAssertEqual(pager.slots.turning, .later)
        XCTAssertEqual(pager.slots.live, 2)
        XCTAssertEqual(pager.paper?.live, 2)
        XCTAssertEqual(pager.paper?.scrolls[1].offset, 300, "The page that leaves stays as it was scrolled")
    }

    func testASwipeTurnsBeforeTheDiaryFollowsAndOnlyOnce() {
        let pager = makePager()
        var turned: [Int] = []
        pager.onTurn = { turned.append($0) }
        pager.turn(1, speed: 0)
        XCTAssertEqual(turned, [1])
        XCTAssertEqual(pager.slots.live, 2)
        pager.update(diary(tuesday, before: monday, after: wednesday))
        XCTAssertEqual(pager.slots.live, 2, "The selection that follows is the same turn")
        pager.update(diary(wednesday, before: tuesday))
        XCTAssertEqual(pager.slots.live, 0, "The next one is another")
    }

    func testAPageReadAgainTurnsNothing() {
        let pager = makePager()
        var again = diary(monday, after: tuesday)
        again.inbox = [JournalInboxItem(id: "new")]
        pager.update(again)
        XCTAssertNil(pager.slots.turning)
        XCTAssertEqual(pager.slots.live, 1)
    }

    func testWithReduceMotionATurnIsOverAtOnce() {
        let pager = makePager()
        pager.strip.reducesMotion = true
        pager.update(diary(tuesday, before: monday, after: wednesday))
        XCTAssertNil(pager.slots.turning)
        XCTAssertEqual(pager.strip.shift, .zero)
        XCTAssertEqual(pager.slots.places[pager.slots.live], 0)
    }

    func testASwipeIsOneTurnWhenThePagesRestBeforeTheDiaryFollows() {
        let pager = makePager()
        pager.strip.reducesMotion = true
        pager.turn(1, speed: 0)
        XCTAssertNil(pager.slots.turning)
        let next = diary(tuesday, before: monday, after: wednesday)
        pager.update(next)
        XCTAssertEqual(pager.slots.live, 2, "The selection that follows is the same turn")
        XCTAssertEqual(pager.slots.content(of: 2, in: next)?.shown, tuesday)
        pager.update(diary(wednesday, before: tuesday))
        XCTAssertEqual(pager.slots.live, 0, "The next one is another")
    }

    // MARK: - Clicks
    func testThePageInViewTakesTheClicksWhileThePagesMove() throws {
        let pager = makePager()
        pager.update(diary(tuesday, before: monday, after: wednesday))
        pager.turn(-1, speed: 0)
        let place = NSView(frame: pager.frame)
        place.addSubview(pager)
        let hit = try XCTUnwrap(pager.hitTest(CGPoint(x: 300, y: 200)))
        XCTAssertTrue(hit.isDescendant(of: try XCTUnwrap(pager.hosts[pager.slots.live].superview)))
    }

    // MARK: - Helpers
    private func makePager() -> JournalPagerView {
        let pager = JournalPagerView(frame: CGRect(x: 0, y: 0, width: 600, height: 400))
        pager.paper = JournalPaper()
        pager.page = { _, _, _ in AnyView(Color.white) }
        pager.layoutSubtreeIfNeeded()
        pager.update(diary(monday, after: tuesday))
        return pager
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
