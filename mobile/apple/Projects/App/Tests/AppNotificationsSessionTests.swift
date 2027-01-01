import CoreKit
import XCTest

@testable import Alldots

/// What the notification centre does when the session ends and when someone signs in: everything the person who was
/// signed in scheduled is removed whatever happens to the screen that asked, nothing is planned for the next person
/// before that is done, and a person who signs in as someone else than the device's last owner gets the same removal.
final class AppNotificationsSessionTests: XCTestCase {

    // MARK: - Signing out
    @MainActor
    func testSigningOutRunsToItsEndEvenWhenTheScreenThatAskedIsCancelled() async {
        let (notifications, service, center) = AppNotificationsTests.make(authorized: true)
        center.pending = [AppNotificationsTests.held("reminder.e1")]

        let screen = Task { await notifications.signedOut() }
        screen.cancel()
        await screen.value

        XCTAssertFalse(service.removalSawCancellation, "a cancelled caller must not cancel the removal")
        XCTAssertEqual(center.removed, [["reminder.e1"]])
        XCTAssertEqual(service.alarmRuns, [.removal])
        XCTAssertEqual(service.taskAlarmRuns, [.removal])
        XCTAssertEqual(service.preferenceRuns, [.removal])
    }

    @MainActor
    func testEverySceneThatAsksAfterSigningOutWaitsForTheSameRemoval() async {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true)

        let first = Task { await notifications.signedOut() }
        let second = Task { await notifications.signedOut() }
        await first.value
        await second.value
        await notifications.signedOut()

        XCTAssertEqual(service.alarmRuns, [.removal])
        XCTAssertEqual(service.preferenceRuns, [.removal])
    }

    /// A second window learns late that its session ended, when another window shows the next one already.
    @MainActor
    func testASessionThatEndedLeavesWhatTheNextOneHoldsAlone() async {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true)
        notifications.signedIn(as: "first", signIn: 1)
        await notifications.signedOut(of: 1)
        XCTAssertEqual(service.preferenceRuns, [.removal])
        notifications.signedIn(as: "second", signIn: 2)

        await notifications.signedOut(of: 1)

        XCTAssertFalse(notifications.isSignedOut)
        XCTAssertEqual(service.alarmRuns, [.removal])
        XCTAssertEqual(service.preferenceRuns, [.removal])

        await notifications.signedOut(of: 2)
        XCTAssertTrue(notifications.isSignedOut)
        XCTAssertEqual(service.preferenceRuns, [.removal, .removal])
    }

    /// A window that still shows a replaced sign-in reports it again, as it does when the app comes back to the front.
    @MainActor
    func testAWindowThatStillShowsAReplacedSignInChangesNothing() async {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true)
        notifications.signedIn(as: "person", signIn: 1)
        notifications.signedIn(as: "person", signIn: 2)

        notifications.signedIn(as: "person", signIn: 1)
        await notifications.signedOut(of: 1)
        XCTAssertFalse(notifications.isSignedOut)
        XCTAssertTrue(service.preferenceRuns.isEmpty, "the late window removes nothing of the next sign-in")

        notifications.signedIn(as: "person", signIn: 1)
        await notifications.signedOut(of: 2)
        XCTAssertTrue(notifications.isSignedOut, "the late report must not stop the removal at the real sign-out")
        XCTAssertEqual(service.alarmRuns, [.removal])
        XCTAssertEqual(service.preferenceRuns, [.removal])

        notifications.signedIn(as: "person", signIn: 2)
        XCTAssertTrue(notifications.isSignedOut, "a sign-in that ended does not come back")
    }

    /// A window can show its tabs for the first time when a later sign-in was reported already.
    @MainActor
    func testAnOlderSignInReportedAfterALaterOneDoesNotReplaceIt() async {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true)
        notifications.signedIn(as: "person", signIn: 2)

        notifications.signedIn(as: "person", signIn: 1)
        await notifications.signedOut(of: 1)
        XCTAssertFalse(notifications.isSignedOut)
        XCTAssertTrue(service.preferenceRuns.isEmpty)

        await notifications.signedOut(of: 2)
        XCTAssertTrue(notifications.isSignedOut)
        XCTAssertEqual(service.preferenceRuns, [.removal])
    }

    @MainActor
    func testAWindowThatShowedNobodyRemovesOnlyWhatNoOtherWindowShows() async {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true)
        var scene: NSObject? = NSObject()
        notifications.signedIn(as: "person", signIn: 1, scene: scene)

        await notifications.signedOut(of: nil)
        XCTAssertFalse(notifications.isSignedOut, "another window shows the sign-in")
        XCTAssertTrue(service.preferenceRuns.isEmpty)

        scene = nil
        await notifications.signedOut(of: nil)
        XCTAssertTrue(notifications.isSignedOut, "the window of the session that ended was closed before")
        XCTAssertEqual(service.alarmRuns, [.removal])
        XCTAssertEqual(service.preferenceRuns, [.removal])
    }

    @MainActor
    func testAWindowOfAnEndedSignInWaitsForTheRemovalInProgress() async throws {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true)
        notifications.signedIn(as: "first", signIn: 1)
        service.holdsRemoval = true
        let signingOut = Task { await notifications.signedOut(of: 1) }
        try await eventually { service.alarmRuns == [.removal] }
        notifications.signedIn(as: "second", signIn: 2)

        var returned = false
        let late = Task {
            await notifications.signedOut(of: 1)
            returned = true
        }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertFalse(returned)
        service.releaseRemoval()
        await late.value
        await signingOut.value

        XCTAssertFalse(notifications.isSignedOut)
        XCTAssertEqual(service.alarmRuns, [.removal])
    }

    @MainActor
    func testARunOfTheEndedSessionIsFinishedBeforeItsRemindersAreRemoved() async throws {
        let (notifications, service, center) = AppNotificationsTests.make(authorized: true)
        notifications.signedIn(as: "first")
        service.reminders = [AppNotificationsTests.reminder("e1", .event, in: 600)]
        service.holdsReminders = true
        let run = notifications.reconcile()
        try await eventually { service.reminderReads == 1 }

        let signingOut = Task { await notifications.signedOut() }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertFalse(service.alarmRuns.contains(.removal), "the removal waits for the run of the ended session")
        service.releaseReminders()
        await signingOut.value
        _ = await run.value

        XCTAssertEqual(service.alarmRuns, [.sync, .removal], "the run ends first, so it cannot schedule after it")
        XCTAssertTrue(center.pending.isEmpty, "the reminder that run scheduled is removed")
    }

    @MainActor
    func testSigningOutForgetsTheSleepFocusSwitchAndATappedNotification() async {
        let modeOff = AppNotificationsTests.scratchModeOff()
        modeOff.isEnabled = true
        let (notifications, _, _) = AppNotificationsTests.make(authorized: true, modeOff: modeOff)
        notifications.didOpen(["event_id": "e1"])

        await notifications.signedOut()

        XCTAssertFalse(modeOff.isEnabled, "the next person's alarm must not run the previous person's shortcut")
        XCTAssertNil(notifications.takeTarget(), "a notification of the person who left leads nowhere")
    }

    // MARK: - While nobody is signed in
    @MainActor
    func testNothingIsReadPlannedOrRegisteredWhileNobodyIsSignedIn() async {
        let (notifications, service, center) = AppNotificationsTests.make(authorized: true)
        var registrations = 0
        notifications.registerForRemoteNotifications = { registrations += 1 }
        service.reminders = [AppNotificationsTests.reminder("e1", .event, in: 600)]
        await notifications.signedOut()
        let alarmRuns = service.alarmRuns

        let planned = await notifications.reconcile().value
        let pushed = await notifications.didReceiveRemoteNotification(["kind": "remindersResync"])

        XCTAssertFalse(planned)
        XCTAssertFalse(pushed)
        XCTAssertEqual(registrations, 0)
        XCTAssertEqual(service.reminderReads, 0)
        XCTAssertEqual(service.alarmRuns, alarmRuns)
        XCTAssertTrue(center.scheduled.isEmpty)
    }

    // MARK: - Signing in
    @MainActor
    func testTheNextPersonIsPlannedForOnlyAfterTheRemovalOfTheLastOneEnded() async throws {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true)
        notifications.signedIn(as: "first")
        service.holdsRemoval = true
        let signingOut = Task { await notifications.signedOut() }
        try await eventually { service.alarmRuns == [.removal] }

        notifications.signedIn(as: "second")
        let run = notifications.reconcile()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(service.reminderReads, 0, "nothing is planned while the last person's alarms are removed")
        service.releaseRemoval()
        _ = await run.value
        await signingOut.value

        XCTAssertEqual(service.reminderReads, 1)
        XCTAssertEqual(service.alarmRuns, [.removal, .sync])
    }

    @MainActor
    func testTheNextPersonRegistersTheDeviceAgain() async {
        let (notifications, _, _) = AppNotificationsTests.make(authorized: true)
        var registrations = 0
        notifications.registerForRemoteNotifications = { registrations += 1 }
        notifications.signedIn(as: "first")
        _ = await notifications.reconcile().value

        await notifications.signedOut()
        notifications.signedIn(as: "second")
        _ = await notifications.reconcile().value
        XCTAssertEqual(registrations, 2)

        notifications.didFailToRegister()
        _ = await notifications.reconcile().value
        XCTAssertEqual(registrations, 3, "a token APNs refused is asked for again")
    }

    @MainActor
    func testSomeoneElseSigningInWithoutTheSignOutHavingRunGetsTheDeviceCleanedFirst() async {
        let defaults = AppNotificationsTests.scratchDefaults()
        let (notifications, service, center) = AppNotificationsTests.make(authorized: true, defaults: defaults)
        notifications.signedIn(as: "first")
        service.reminders = [AppNotificationsTests.reminder("old", .event, in: 600)]
        _ = await notifications.reconcile().value

        service.reminders = [AppNotificationsTests.reminder("new", .event, in: 600)]
        notifications.signedIn(as: "second")
        _ = await notifications.reconcile().value

        XCTAssertEqual(service.alarmRuns, [.sync, .removal, .sync])
        XCTAssertEqual(service.taskAlarmRuns, [.sync, .removal, .sync])
        XCTAssertEqual(service.preferenceRuns, [.sync, .removal, .sync])
        XCTAssertEqual(center.removed, [["reminder.old"]])
        XCTAssertEqual(center.deliveredRemovals, 1)
        XCTAssertEqual(center.pending.map(\.identifier), ["reminder.new"])
    }

    @MainActor
    func testTheDeviceRemembersItsOwnerAcrossLaunches() async {
        let defaults = AppNotificationsTests.scratchDefaults()
        let (before, _, _) = AppNotificationsTests.make(authorized: true, defaults: defaults)
        before.signedIn(as: "first")

        let (after, service, _) = AppNotificationsTests.make(authorized: true, defaults: defaults)
        after.signedIn(as: "second")
        _ = await after.reconcile().value

        XCTAssertEqual(service.alarmRuns, [.removal, .sync], "the launch that follows finds the first person's data")
    }

    @MainActor
    func testTheSamePersonShowingAnotherSceneKeepsWhatTheDeviceHolds() async {
        let (notifications, service, center) = AppNotificationsTests.make(authorized: true)
        service.reminders = [AppNotificationsTests.reminder("e1", .event, in: 600)]

        notifications.signedIn(as: "person")
        _ = await notifications.reconcile().value
        notifications.signedIn(as: "person")
        _ = await notifications.reconcile().value

        XCTAssertEqual(service.alarmRuns, [.sync, .sync])
        XCTAssertTrue(center.removed.isEmpty)
        XCTAssertEqual(center.deliveredRemovals, 0)
    }

    @MainActor
    func testAPersonWhoSignsOutAndInAgainStartsFromACleanDevice() async {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true)
        notifications.signedIn(as: "person")

        await notifications.signedOut()
        notifications.signedIn(as: "person")
        _ = await notifications.reconcile().value

        XCTAssertEqual(service.alarmRuns, [.removal, .sync], "removed once, at the sign-out, not again at the sign-in")
    }

    @MainActor
    func testTheAccountOfAPersonTellsTheirServerAndTheirAddressApart() {
        let user = SessionUser(email: "Ann@Example.cz", role: "member", serverUrl: "https://a.example")

        XCTAssertEqual(AppNotifications.account(of: user), "https://a.example|ann@example.cz")
        XCTAssertNotEqual(
            AppNotifications.account(of: user),
            AppNotifications.account(of: SessionUser(email: user.email, role: "member", serverUrl: "https://b.example"))
        )
    }
}
