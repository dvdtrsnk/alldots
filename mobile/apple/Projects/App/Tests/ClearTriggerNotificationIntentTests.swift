import XCTest

@testable import Alldots

/// What the Shortcuts action "Clear trigger notification" removes: the shown notifications of the trigger with the
/// given code, and nothing else.
final class ClearTriggerNotificationIntentTests: XCTestCase {

    func testOnlyTheShownNotificationsOfTheCodeAreRemoved() async {
        let center = CenterSpy(authorized: true, grants: true)
        center.delivered = [
            Self.notification("trigger.a.2025-11-21", body: "30 minutes before bedtime (2A)"),
            Self.notification("trigger.a.2025-11-22", body: "30 minutes before bedtime (2A)"),
            Self.notification("trigger.b.2025-11-21", body: "15 minutes before the alarm (3B)"),
            Self.notification("reminder.e1", body: "Starts at 9 (2A)")
        ]

        await ClearTriggerNotificationIntent.clear(code: " 2A ", in: center)

        XCTAssertEqual(center.delivered.map(\.identifier), ["trigger.b.2025-11-21", "reminder.e1"])
    }

    func testACodeNoNotificationCarriesRemovesNothing() async {
        let center = CenterSpy(authorized: true, grants: true)
        center.delivered = [Self.notification("trigger.a.2025-11-21", body: "30 minutes before bedtime (2A)")]

        await ClearTriggerNotificationIntent.clear(code: "9Z", in: center)

        XCTAssertEqual(center.delivered.count, 1)
    }

    func testAnEmptyCodeRemovesNothing() async {
        let center = CenterSpy(authorized: true, grants: true)
        center.delivered = [Self.notification("trigger.a.2025-11-21", body: "30 minutes before bedtime (2A)")]

        await ClearTriggerNotificationIntent.clear(code: "  ", in: center)

        XCTAssertEqual(center.delivered.count, 1)
    }

    private static func notification(_ identifier: String, body: String) -> LocalNotification {
        LocalNotification(identifier: identifier, title: "Trigger", body: body, userInfo: [:], date: .distantPast)
    }
}
