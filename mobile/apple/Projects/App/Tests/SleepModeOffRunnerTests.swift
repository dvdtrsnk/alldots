import CoreKit
import XCTest

@testable import Alldots

@MainActor
final class SleepModeOffRunnerTests: XCTestCase {

    private func store(enabled: Bool) throws -> SleepModeOff {
        let suite = "SleepModeOffRunnerTests.\(UUID().uuidString)"
        let off = SleepModeOff(defaults: try XCTUnwrap(UserDefaults(suiteName: suite)))
        off.isEnabled = enabled
        return off
    }

    func testAStoppedAlarmOpensTheShortcutOnlyWhenThePersonAskedForIt() throws {
        var opened: [URL] = []
        SleepModeOffRunner.alarmStopped(store: try store(enabled: false), open: { opened.append($0) })
        XCTAssertTrue(opened.isEmpty)
        SleepModeOffRunner.alarmStopped(store: try store(enabled: true), open: { opened.append($0) })
        XCTAssertEqual(opened, [try XCTUnwrap(SleepModeOff.url)])
    }

    func testARequestTheStopButtonLeftRunsOnceWhenASceneBecomesActive() throws {
        let off = try store(enabled: true)
        off.request()
        var opened = 0
        SleepModeOffRunner.run(store: off, open: { _ in opened += 1 })
        SleepModeOffRunner.run(store: off, open: { _ in opened += 1 })
        XCTAssertEqual(opened, 1)
    }
}
