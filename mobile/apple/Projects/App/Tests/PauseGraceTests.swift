import XCTest

@testable import Alldots

/// The few seconds in which a pause before an app lets the person through to it, over a clock the test moves.
@MainActor
final class PauseGraceTests: XCTestCase {

    func testItIsClosedUntilItIsOpened() {
        let grace = PauseGrace(now: ManualClock().now)
        XCTAssertFalse(grace.isOpen(for: "Instagram"))
        XCTAssertFalse(grace.take(for: "Instagram"))
    }

    func testItStaysOpenForTheWindowAndThenCloses() {
        let clock = ManualClock()
        let grace = PauseGrace(window: 8, now: clock.now)
        grace.open(for: "Instagram")
        let moments: [(after: TimeInterval, open: Bool)] = [(0, true), (4, true), (7.9, true), (8, false), (600, false)]
        var elapsed: TimeInterval = 0
        for (after, open) in moments {
            clock.advance(by: after - elapsed)
            elapsed = after
            XCTAssertEqual(grace.isOpen(for: "Instagram"), open, "after \(after) s")
        }
    }

    func testOpeningAgainStartsTheWindowAgain() {
        let clock = ManualClock()
        let grace = PauseGrace(window: 8, now: clock.now)
        grace.open(for: "Instagram")
        clock.advance(by: 6)
        grace.open(for: "Instagram")
        clock.advance(by: 6)
        XCTAssertTrue(grace.isOpen(for: "Instagram"), "12 s after the first opening, 6 s after the second")
    }

    func testTheWindowBelongsToOneAppWhateverItsSpellingAndIsUsedUpOnce() {
        let grace = PauseGrace(now: ManualClock().now)
        grace.open(for: "Instagram")

        XCTAssertFalse(grace.take(for: "TikTok"))
        XCTAssertTrue(grace.take(for: "  INSTAGRAM "))
        XCTAssertFalse(grace.take(for: "Instagram"), "The first run used it up")
    }

    func testTheWindowIsKeptInMemoryOnly() {
        // Another instance, as another process would have, knows nothing of it: nothing is stored.
        let clock = ManualClock()
        PauseGrace(now: clock.now).open(for: "Instagram")
        XCTAssertFalse(PauseGrace(now: clock.now).isOpen(for: "Instagram"))
    }
}
