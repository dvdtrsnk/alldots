#if os(iOS)
import BackgroundTasks
import CoreKit
import XCTest

@testable import Alldots

/// The iOS app refresh task of the notification centre: when it asks to run, and how a run ends, over doubles of the
/// scheduler and the system's task and a notification centre over a scripted service. macOS has no `BGTaskScheduler`,
/// so this file is iOS only.
@MainActor
final class NotificationRefreshTaskTests: XCTestCase {

    private let scheduler = SchedulerDouble()
    private static let now = Date(timeIntervalSince1970: 1_763_714_700)

    func testItAsksToRunNoSoonerThanItsIntervalFromNow() throws {
        let (notifications, _, _) = AppNotificationsTests.make(authorized: true)

        task(notifications).schedule()

        let request = try XCTUnwrap(scheduler.requests.single as? BGAppRefreshTaskRequest)
        XCTAssertEqual(request.identifier, NotificationRefreshTask.identifier)
        XCTAssertEqual(request.earliestBeginDate, Self.now.addingTimeInterval(NotificationRefreshTask.interval))
    }

    func testARunAsksForTheNextOneReconcilesAndCompletesWithWhetherTheRemindersWerePlanned() async {
        for (reminders, success) in [([DeviceReminder](), true), (nil, false)] {
            let (notifications, service, _) = AppNotificationsTests.make(authorized: true)
            service.reminders = reminders
            let system = TaskDouble()

            await task(notifications).run(system).value

            XCTAssertEqual(service.reminderReads, 1)
            XCTAssertEqual(service.alarmRuns, [.sync])
            XCTAssertEqual(system.completions, [success])
        }
        XCTAssertEqual(scheduler.requests.count, 2)
    }

    func testAnExpiredRunCompletesWithoutSuccessOnceAndTheReconcileGoesOn() async throws {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true)
        service.holdsReminders = true
        let system = TaskDouble()
        let run = task(notifications).run(system)
        let expire = try XCTUnwrap(system.expirationHandler)

        expire()
        try await eventually { !system.completions.isEmpty }
        service.releaseReminders()
        await run.value

        XCTAssertEqual(system.completions, [false])
        XCTAssertEqual(service.alarmRuns, [.sync])
    }

    // MARK: - Private
    private func task(_ notifications: AppNotifications) -> NotificationRefreshTask {
        NotificationRefreshTask(scheduler: scheduler, reconcile: { notifications.reconcile() }, now: { Self.now })
    }
}

private extension Array {

    var single: Element? { count == 1 ? first : nil }
}
#endif
