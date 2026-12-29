import CoreKit
import XCTest

@testable import Alldots

/// What Notification Center keeps when the person loses a space.
final class AppNotificationsLostSpaceTests: XCTestCase {

    @MainActor
    func testALostSpaceRemovesItsShownNotificationsOnly() async {
        let (notifications, _, center) = AppNotificationsTests.make(authorized: true)
        center.delivered = [
            notification("lost", userInfo: ["space_id": "s1"]),
            notification("other", userInfo: ["space_id": "s2"]),
            notification("own", userInfo: [:])
        ]

        await notifications.removeDelivered(ofSpace: "s1")

        XCTAssertEqual(center.delivered.map(\.identifier), ["other", "own"])
    }

    @MainActor
    func testTheAppRemovesTheShownNotificationsOfASpaceThePersonLoses() async throws {
        let (notifications, _, center) = AppNotificationsTests.make(authorized: true)
        center.delivered = [
            notification("lost", userInfo: ["space_id": "s1"]),
            notification("own", userInfo: [:])
        ]
        let lost = ScriptedLostSpaces()
        let models = SignedInModels()
        models.scriptedLostSpaces = lost
        let composition = AppComposition(models: models, notifications: notifications)
        let watch = Task { await composition.watchLostSpaces() }
        defer { watch.cancel() }
        try await Task.sleep(for: .milliseconds(100))

        lost.send("s1")

        try await eventually { center.delivered.count == 1 }
        XCTAssertEqual(center.delivered.map(\.identifier), ["own"])
    }

    private func notification(_ identifier: String, userInfo: [String: String]) -> LocalNotification {
        LocalNotification(identifier: identifier, title: "Plan", body: "", userInfo: userInfo, date: .distantPast)
    }
}
