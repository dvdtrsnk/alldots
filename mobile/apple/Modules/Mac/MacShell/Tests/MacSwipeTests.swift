import CoreGraphics
@testable import MacShell
import XCTest

final class MacSwipeTests: XCTestCase {

    private struct Case {

        let moves: [CGSize]
        let direction: MacSwipe.Direction?
        let progress: CGFloat
    }

    func testItsFirstPointsDecideWhatASwipeIs() {
        let cases = [
            Case(moves: [CGSize(width: 3, height: 0)], direction: nil, progress: 0),
            Case(moves: [CGSize(width: 45, height: 2)], direction: .back, progress: 0.5),
            Case(moves: [CGSize(width: -90, height: 2)], direction: .forward, progress: 1),
            // Up and down at the start stays a scroll, however far to the side it goes then.
            Case(moves: [CGSize(width: 2, height: 9), CGSize(width: 200, height: 0)], direction: nil, progress: 0),
            // Fingers that come back take the swipe back.
            Case(moves: [CGSize(width: 90, height: 0), CGSize(width: -90, height: 0)], direction: .back, progress: 0)
        ]
        for expected in cases {
            var swipe = MacSwipe()
            expected.moves.forEach { swipe.move($0) { _ in true } }
            XCTAssertEqual(swipe.direction, expected.direction, "\(expected.moves)")
            XCTAssertEqual(swipe.progress, expected.progress, accuracy: 0.001, "\(expected.moves)")
        }
    }

    func testASwipeTowardsNothingStaysAScroll() {
        var swipe = MacSwipe()
        swipe.move(CGSize(width: 120, height: 0)) { $0 == .forward }
        XCTAssertNil(swipe.direction)
    }
}
