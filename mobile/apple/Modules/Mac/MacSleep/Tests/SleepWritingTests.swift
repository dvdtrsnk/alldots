import CoreKit
import MacKit
@testable import MacSleep
import XCTest

/// How the sleep pages write their changes.
@MainActor
final class SleepWritingTests: XCTestCase {

    func testAChangeOfTheSettingsIsWrittenAtOnceAndOutlivesItsPage() async {
        let model = ScriptedSleepScreenModel(state: SleepState(phase: .ready, saving: true))
        weak var kept: SleepStore?
        do {
            let store = SleepStore(model)
            kept = store
            store.setting(.pickSound(.birds))
        }
        XCTAssertEqual(model.actions, [.pickSound(.birds), .commitSettings])
        try? await Task.sleep(for: .milliseconds(200))
        XCTAssertNotNil(kept)
        model.publish(SleepState(phase: .ready))
        await until { kept == nil }
        XCTAssertNil(kept)
    }

    func testAChangeThatWasNotSavedIsSaidWithItsReason() throws {
        XCTAssertNil(SleepState(phase: .ready).failureText)
        let offline = try XCTUnwrap(SleepState(saveFailed: true, saveFailure: .unavailable).failureText)
        let refused = try XCTUnwrap(SleepState(saveFailed: true, saveFailure: .rejected).failureText)
        XCTAssertNotEqual(offline, refused)
    }

    func testTheTimingOfATriggerIsItsOffsetThereAndBack() {
        let expected: [(Int, SleepTriggerTiming.Direction, Int)] = [
            (-30, .before, 30), (0, .exactly, 15), (45, .after, 45)
        ]
        for (offset, direction, minutes) in expected {
            var timing = SleepTriggerTiming(offsetMinutes: offset)
            XCTAssertEqual(timing.direction, direction)
            XCTAssertEqual(timing.minutes, minutes)
            XCTAssertEqual(timing.offsetMinutes, offset)
            timing.direction = .before
            XCTAssertEqual(timing.offsetMinutes, -minutes)
            timing.direction = .after
            XCTAssertEqual(timing.offsetMinutes, minutes)
        }
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<200 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}
