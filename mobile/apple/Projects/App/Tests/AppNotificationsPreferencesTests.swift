import CoreKit
import XCTest

@testable import Alldots

/// How the process's notification owner keeps the appearance and layout preferences in step with the server.
final class AppNotificationsPreferencesTests: XCTestCase {

    @MainActor
    func testEveryReconcileAgreesOnTheAppearancePreferencesWithTheServer() async {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: false)

        _ = await notifications.reconcile().value
        _ = await notifications.reconcile().value

        XCTAssertEqual(service.preferenceSyncCount, 2, "also while notifications are not allowed")
    }

    @MainActor
    func testABurstOfPreferenceChangesIsWrittenOnceAfterTheLastOne() async throws {
        let (notifications, service, _) = AppNotificationsTests.make(authorized: true, changeDelay: .milliseconds(100))
        notifications.watchForChanges()

        for _ in 0..<5 { service.announcePreferenceChange() }
        try await eventually { service.preferenceSyncCount == 1 }
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertEqual(service.preferenceSyncCount, 1)
        XCTAssertEqual(service.reminderReads, 0, "a preference is no reason to plan the reminders again")
    }
}
