import CoreKit
import XCTest

@testable import Alldots

/// The alarms of tasks that ring as an alarm, which every reconcile of the notification centre keeps in step before
/// it schedules the reminders, and which are removed when nobody is signed in. A reminder whose alarm the device holds
/// is not scheduled as a notification too; one whose alarm the device refused is. Which alarms ring is decided in the
/// shared layer, so these tests run over a scripted service.
final class TaskAlarmNotificationsTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testAReminderWhoseTaskRingsAsAnAlarmIsNotAlsoScheduledAsANotification() async {
        let (notifications, service, center) = AppNotificationsTests.make(authorized: true)
        service.reminders = [
            AppNotificationsTests.reminder("t1", .task, in: 600),
            AppNotificationsTests.reminder("t2", .task, in: 1_200)
        ]
        service.taskAlarmOutcome = TaskAlarmOutcome(result: .synced, ringing: ["t1"])

        _ = await notifications.reconcile().value

        XCTAssertEqual(service.taskAlarmRuns, [.sync])
        XCTAssertEqual(center.scheduled.map(\.identifier), ["reminder.t2"])
    }

    @MainActor
    func testANotificationScheduledBeforeItsTaskRangAsAnAlarmIsRemoved() async {
        let (notifications, service, center) = AppNotificationsTests.make(authorized: true)
        service.reminders = [AppNotificationsTests.reminder("t1", .task, in: 600)]
        _ = await notifications.reconcile().value
        XCTAssertEqual(center.scheduled.map(\.identifier), ["reminder.t1"])
        center.pending = center.scheduled
        service.taskAlarmOutcome = TaskAlarmOutcome(result: .synced, ringing: ["t1"])

        _ = await notifications.reconcile().value

        XCTAssertEqual(center.removed.last, ["reminder.t1"])
    }

    @MainActor
    func testAnAlarmTheDeviceRefusesLeavesTheReminderToItsNotification() async {
        let (notifications, service, center) = AppNotificationsTests.make(authorized: true)
        service.reminders = [AppNotificationsTests.reminder("t1", .task, in: 600)]
        service.taskAlarmOutcome = TaskAlarmOutcome(result: .notAuthorized, ringing: [])

        _ = await notifications.reconcile().value

        XCTAssertEqual(center.scheduled.map(\.identifier), ["reminder.t1"])
    }

    @MainActor
    func testTaskAlarmsAreKeptInStepEvenWithoutThePermissionForNotifications() async {
        let (notifications, service, center) = AppNotificationsTests.make(authorized: false)
        service.taskAlarmOutcome = nil

        _ = await notifications.reconcile().value

        XCTAssertEqual(service.taskAlarmRuns, [.sync])
        XCTAssertTrue(center.scheduled.isEmpty)
    }
}
