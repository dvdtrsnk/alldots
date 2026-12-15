import CoreKit
import XCTest

@testable import Alldots

/// The notifications of the shortcut triggers over the nights the server's sleep data holds: moving or switching off
/// one night plans that night's notifications again and leaves the others as they are, and the Sleep Focus switch of
/// the server's settings is the device's copy after every run.
final class SleepTriggerNotificationsTests: XCTestCase {

    private let bedtimeTrigger = SleepShortcutTrigger(id: "a", anchor: .bedtime, offsetMinutes: -30, code: "2A")
    private let alarmTrigger = SleepShortcutTrigger(id: "b", anchor: .alarm, offsetMinutes: -15, code: "3B")

    @MainActor
    func testMovingOneNightPlansOnlyItsTriggerNotificationsAgain() async {
        let (notifications, service, center) = AppNotificationsTests.make(authorized: true)
        service.triggers = [bedtimeTrigger, alarmTrigger]
        service.moments = [Self.moment("2025-11-21", bedIn: 3), Self.moment("2025-11-22", bedIn: 27)]
        _ = await notifications.reconcile().value
        let scheduledBefore = center.scheduled.count

        service.moments = [Self.moment("2025-11-21", bedIn: 3), Self.moment("2025-11-22", bedIn: 28.5)]
        _ = await notifications.reconcile().value

        XCTAssertEqual(scheduledBefore, 4)
        XCTAssertEqual(center.removed, [["trigger.a.2025-11-22", "trigger.b.2025-11-22"]])
        XCTAssertEqual(
            center.scheduled.dropFirst(scheduledBefore).map(\.identifier),
            ["trigger.a.2025-11-22", "trigger.b.2025-11-22"]
        )
        XCTAssertEqual(service.alarmRunCount, 2)
    }

    @MainActor
    func testTurningATriggerOffForOneNightRemovesOnlyThatNightsNotification() async {
        let (notifications, service, center) = AppNotificationsTests.make(authorized: true)
        service.triggers = [bedtimeTrigger, alarmTrigger]
        service.moments = [Self.moment("2025-11-21", bedIn: 3), Self.moment("2025-11-22", bedIn: 27)]
        _ = await notifications.reconcile().value
        let scheduledBefore = center.scheduled.count

        service.moments = [
            Self.moment("2025-11-21", bedIn: 3),
            Self.moment("2025-11-22", bedIn: 27, skipping: [alarmTrigger.id])
        ]
        _ = await notifications.reconcile().value

        XCTAssertEqual(center.removed, [["trigger.b.2025-11-22"]])
        XCTAssertEqual(center.scheduled.count, scheduledBefore)
        XCTAssertEqual(
            center.pending.map(\.identifier).sorted(),
            ["trigger.a.2025-11-21", "trigger.a.2025-11-22", "trigger.b.2025-11-21"]
        )
    }

    @MainActor
    func testATriggerTheServerNoLongerHoldsIsRemovedFromEveryNight() async {
        let (notifications, service, center) = AppNotificationsTests.make(authorized: true)
        service.triggers = [bedtimeTrigger, alarmTrigger]
        service.moments = [Self.moment("2025-11-21", bedIn: 3), Self.moment("2025-11-22", bedIn: 27)]
        _ = await notifications.reconcile().value

        service.triggers = [bedtimeTrigger]
        _ = await notifications.reconcile().value

        XCTAssertEqual(center.removed, [["trigger.b.2025-11-21", "trigger.b.2025-11-22"]])
        XCTAssertEqual(
            center.pending.map(\.identifier).sorted(),
            ["trigger.a.2025-11-21", "trigger.a.2025-11-22"]
        )
    }

    @MainActor
    func testNightsThatCouldNotBeReadKeepTheNotificationsTheDeviceHolds() async {
        let (notifications, service, center) = AppNotificationsTests.make(authorized: true)
        service.triggers = [bedtimeTrigger]
        service.moments = [Self.moment("2025-11-21", bedIn: 3)]
        _ = await notifications.reconcile().value

        service.moments = nil
        _ = await notifications.reconcile().value

        XCTAssertTrue(center.removed.isEmpty)
        XCTAssertEqual(center.pending.map(\.identifier), ["trigger.a.2025-11-21"])
    }

    @MainActor
    func testTheSleepFocusSwitchOfTheServerBecomesTheDevicesCopyWhateverThePermission() async {
        for authorized in [true, false] {
            let modeOff = AppNotificationsTests.scratchModeOff()
            let (notifications, service, _) = AppNotificationsTests.make(authorized: authorized, modeOff: modeOff)

            service.turnsOffSleepFocus = true
            _ = await notifications.reconcile().value
            XCTAssertTrue(modeOff.isEnabled, "authorized: \(authorized)")

            service.turnsOffSleepFocus = false
            _ = await notifications.reconcile().value
            XCTAssertFalse(modeOff.isEnabled, "authorized: \(authorized)")
        }
    }

    @MainActor
    func testTheDevicesCopyOfTheSleepFocusSwitchStaysWhenTheServerCouldNotBeRead() async {
        let modeOff = AppNotificationsTests.scratchModeOff()
        modeOff.isEnabled = true
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true, modeOff: modeOff)
        service.moments = nil

        _ = await notifications.reconcile().value

        XCTAssertTrue(modeOff.isEnabled)
    }

    // MARK: - Helpers
    /// A night that goes to bed `bedIn` hours after the tests' now and sleeps eight hours.
    private static func moment(_ night: String, bedIn hours: Double, skipping: Set<String> = []) -> SleepMoment {
        let bed = AppNotificationsTests.now.addingTimeInterval(hours * 3600)
        return SleepMoment(
            night: night,
            bedAt: bed,
            wakeAt: bed.addingTimeInterval(8 * 3600),
            alarm: true,
            skippedTriggerIds: skipping
        )
    }
}
