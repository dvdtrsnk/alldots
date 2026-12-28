@testable import DesignSystem
import XCTest

final class EdgeScrollTests: XCTestCase {

    func testThePageScrollsOnlyNearItsEdgesFasterTheDeeperTheFinger() {
        let cases: [(finger: CGFloat, speed: CGFloat)] = [
            (400, 0),
            (160, 0),
            (640, 0),
            (130, -225),
            (100, -900),
            (40, -900),
            (670, 225),
            (700, 900),
            (900, 900)
        ]
        for (finger, speed) in cases {
            XCTAssertEqual(EdgeScroll.speed(at: finger, top: 100, bottom: 700), speed, accuracy: 0.001, "\(finger)")
        }
    }
}
