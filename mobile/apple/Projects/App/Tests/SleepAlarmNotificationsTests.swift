import CoreKit
import SwiftUI
import XCTest

@testable import Alldots

/// The sleep alarms of the device, which every reconcile of the notification centre keeps in step with the sleep plan
/// (a scene that shows or becomes active starts one) and a silent push too, and which are removed when nobody is signed
/// in. Which alarms ring is decided in the shared
/// layer, so these tests run over a scripted service.
final class SleepAlarmNotificationsTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testEveryReconcileKeepsTheSleepAlarmsInStepWhetherOrNotNotificationsAreAllowed() async {
        for authorized in [true, false] {
            let (notifications, service, _) = AppNotificationsTests.make(authorized: authorized)

            _ = await notifications.reconcile().value

            XCTAssertEqual(service.alarmRuns, [.sync], "notifications allowed: \(authorized)")
        }
    }

    @MainActor
    func testARemindersPushKeepsTheSleepAlarmsInStepToo() async {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true)

        _ = await notifications.didReceiveRemoteNotification(["kind": "remindersResync"])

        XCTAssertEqual(service.alarmRuns, [.sync])
        XCTAssertEqual(service.reminderReads, 1)
    }

    @MainActor
    func testASleepPushKeepsTheAlarmsInStepAndReadsNoReminders() async {
        let (notifications, service, center) = AppNotificationsTests.make(authorized: true)
        center.pending = [AppNotificationsTests.held("reminder.old")]

        let refreshed = await notifications.didReceiveRemoteNotification(["kind": "sleepResync"])

        XCTAssertTrue(refreshed)
        XCTAssertEqual(service.alarmRuns, [.sync])
        XCTAssertEqual(service.reminderReads, 0)
        XCTAssertTrue(center.removed.isEmpty)
    }

    @MainActor
    func testASleepPushThatLeavesTheAlarmsUnsyncedBroughtNothingNew() async {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true)
        let unsynced: [SleepAlarmSyncResult?] = [
            .readFailed, .unsupported, .notAuthorized, .limitReached, .deviceFailed, nil
        ]
        for result in unsynced {
            service.alarmResult = result

            let refreshed = await notifications.didReceiveRemoteNotification(["kind": "sleepResync"])

            XCTAssertFalse(refreshed, "\(String(describing: result))")
        }
    }

    @MainActor
    func testAPushThatAsksForNothingTouchesNeitherTheRemindersNorTheAlarms() async {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true)

        let refreshed = await notifications.didReceiveRemoteNotification(["kind": "somethingElse"])

        XCTAssertFalse(refreshed)
        XCTAssertEqual(service.reminderReads, 0)
        XCTAssertTrue(service.alarmRuns.isEmpty)
    }

    @MainActor
    func testASceneReconcilesWhenItShowsAndEachTimeItBecomesActive() async throws {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true)
        let phase = UpkeepPhase()
        let window = try SceneWindow(closedAfter: self)

        try await window.show(UpkeepScene(phase: phase, notifications: notifications))
        try await eventually { service.alarmRuns.count == 1 }
        XCTAssertEqual(service.alarmRuns, [.sync], "the scene that appears reconciles once")
        XCTAssertEqual(service.reminderReads, 1)

        phase.value = .background
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(service.alarmRuns, [.sync], "a scene in the background does nothing")
        phase.value = .active
        try await eventually { service.alarmRuns.count == 2 }
        XCTAssertEqual(service.alarmRuns, [.sync, .sync], "a scene back from the background reconciles again")
        XCTAssertEqual(service.reminderReads, 2)
        window.close()
    }

    @MainActor
    func testASceneThatMovesToAnotherPersonRemovesWhatTheFirstLeftAndReconcilesForTheNext() async throws {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true)
        let phase = UpkeepPhase()
        let person = UpkeepPerson("first")
        let window = try SceneWindow(closedAfter: self)

        try await window.show(UpkeepScene(phase: phase, person: person, notifications: notifications))
        try await eventually { service.alarmRuns.last == .sync }
        let before = service.alarmRuns.count

        person.account = "second"
        try await eventually { service.alarmRuns.count > before && service.alarmRuns.last == .sync }

        XCTAssertEqual(
            Array(service.alarmRuns.dropFirst(before)),
            [.removal, .sync],
            "the alarms of the first person go before the next person's are planned"
        )
        window.close()
    }
}

// MARK: - Helpers
@MainActor
private final class UpkeepPhase: ObservableObject {

    @Published var value = ScenePhase.active
}

@MainActor
private final class UpkeepPerson: ObservableObject {

    @Published var account: String

    init(_ account: String) {
        self.account = account
    }
}

/// A view under the scene phase the test sets; a window of the test host is no SwiftUI scene.
private struct UpkeepScene: View {

    @ObservedObject var phase: UpkeepPhase
    @ObservedObject var person: UpkeepPerson
    let notifications: AppNotifications

    init(phase: UpkeepPhase, person: UpkeepPerson = UpkeepPerson("person"), notifications: AppNotifications) {
        self.phase = phase
        self.person = person
        self.notifications = notifications
    }

    var body: some View {
        Color.clear
            .modifier(NotificationUpkeep(notifications: notifications, account: person.account, signIn: ""))
            .environment(\.scenePhase, phase.value)
    }
}
