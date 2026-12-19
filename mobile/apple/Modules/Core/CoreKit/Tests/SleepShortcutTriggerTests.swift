import XCTest

@testable import CoreKit

final class SleepShortcutTriggerTests: XCTestCase {

    private let bed = Date(timeIntervalSince1970: 1_800_000_000)
    private var wake: Date { bed.addingTimeInterval(8 * 3600) }

    private func moment(
        _ night: String,
        alarm: Bool = true,
        shift: TimeInterval = 0,
        skipping: Set<String> = []
    ) -> SleepMoment {
        SleepMoment(
            night: night,
            bedAt: bed.addingTimeInterval(shift),
            wakeAt: wake.addingTimeInterval(shift),
            alarm: alarm,
            skippedTriggerIds: skipping
        )
    }

    func testATriggerFiresRelativeToItsAnchorOnEachFutureNight() {
        let before = SleepShortcutTrigger(id: "a", anchor: .alarm, offsetMinutes: -15, code: "7G")
        let after = SleepShortcutTrigger(id: "b", anchor: .bedtime, offsetMinutes: 30, code: "4Z")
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
        let alarm = SleepShortcutTrigger(id: "a", anchor: .alarm, offsetMinutes: -15, code: "7G")
        let bedtime = SleepShortcutTrigger(id: "b", anchor: .bedtime, offsetMinutes: -30, code: "4Z")
        let fires = SleepTriggerPlan.fires(of: [alarm, bedtime], for: [moment("2026-12-07", alarm: false)], after: bed)
        XCTAssertTrue(fires.isEmpty)
    }

    func testANewCodeIsTheFirstAvailableOneNobodyTakes() {
        let available = ["7G", "4Z", "5M"]
        XCTAssertEqual(SleepTriggerPlan.newCode(avoiding: ["7G"], among: available), "4Z")
        XCTAssertNil(SleepTriggerPlan.newCode(avoiding: Set(available), among: available))
    }

    func testATriggerTurnedOffForANightDoesNotFireThatNightOnly() {
        let trigger = SleepShortcutTrigger(id: "a", anchor: .alarm, offsetMinutes: -15, code: "7G")
        let other = SleepShortcutTrigger(id: "b", anchor: .alarm, offsetMinutes: -30, code: "4Z")
        let moments = [moment("2026-12-07", skipping: ["a"]), moment("2026-12-08")]
        let fires = SleepTriggerPlan.fires(of: [trigger, other], for: moments, after: bed.addingTimeInterval(-3600))
        XCTAssertEqual(
            fires.map(\.identifier).sorted(),
            ["trigger.a.2026-12-08", "trigger.b.2026-12-07", "trigger.b.2026-12-08"]
        )
    }

    func testTheSleepModeTriggerIsABedtimeTriggerOfItsOwnKindAndCode() {
        let sleepOn = SleepShortcutTrigger.sleepModeOn()
        XCTAssertEqual(sleepOn.kind, .sleepModeOn)
        XCTAssertEqual(sleepOn.code, SleepShortcutTrigger.sleepModeOnCode)
        XCTAssertEqual(sleepOn.anchor, .bedtime)
        XCTAssertEqual(sleepOn.offsetMinutes, 0)
    }

    func testTheSleepModeTriggerFiresAtBedtimeLikeAnyOther() {
        let trigger = SleepShortcutTrigger.sleepModeOn(id: "s", offsetMinutes: -10)
        let fires = SleepTriggerPlan.fires(
            of: [trigger],
            for: [moment("2026-12-07")],
            after: bed.addingTimeInterval(-3600)
        )
        XCTAssertEqual(fires.map(\.identifier), ["trigger.s.2026-12-07"])
        XCTAssertEqual(fires.first?.date, bed.addingTimeInterval(-600))
    }
}

final class SleepModeOffTests: XCTestCase {

    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func store() throws -> SleepModeOff {
        SleepModeOff(defaults: try XCTUnwrap(UserDefaults(suiteName: "SleepModeOffTests.\(UUID().uuidString)")))
    }

    func testAStopIsNotActedOnUntilThePersonTurnedItOn() throws {
        let off = try store()
        XCTAssertFalse(off.request(at: now))
        XCTAssertFalse(off.takeRequest(at: now))
        off.isEnabled = true
        XCTAssertTrue(off.request(at: now))
        XCTAssertTrue(off.takeRequest(at: now.addingTimeInterval(30)))
    }

    func testARequestIsTakenOnce() throws {
        let off = try store()
        off.isEnabled = true
        off.request(at: now)
        XCTAssertTrue(off.takeRequest(at: now))
        XCTAssertFalse(off.takeRequest(at: now))
    }

    func testAStaleRequestIsForgottenWithoutRunning() throws {
        let off = try store()
        off.isEnabled = true
        off.request(at: now)
        XCTAssertFalse(off.takeRequest(at: now.addingTimeInterval(SleepModeOff.maxAge + 1)))
        XCTAssertFalse(off.takeRequest(at: now))
    }

    func testResettingForgetsTheSwitchAndARequestThatWaits() throws {
        let off = try store()
        off.isEnabled = true
        off.request(at: now)

        off.reset()

        XCTAssertFalse(off.isEnabled)
        XCTAssertFalse(off.takeRequest(at: now))
        off.isEnabled = true
        XCTAssertFalse(off.takeRequest(at: now), "the request that waited is gone, not only hidden by the switch")
    }

    func testTheURLRunsTheShortcutByItsName() throws {
        let url = try XCTUnwrap(SleepModeOff.url)
        let items = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        XCTAssertEqual(url.scheme, "shortcuts")
        XCTAssertEqual(url.host, "run-shortcut")
        XCTAssertEqual(items, [URLQueryItem(name: "name", value: SleepModeOff.shortcutName)])
    }
}
