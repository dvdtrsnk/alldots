import CoreKit
import XCTest

@testable import Alldots

/// What the Shortcuts action "Refresh Alldots" does: it sends the captures that wait and reconciles the notification
/// centre once more after the send, over a double of the captures and a notification centre over a scripted service.
@MainActor
final class RefreshAlldotsIntentTests: XCTestCase {

    func testARefreshSendsTheWaitingCapturesAndReconcilesAgainAfterTheSend() async {
        let captures = CapturesDouble()
        let (notifications, service, center) = AppNotificationsTests.make(authorized: true)
        service.reminders = [AppNotificationsTests.reminder("e1", .event, in: 600)]

        await RefreshAlldotsIntent.refresh(captures: captures, notifications: notifications)

        XCTAssertEqual(captures.sends, 1)
        XCTAssertEqual(service.reminderReads, 2)
        XCTAssertEqual(service.alarmRuns, [.sync, .sync])
        XCTAssertEqual(center.scheduled.map(\.identifier), ["reminder.e1"])
    }

    func testTheShortcutIsOfferedBesideTheOthers() {
        XCTAssertEqual(AlldotsShortcuts.appShortcuts.count, 4, "Add to Inbox, two pauses and Refresh")
    }
}
