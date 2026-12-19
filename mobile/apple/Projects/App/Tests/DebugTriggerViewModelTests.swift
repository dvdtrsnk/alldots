import CoreKit
import XCTest

@testable import Alldots

/// The debug tool of shortcut triggers over a scripted notification center: what it posts, why it refuses, what it
/// lists and cancels, and that the real notifications of the app and the debug ones leave each other alone.
final class DebugTriggerViewModelTests: XCTestCase {

    // MARK: - Posting
    @MainActor
    func testATriggerIsPostedWithTheDebugCodeInTheBodyAndListedUntilItIsPosted() async throws {
        let (model, center) = Self.make(authorized: true)

        await model.post(code: "D-2", in: 10)

        let posted = try XCTUnwrap(center.scheduled.first)
        XCTAssertEqual(posted.identifier, "debugtrigger.D-2.\(Int(Self.now.timeIntervalSince1970) + 10)")
        XCTAssertEqual(posted.body, "Debug trigger (D-2)")
        XCTAssertEqual(posted.title, "Debug title")
        XCTAssertEqual(posted.date, Self.now.addingTimeInterval(10))
        XCTAssertEqual(model.waiting, [.init(id: posted.identifier, code: "D-2", date: posted.date)])
        XCTAssertNil(model.failure)
    }

    @MainActor
    func testAnExactTimeIsPostedInWholeSeconds() async {
        let (model, center) = Self.make(authorized: true)

        await model.post(code: "D-1", at: Self.now.addingTimeInterval(125.7))

        XCTAssertEqual(center.scheduled.map(\.date), [Self.now.addingTimeInterval(125)])
    }

    @MainActor
    func testATimeThatHasPassedIsRefusedAndNothingIsPosted() async {
        let (model, center) = Self.make(authorized: true)

        await model.post(code: "D-1", at: Self.now.addingTimeInterval(-5))

        XCTAssertEqual(model.failure, .inThePast)
        XCTAssertTrue(center.scheduled.isEmpty)
    }

    @MainActor
    func testWithoutThePermissionNothingIsPostedAndTheModelSaysWhy() async {
        for (undecided, expected) in [(true, DebugTriggerViewModel.Permission.undecided), (false, .denied)] {
            let (model, center) = Self.make(authorized: false, undecided: undecided)

            await model.post(code: "D-1", in: 60)

            XCTAssertEqual(model.failure, .notAllowed)
            XCTAssertEqual(model.permission, expected)
            XCTAssertTrue(center.scheduled.isEmpty)
        }
    }

    @MainActor
    func testAskingForThePermissionAllowsPostingAfterwards() async {
        let (model, center) = Self.make(authorized: false, grants: true, undecided: true)
        await model.refresh()
        XCTAssertEqual(model.permission, .undecided)

        await model.requestPermission()
        await model.post(code: "D-4", in: 60)

        XCTAssertEqual(model.permission, .allowed)
        XCTAssertEqual(center.authorizationRequests, 1)
        XCTAssertEqual(center.scheduled.count, 1)
    }

    // MARK: - Listing and cancelling
    @MainActor
    func testOnlyDebugTriggersAreListedAndCancelled() async {
        let (model, center) = Self.make(authorized: true)
        center.pending = [
            AppNotificationsTests.held("reminder.e1"),
            AppNotificationsTests.held("trigger.\(UUID().uuidString).2026-12-19")
        ]
        await model.post(code: "D-1", in: 60)
        await model.post(code: "D-2", in: 120)
        XCTAssertEqual(model.waiting.map(\.code), ["D-1", "D-2"], "soonest first")

        await model.cancel(model.waiting[0].id)
        XCTAssertEqual(model.waiting.map(\.code), ["D-2"])
        await model.cancelAll()

        XCTAssertTrue(model.waiting.isEmpty)
        XCTAssertEqual(center.pending.count, 2, "the app's own reminders and triggers stay")
    }

    // MARK: - Beside the real notifications
    @MainActor
    func testAReconcileOfTheRealTriggersLeavesTheDebugOnesWaiting() async {
        let (notifications, _, center) = AppNotificationsTests.make(authorized: true)
        let debug = LocalNotification(
            identifier: DebugTriggerPlan.identifier(code: "D-1", at: AppNotificationsTests.now.addingTimeInterval(60)),
            title: "debug",
            body: "Debug trigger (D-1)",
            userInfo: [:],
            date: AppNotificationsTests.now.addingTimeInterval(60)
        )
        center.pending = [debug]

        _ = await notifications.reconcile().value

        XCTAssertTrue(center.removed.isEmpty)
        XCTAssertEqual(center.pending, [debug])
    }

    // MARK: - Shortcuts
    func testEveryDebugCodeHasASignedShortcutInTheApp() throws {
        for code in DebugTriggerPlan.codes {
            let url = try XCTUnwrap(Bundle.main.url(forResource: code, withExtension: "shortcut"), code)
            let head = Array(try Data(contentsOf: url).prefix(4))
            XCTAssertEqual(head, Array("AEA1".utf8), "a signed archive: \(code)")
        }
    }
}

// MARK: - Helpers
extension DebugTriggerViewModelTests {

    static let now = Date(timeIntervalSince1970: 1_800_000_000)

    @MainActor
    static func make(
        authorized: Bool,
        grants: Bool = false,
        undecided: Bool = false
    ) -> (DebugTriggerViewModel, CenterSpy) {
        let center = CenterSpy(authorized: authorized, grants: grants, undecided: undecided)
        let model = DebugTriggerViewModel(
            center: center,
            now: { now },
            title: "Debug title",
            line: "Debug trigger"
        )
        return (model, center)
    }
}
