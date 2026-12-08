import XCTest

@testable import CoreKit

final class SleepShortcutTriggerTests: XCTestCase {

    private let bed = Date(timeIntervalSince1970: 1_800_000_000)
    private var wake: Date { bed.addingTimeInterval(8 * 3600) }

    private func moment(_ night: String, alarm: Bool = true, shift: TimeInterval = 0) -> SleepMoment {
        SleepMoment(
            night: night,
            bedAt: bed.addingTimeInterval(shift),
            wakeAt: wake.addingTimeInterval(shift),
            alarm: alarm
        )
    }

    func testATriggerFiresRelativeToItsAnchorOnEachFutureNight() {
        let before = SleepShortcutTrigger(id: "a", anchor: .alarm, offsetMinutes: -15, code: "P8-4K")
        let after = SleepShortcutTrigger(id: "b", anchor: .bedtime, offsetMinutes: 30, code: "Q2-3Z")
        let fires = SleepTriggerPlan.fires(
            of: [before, after],
            for: [moment("2026-12-07"), moment("2026-12-08", shift: 86_400)],
            after: bed
        )
        XCTAssertEqual(fires.map(\.identifier), [
            "trigger.b.2026-12-07", "trigger.a.2026-12-07", "trigger.b.2026-12-08", "trigger.a.2026-12-08"
        ])
        XCTAssertEqual(fires[0].date, bed.addingTimeInterval(30 * 60))
        XCTAssertEqual(fires[1].date, wake.addingTimeInterval(-15 * 60))
    }

    func testPastFiresAndAlarmTriggersOnNightsWithoutAnAlarmAreSkipped() {
        let alarm = SleepShortcutTrigger(id: "a", anchor: .alarm, offsetMinutes: -15, code: "P8-4K")
        let bedtime = SleepShortcutTrigger(id: "b", anchor: .bedtime, offsetMinutes: -30, code: "Q2-3Z")
        let fires = SleepTriggerPlan.fires(of: [alarm, bedtime], for: [moment("2026-12-07", alarm: false)], after: bed)
        XCTAssertTrue(fires.isEmpty)
    }

    func testANewCodeIsTheFirstAvailableOneNobodyTakes() {
        let available = ["P8-4K", "Q2-3Z", "R5-6M"]
        XCTAssertEqual(SleepTriggerPlan.newCode(avoiding: ["P8-4K"], among: available), "Q2-3Z")
        XCTAssertNil(SleepTriggerPlan.newCode(avoiding: Set(available), among: available))
    }
}
