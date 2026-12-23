import CoreGraphics
import CoreKit
@testable import MacSleep
import XCTest

final class DialGrabTests: XCTestCase {

    private let geometry = DialGeometry(size: 300, stepMinutes: 5)
    /// 23:00 to 6:45.
    private let draft = SleepDraft(
        planId: "p", isNew: false, wakeDays: [1], takenDays: [], bedMinutes: 1_380, wakeMinutes: 405,
        durationMinutes: 465, goalDifferenceMinutes: 15, meetsGoal: true, alarm: true, canSave: false,
        canDelete: true, stepMinutes: 5
    )

    /// The point on the track at `minutes`.
    private func point(_ minutes: Double) -> CGPoint {
        let offset = geometry.offset(minutes: minutes, radius: geometry.snakeRadius)
        return CGPoint(x: geometry.radius + offset.width, y: geometry.radius + offset.height)
    }

    func testAnEndTheBodyAndTheEmptyTrackAreToldApart() {
        let cases: [(Double, SleepDialHandle?)] = [(1_380, .bed), (405, .wake), (120, .whole), (900, nil)]
        for (minutes, handle) in cases {
            let grab = DialGrab.start(at: point(minutes), geometry: geometry, draft: draft)
            XCTAssertEqual(grab?.handle, handle, "\(minutes)")
        }
        XCTAssertNil(DialGrab.start(at: CGPoint(x: 150, y: 150), geometry: geometry, draft: draft), "the face")
    }

    func testTheHeldPartKeepsItsDistanceToThePointerAndSendsOncePerStep() {
        var grab = DialGrab.start(at: point(1_384), geometry: geometry, draft: draft)
        XCTAssertEqual(grab?.target(at: point(1_414), geometry: geometry), 1_410)
        XCTAssertEqual(grab?.move(to: 1_410, stepMinutes: 5), 1_410)
        XCTAssertNil(grab?.move(to: 1_411, stepMinutes: 5))
        XCTAssertEqual(grab?.move(to: 1_414, stepMinutes: 5), 1_414)
    }
}
