import Foundation
import XCTest

@testable import Alldots

/// The launch animation at the moments that matter: it begins as the launch screen of the system, draws the letter of
/// the app icon and ends with it.
final class LaunchAnimationTests: XCTestCase {

    // MARK: - Timeline
    /// The first frame is the launch screen: the gold dot at its size and nothing else.
    func testTheAnimationBeginsAsTheLaunchScreen() {
        XCTAssertEqual(LaunchTimeline.goldScale(at: 0), 1, accuracy: 0.0001)
        XCTAssertEqual(LaunchTimeline.calmLetter(at: 0), 0)
        for dot in LaunchDotGrid.dots {
            XCTAssertEqual(LaunchTimeline.dotArrival(distance: dot.distance, at: 0), 0)
        }
    }

    /// Nothing of the letter has begun before its time, not even by a rounding error: a dot takes the colour of its leg
    /// as soon as it has grown at all.
    func testTheLetterHasNotBegunBeforeItsTime() {
        for place in stride(from: 0.0, through: 1, by: 0.125) {
            XCTAssertEqual(LaunchTimeline.dotGrowth(place: place, at: 0.5), 0, "growth at \(place)")
            XCTAssertEqual(LaunchTimeline.legWidth(place: place, at: 0.5), 0, "width at \(place)")
        }
    }

    /// The logo at rest is finished: full legs with their light edge, and none of the dots of the paper left.
    func testTheLogoIsFinishedAtRest() {
        for place in stride(from: 0.0, through: 1, by: 0.05) {
            let width = LaunchTimeline.legWidth(place: place, at: LaunchTimeline.rest)
            XCTAssertEqual(width, 1, accuracy: 0.0001, "width at \(place)")
        }
        XCTAssertEqual(LaunchTimeline.edgeLight(at: LaunchTimeline.rest), 1, accuracy: 0.0001)
        XCTAssertEqual(LaunchTimeline.goldScale(at: LaunchTimeline.rest), 1, accuracy: 0.0001)
        XCTAssertEqual(LaunchTimeline.calmLetter(at: LaunchTimeline.calmRest), 1, accuracy: 0.0001)
        for dot in LaunchDotGrid.dots {
            let remainder = LaunchTimeline.dotRemainder(distance: dot.distance, at: LaunchTimeline.rest)
            XCTAssertEqual(remainder, 0, accuracy: 0.0001)
        }
    }

    /// The legs fill where the stroke has been, so the moment it passes a place must be the one it is there.
    func testAPlaceIsPassedWhenTheHeadOfTheStrokeIsThere() {
        for place in stride(from: 0.0, through: 1, by: 0.125) {
            let head = LaunchTimeline.strokeHead(at: LaunchTimeline.strokePasses(place))
            XCTAssertEqual(head, place, accuracy: 0.0001)
        }
    }

    // MARK: - Letter
    /// A leg has no width before the stroke reaches it: its outline lies on its axis.
    func testALegWithoutWidthIsItsAxis() {
        let outline = LaunchLetter.outline(of: .right) { _ in 0 }
        let axisWidth = LaunchLetter.foot.x - LaunchLetter.top.x
        let axisHeight = LaunchLetter.foot.y - LaunchLetter.top.y
        XCTAssertFalse(outline.isEmpty)
        for point in outline {
            let across = (point.x - LaunchLetter.top.x) / axisWidth
            let down = (point.y - LaunchLetter.top.y) / axisHeight
            XCTAssertEqual(across, down, accuracy: 0.0001)
        }
    }

    /// At full width the right leg is the outline of the icon, and the left one its mirror image.
    func testTheLegsAtFullWidthAreTheLegsOfTheIcon() throws {
        let right = LaunchLetter.outline(of: .right) { _ in 1 }
        let left = LaunchLetter.outline(of: .left) { _ in 1 }
        let start = try XCTUnwrap(right.first)
        XCTAssertEqual(start.x, 833.15, accuracy: 0.01)
        XCTAssertEqual(start.y, 756.63, accuracy: 0.01)
        XCTAssertEqual(try XCTUnwrap(right.map(\.y).min()), 188, accuracy: 1)
        XCTAssertEqual(try XCTUnwrap(right.map(\.y).max()), 829.2, accuracy: 1)
        XCTAssertEqual(left.count, right.count)
        for (mirrored, point) in zip(left, right) {
            XCTAssertEqual(mirrored.x, LaunchLetter.side - point.x, accuracy: 0.0001)
            XCTAssertEqual(mirrored.y, point.y, accuracy: 0.0001)
        }
    }

    // MARK: - Flight of the gold dot
    /// The dot starts from its place in the logo and covers its target exactly, however large it was drawn.
    @MainActor
    func testTheGoldDotFliesFromTheLogoOntoItsTarget() {
        let logo = CGRect(x: 0, y: 200, width: 400, height: 480)
        let target = CGRect(x: 340, y: 810, width: 23, height: 23)
        // 186 of the logo's 1024 units below its middle.
        let start = CGPoint(x: 200, y: 440 + 186 * LaunchDotGrid.logoSide / 1_024)
        for scale in [1, 1.045] {
            let flight = LaunchDot.flight(from: logo, scale: scale, to: target)
            XCTAssertEqual(start.x + flight.offset.width, target.midX, accuracy: 0.0001)
            XCTAssertEqual(start.y + flight.offset.height, target.midY, accuracy: 0.0001)
            XCTAssertEqual(LaunchDot.diameter * scale * flight.scale, target.width, accuracy: 0.0001)
        }
    }

    @MainActor
    func testTheGoldDotStaysInTheLogoWithoutATarget() {
        let flight = LaunchDot.flight(from: CGRect(x: 0, y: 0, width: 400, height: 480), scale: 1.045, to: nil)
        XCTAssertEqual(flight.offset, .zero)
        XCTAssertEqual(flight.scale, 1)
    }

    // MARK: - Dots
    /// The stroke goes through nine dots of the grid, which lie on the letter without being moved.
    func testNineDotsOfTheGridLieOnTheLetter() {
        let onLetter = LaunchDotGrid.dots.filter { $0.place != nil }
        XCTAssertEqual(onLetter.count, 9)
        for dot in onLetter {
            guard let place = dot.place else { continue }
            let point = LaunchLetter.point(at: place)
            XCTAssertEqual(dot.center.x, point.x, accuracy: 0.0001)
            XCTAssertEqual(dot.center.y, point.y, accuracy: 0.0001)
        }
    }

    /// The gold dot takes the place of a dot of the grid, so none is drawn under it.
    func testNoDotOfTheGridIsUnderTheGoldOne() {
        let radius = 17.2
        for dot in LaunchDotGrid.dots {
            XCTAssertGreaterThan(dot.distance, radius)
            XCTAssertLessThanOrEqual(dot.distance, LaunchDotGrid.reach)
        }
    }
}
