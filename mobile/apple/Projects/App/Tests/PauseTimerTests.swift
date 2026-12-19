import Foundation
import XCTest

@testable import Alldots

/// The countdown of a pause at the moments a test reads it.
final class PauseTimerTests: XCTestCase {

    private let start = Date(timeIntervalSince1970: 1_800_000_000)

    // MARK: - Reading
    func testTheCountdownReadsRemainingProgressAndPhaseAtEachMoment() {
        let timer = PauseTimer(startedAt: start, duration: 15)
        let cases: [(offset: TimeInterval, remaining: Int, phase: PauseTimer.Phase)] = [
            (-3, 15, .counting),
            (0, 15, .counting),
            (0.2, 15, .counting),
            (1, 14, .counting),
            (7.5, 8, .counting),
            (14.9, 1, .counting),
            (15, 0, .ready),
            (40, 0, .ready)
        ]
        for (offset, remaining, phase) in cases {
            let now = start.addingTimeInterval(offset)
            XCTAssertEqual(timer.remaining(at: now), remaining, "remaining at \(offset)")
            let progress = min(1, max(0, offset) / 15)
            XCTAssertEqual(timer.progress(at: now), progress, accuracy: 0.0001, "progress at \(offset)")
            XCTAssertEqual(timer.phase(at: now), phase, "phase at \(offset)")
        }
    }

    func testAWaitOfNoSecondsIsOverAtOnce() {
        let timer = PauseTimer(startedAt: start, duration: 0)
        XCTAssertEqual(timer.remaining(at: start), 0)
        XCTAssertEqual(timer.progress(at: start), 1)
        XCTAssertEqual(timer.phase(at: start), .ready)
    }

    // MARK: - Recording
    func testTheRecordedWaitIsTheWholeSecondsThatPassedAndNeverMoreThanTheServerTakes() {
        let timer = PauseTimer(startedAt: start, duration: 15)
        let cases: [(offset: TimeInterval, waited: Int)] = [
            (-5, 0), (0, 0), (0.9, 0), (4.99, 4), (15, 15), (95, 95), (500_000, 86_400)
        ]
        for (offset, waited) in cases {
            XCTAssertEqual(timer.waited(at: start.addingTimeInterval(offset)), waited, "waited at \(offset)")
        }
    }
}
