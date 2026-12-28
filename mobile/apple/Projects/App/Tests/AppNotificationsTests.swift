import CoreKit
import XCTest

@testable import Alldots

/// The notification centre of the process: the permission, the registration, the reminders it schedules, the icon's
/// number, when it reconciles and where a tapped notification leads, over a scripted service and notification center.
/// The sleep alarms are in `SleepAlarmNotificationsTests`.
final class AppNotificationsTests: XCTestCase {

    // MARK: - Permission and registration
    @MainActor
    func testAllowedNotificationsRegisterTheDeviceScheduleItsRemindersAndSetTheBadge() async {
        let (notifications, service, center) = Self.make(authorized: true)
        var registrations = 0
        notifications.registerForRemoteNotifications = { registrations += 1 }
        service.reminders = [Self.reminder("e1", .event, in: 600), Self.reminder("t1", .task, in: 1_200)]
        service.badge = 4

        let planned = await notifications.reconcile().value

        XCTAssertTrue(planned)
        XCTAssertEqual(registrations, 1)
        XCTAssertEqual(center.scheduled.map(\.identifier), ["reminder.e1", "reminder.t1"])
        XCTAssertEqual(center.scheduled.map(\.userInfo), [["event_id": "e1"], ["task_id": "t1"]])
        XCTAssertEqual(center.scheduled.map(\.title), ["e1 title", "t1 title"])
        XCTAssertEqual(center.badges, [4])
    }

    @MainActor
    func testWithoutThePermissionNothingIsRegisteredScheduledOrCounted() async {
        let (notifications, service, center) = Self.make(authorized: false)
        var registrations = 0
        notifications.registerForRemoteNotifications = { registrations += 1 }
        service.reminders = [Self.reminder("e1", .event, in: 600)]

        let planned = await notifications.reconcile().value
        await notifications.requestPermission()

        XCTAssertFalse(planned)
        XCTAssertEqual(registrations, 0)
        XCTAssertEqual(service.reminderReads, 0)
        XCTAssertEqual(center.authorizationRequests, 1)
        XCTAssertTrue(center.scheduled.isEmpty)
        XCTAssertTrue(center.badges.isEmpty)
    }

    @MainActor
    func testAPersonNeverAskedIsAskedOnceAndTheirRemindersAreScheduledOnceAllowed() async {
        let (notifications, service, center) = Self.make(authorized: false, grants: true, undecided: true)
        service.reminders = [Self.reminder("e1", .event, in: 600)]

        await notifications.askForPermissionIfUndecided()
        await notifications.askForPermissionIfUndecided()

        XCTAssertEqual(center.authorizationRequests, 1)
        XCTAssertEqual(center.scheduled.map(\.identifier), ["reminder.e1"])
    }

    @MainActor
    func testAPersonWhoAlreadyAnsweredIsNotAskedAgain() async {
        let (notifications, _, center) = Self.make(authorized: false, grants: true)

        await notifications.askForPermissionIfUndecided()

        XCTAssertEqual(center.authorizationRequests, 0)
    }

    @MainActor
    func testGrantingThePermissionRegistersTheDeviceAndSchedulesItsReminders() async {
        let (notifications, service, center) = Self.make(authorized: false, grants: true)
        var registrations = 0
        notifications.registerForRemoteNotifications = { registrations += 1 }
        service.reminders = [Self.reminder("e1", .event, in: 600)]

        await notifications.requestPermission()

        XCTAssertEqual(center.authorizationRequests, 1)
        XCTAssertEqual(registrations, 1)
        XCTAssertEqual(center.scheduled.map(\.identifier), ["reminder.e1"])
    }

    @MainActor
    func testTheDeviceAsksForItsTokenOncePerSignIn() async {
        let (notifications, _, _) = Self.make(authorized: true)
        var registrations = 0
        notifications.registerForRemoteNotifications = { registrations += 1 }

        _ = await notifications.reconcile().value
        _ = await notifications.reconcile().value
        XCTAssertEqual(registrations, 1)
        await notifications.signedOut()
        notifications.signedIn(as: "next")
        _ = await notifications.reconcile().value

        XCTAssertEqual(registrations, 2)
    }

    @MainActor
    func testTheDeviceAsksForItsTokenAgainAfterTheServerRefusedIt() async {
        let (notifications, service, _) = Self.make(authorized: true)
        var asks = 0
        notifications.registerForRemoteNotifications = { asks += 1 }
        service.registers = false

        _ = await notifications.reconcile().value
        await notifications.didRegister(deviceToken: Data([0x01]))
        _ = await notifications.reconcile().value
        XCTAssertEqual(asks, 2)

        service.registers = true
        await notifications.didRegister(deviceToken: Data([0x01]))
        _ = await notifications.reconcile().value
        XCTAssertEqual(asks, 2, "A token the server took is not asked for again")
    }

    @MainActor
    func testTheTokenIsRegisteredForTheBuildsEnvironment() async {
        let (notifications, service, _) = Self.make(authorized: true, environment: .production)

        await notifications.didRegister(deviceToken: Data([0xAB, 0xCD]))

        XCTAssertEqual(service.registrations, [Registration(token: Data([0xAB, 0xCD]), environment: .production)])
    }

    func testADebugBuildRegistersWithTheApnsSandbox() {
        XCTAssertEqual(AppNotifications.buildEnvironment(), .sandbox)
    }

    func testTheIphoneAppMayReceivePushesInTheEnvironmentOfItsBuild() throws {
        let granted = try entitlements("Alldots-iOS.entitlements")
        XCTAssertEqual(granted["aps-environment"] as? String, "$(ALLDOTS_APS_ENVIRONMENT)")
    }

    // MARK: - Reminders
    @MainActor
    func testAPlanKeepsTheRemindersItStillHasReplacesChangedOnesAndSkipsOnesAlreadyDue() async {
        let (notifications, service, center) = Self.make(authorized: true)
        let kept = Self.reminder("kept", .event, in: 60)
        service.reminders = [kept, Self.reminder("moved", .task, in: 120)]
        _ = await notifications.reconcile().value
        center.pending += [Self.held("reminder.old"), Self.held("other.kept")]
        let scheduledBefore = center.scheduled.count
        service.reminders = [Self.reminder("past", .event, in: -60), kept, Self.reminder("moved", .task, in: 180)]

        let refreshed = await notifications.didReceiveRemoteNotification(["kind": "remindersResync"])

        XCTAssertTrue(refreshed)
        XCTAssertEqual(center.removed, [["reminder.moved", "reminder.old"]])
        XCTAssertEqual(center.scheduled.dropFirst(scheduledBefore).map(\.identifier), ["reminder.moved"])
        XCTAssertEqual(center.pending.map(\.identifier).sorted(), ["other.kept", "reminder.kept", "reminder.moved"])
    }

    @MainActor
    func testAReminderWhoseTimeHasAFractionOfASecondIsNotScheduledAgain() async {
        let (notifications, service, center) = Self.make(authorized: true)
        service.reminders = [Self.reminder("fraction", .event, in: 60.25)]
        _ = await notifications.reconcile().value

        _ = await notifications.reconcile().value

        XCTAssertEqual(center.scheduled.map(\.identifier), ["reminder.fraction"])
        XCTAssertEqual(center.removed, [])
    }

    @MainActor
    func testAFailedPlanKeepsTheScheduledRemindersAndOtherPushesReadNothing() async {
        let (notifications, service, center) = Self.make(authorized: true)
        center.pending = [Self.held("reminder.old")]
        service.reminders = nil

        let failed = await notifications.didReceiveRemoteNotification(["kind": "remindersResync"])
        let other = await notifications.didReceiveRemoteNotification(["dismiss": "n1"])

        XCTAssertFalse(failed)
        XCTAssertFalse(other)
        XCTAssertEqual(service.reminderReads, 1)
        XCTAssertTrue(center.removed.isEmpty)
    }

    @MainActor
    func testAReminderSaysWhenItsItemStarts() async throws {
        let (notifications, service, center) = Self.make(authorized: true)
        let reminder = Self.reminder("e1", .event, in: 600)
        service.reminders = [reminder]

        _ = await notifications.reconcile().value

        let time = reminder.startsAt.formatted(date: .omitted, time: .shortened)
        let scheduled = try XCTUnwrap(center.scheduled.first)
        XCTAssertEqual(scheduled.date, reminder.fireAt)
        XCTAssertTrue(scheduled.body.contains(time), "\(scheduled.body) names \(time)")
    }

    @MainActor
    func testABedtimeReminderNamesTheBedtimeAndLeadsNowhere() async throws {
        let (notifications, service, center) = Self.make(authorized: true)
        let bedtime = DeviceReminder(
            identifier: "bedtime:2025-11-21:x",
            kind: .bedtime,
            itemId: "",
            title: "",
            fireAt: Self.now.addingTimeInterval(600),
            startsAt: Self.now.addingTimeInterval(2_400)
        )
        service.reminders = [bedtime]

        _ = await notifications.reconcile().value

        let scheduled = try XCTUnwrap(center.scheduled.first)
        XCTAssertEqual(scheduled.title, String(localized: "reminder.bedtime.title"))
        XCTAssertFalse(scheduled.title.isEmpty)
        XCTAssertTrue(scheduled.body.contains(bedtime.startsAt.formatted(date: .omitted, time: .shortened)))
        XCTAssertEqual(scheduled.userInfo, [:])
    }

    @MainActor
    func testSigningOutRemovesTheRemindersTheDeliveredOnesTheBadgeAndTheSleepAlarms() async {
        let (notifications, service, center) = Self.make(authorized: true)
        center.pending = [Self.held("reminder.e1"), Self.held("other.kept")]

        await notifications.signedOut()

        XCTAssertEqual(center.removed, [["reminder.e1"]])
        XCTAssertEqual(center.deliveredRemovals, 1)
        XCTAssertEqual(center.badges, [0])
        XCTAssertEqual(service.alarmRuns, [.removal])
        XCTAssertEqual(service.taskAlarmRuns, [.removal])
        XCTAssertEqual(service.preferenceRuns, [.removal], "the next person starts from their own preferences")
    }

    // MARK: - Reconciling
    @MainActor
    func testRequestsWhileAReconcileRunsMakeItRunOnceMore() async {
        let (notifications, service, _) = Self.make(authorized: true)

        let first = notifications.reconcile()
        let second = notifications.reconcile()
        let third = notifications.reconcile()
        _ = await first.value

        XCTAssertEqual([first, second], [second, third])
        XCTAssertEqual(service.reminderReads, 2)
        XCTAssertEqual(service.alarmRuns, [.sync, .sync])
        _ = await notifications.reconcile().value
        XCTAssertEqual(service.reminderReads, 3, "a request after the run ended starts a new one")
    }

    @MainActor
    func testABurstOfDataChangesReconcilesOnceAfterTheLastOne() async throws {
        let (notifications, service, _) = Self.make(authorized: true, changeDelay: .milliseconds(100))
        notifications.watchForChanges()

        for _ in 0..<3 { service.announceChange() }
        try await eventually { service.reminderReads == 1 }
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertEqual(service.reminderReads, 1)
        XCTAssertEqual(service.alarmRuns, [.sync])
    }

    @MainActor
    func testAChangeOfTheDevicesTimeZoneReconcilesAtOnce() async throws {
        let (notifications, service, _) = Self.make(authorized: true, changeDelay: .seconds(60))
        notifications.watchForChanges()

        NotificationCenter.default.post(name: .NSSystemTimeZoneDidChange, object: nil)

        try await eventually { service.reminderReads == 1 }
        XCTAssertEqual(service.reminderReads, 1)
    }

    @MainActor
    func testAReconcileFromTheBackgroundAsksToKeepTheProcessRunningUntilItEnds() async {
        var keptRunning: [Task<Bool, Never>] = []
        let (notifications, _, _) = Self.make(authorized: true, keepRunning: { keptRunning.append($0) })

        let run = notifications.reconcileInBackground()
        _ = await run.value
        _ = await notifications.reconcile().value

        XCTAssertEqual(keptRunning, [run], "only the reconcile started from the background")
    }

    @MainActor
    func testAWaitForTheReconcileEndsAtItsLimitAndTheReconcileGoesOn() async throws {
        let (notifications, service, _) = Self.make(authorized: true)
        service.holdsReminders = true

        await notifications.reconcile(within: .milliseconds(50))

        XCTAssertTrue(service.alarmRuns.isEmpty, "the reconcile has not finished")
        service.releaseReminders()
        try await eventually { service.alarmRuns == [.sync] }
        XCTAssertEqual(service.alarmRuns, [.sync])
    }

    // MARK: - Taps
    @MainActor
    func testATappedNotificationWaitsForOneSceneToTakeIt() {
        let (notifications, _, _) = Self.make(authorized: true)
        var arrivals = 0
        let subscription = notifications.targetArrivals.sink { arrivals += 1 }
        defer { subscription.cancel() }

        notifications.didOpen(["event_id": "e1"])
        notifications.didOpen(["link_href": "/approvals"])

        XCTAssertEqual(arrivals, 2, "one on subscribing, one for the tap that leads somewhere")
        XCTAssertEqual(notifications.takeTarget(), .event(id: "e1"))
        XCTAssertNil(notifications.takeTarget())
    }
}

// MARK: - Helpers
extension AppNotificationsTests {

    @MainActor
    static func make(
        authorized: Bool,
        grants: Bool = false,
        undecided: Bool = false,
        environment: PushEnvironment = .sandbox,
        modeOff: SleepModeOff = scratchModeOff(),
        defaults: UserDefaults = scratchDefaults(),
        changeDelay: Duration = .seconds(2),
        keepRunning: @escaping @MainActor (Task<Bool, Never>) -> Void = { _ in }
    ) -> (AppNotifications, ServiceSpy, CenterSpy) {
        let service = ServiceSpy()
        let center = CenterSpy(authorized: authorized, grants: grants, undecided: undecided)
        let notifications = AppNotifications(
            service: service,
            alarms: service,
            taskAlarms: service,
            preferences: service,
            center: center,
            environment: environment,
            deviceServices: SharedDeviceNotifications(sessionStore: .memory).deviceServices,
            modeOff: modeOff,
            defaults: defaults,
            changeDelay: changeDelay,
            keepRunning: keepRunning,
            now: { Self.now }
        )
        return (notifications, service, center)
    }

    static let now = Date(timeIntervalSince1970: 1_763_714_700)

    /// A device copy of the Sleep Focus switch in a suite of its own, so a test never touches the real defaults.
    static func scratchModeOff() -> SleepModeOff {
        SleepModeOff(defaults: scratchDefaults())
    }

    /// Defaults in a suite of their own, so a test never touches the real ones.
    static func scratchDefaults() -> UserDefaults {
        guard let defaults = UserDefaults(suiteName: "AppNotificationsTests.\(UUID().uuidString)") else {
            preconditionFailure("A suite named after a fresh UUID always opens.")
        }
        return defaults
    }

    /// A notification the device holds that no plan of these tests matches.
    static func held(_ identifier: String) -> LocalNotification {
        LocalNotification(identifier: identifier, title: "held", body: "held", userInfo: [:], date: now)
    }

    static func reminder(_ id: String, _ kind: DeviceReminderKind, in seconds: TimeInterval) -> DeviceReminder {
        DeviceReminder(
            identifier: id,
            kind: kind,
            itemId: id,
            title: "\(id) title",
            fireAt: now.addingTimeInterval(seconds),
            startsAt: now.addingTimeInterval(seconds + 900)
        )
    }
}
