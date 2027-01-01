import CoreKit
import NavigatorUI
import XCTest

@testable import Alldots

/// A shown `AppScene` whose session begins, ends and is followed by another one, without the app starting again: the
/// pages of every tab show their screens, also after the person switched the tab.
final class AppSceneNextSessionTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testTheTabsOfTheNextSessionOpenTheirDestinationsInTheSameWindow() async throws {
        let models = SignedInModels()
        let signedIn = Self.signedIn("a@b.cz")
        let session = ScriptedSessionScreenModel(state: signedIn)
        models.scriptedSession = session
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        try await eventually { scene.navigation.stack(for: .overview) != nil }
        session.publish(.signedOut)
        try await eventually { scene.navigation.stack(for: .overview) == nil }

        session.publish(signedIn)

        try await eventually { scene.navigation.stack(for: .overview) != nil }
        let overview = try XCTUnwrap(scene.navigation.stack(for: .overview) as? NavigatorStackAdapter)
        scene.navigation.push(.pending(title: "Inbox"), in: .overview)
        XCTAssertEqual(overview.navigator.count, 1)
        try await eventually { window.stackTitle == "Inbox" }
        XCTAssertEqual(window.stackTitle, "Inbox", "The next session must show the pushed screen")
    }

    @MainActor
    func testEveryTabShowsItsPagesAfterASignInAndAfterTheSignInOfAnotherPerson() async throws {
        let models = SignedInModels()
        let session = ScriptedSessionScreenModel(state: .signedOut)
        models.scriptedSession = session
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        XCTAssertNil(scene.navigation.stack(for: .overview), "The scene must begin signed out")

        session.publish(Self.signedIn("a@b.cz"))
        try await assertEveryTabShowsItsPages(of: scene, in: window, session: "first")

        session.publish(.signedOut)
        try await eventually { scene.navigation.stack(for: .overview) == nil }
        XCTAssertNil(scene.navigation.stack(for: .overview), "The stacks of the ended session must be gone")

        session.publish(Self.signedIn("c@d.cz"))
        try await assertEveryTabShowsItsPages(of: scene, in: window, session: "second")
    }

    /// The stream of states keeps only the newest, so the signed-out state between two sign-ins may never be seen.
    @MainActor
    func testTheNextSignInIsSetUpAnewWithoutASignedOutStateBetween() async throws {
        for next in ["a@b.cz", "c@d.cz"] {
            let models = SignedInModels()
            let session = ScriptedSessionScreenModel(state: Self.signedIn("a@b.cz", signIn: "first"))
            models.scriptedSession = session
            let (notifications, service, _) = AppNotificationsTests.make(authorized: true)
            let window = try SceneWindow(closedAfter: self)
            defer { window.close() }
            let scene = AppComposition(models: models, notifications: notifications)
            try await window.show(AppScene(composition: scene))
            try await eventually { scene.navigation.stack(for: .overview) != nil }
            let ended = try XCTUnwrap(scene.navigation.stack(for: .overview))
            XCTAssertEqual(models.liveUpdateCalls, [true])
            scene.sempChat.present(.approvals)

            session.publish(Self.signedIn(next, signIn: "second"))

            try await eventually { models.liveUpdateCalls.count == 3 }
            XCTAssertEqual(models.liveUpdateCalls, [true, false, true], "The socket must start anew for \(next)")
            try await eventually { scene.navigation.stack(for: .overview) != nil }
            let stack = try XCTUnwrap(scene.navigation.stack(for: .overview))
            XCTAssertFalse(stack === ended, "The tabs must be made anew for \(next)")
            XCTAssertFalse(scene.sempChat.isPresented, "The chat must be closed for \(next)")
            try await eventually { service.alarmRuns.contains(.removal) }
            XCTAssertTrue(service.alarmRuns.contains(.removal), "The notifications must be cleared for \(next)")
            XCTAssertFalse(notifications.isSignedOut, "The next tabs must report \(next)")
        }
    }

    @MainActor
    func testEveryTabShowsItsPagesAfterARestoredSession() async throws {
        let models = SignedInModels()
        let session = ScriptedSessionScreenModel(state: .restoring)
        models.scriptedSession = session
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        XCTAssertNil(scene.navigation.stack(for: .overview), "No tab may show before the session is restored")

        session.publish(Self.signedIn("a@b.cz"))

        try await assertEveryTabShowsItsPages(of: scene, in: window, session: "restored")
    }
}

// MARK: - Helpers
private extension AppSceneNextSessionTests {

    static func signedIn(_ email: String, signIn: String = "") -> SessionState {
        .signedIn(SessionUser(email: email, role: "member", serverUrl: "https://s.example", signIn: signIn))
    }

    /// Selects each tab and pushes a page there, then a page over the one of the first tab again. A page NavigatorUI
    /// has no provider for shows a text without a title.
    @MainActor
    func assertEveryTabShowsItsPages(
        of scene: AppComposition,
        in window: SceneWindow,
        session: String,
        file: StaticString = #filePath,
        line: UInt = #line
    ) async throws {
        for (step, tab) in [AppTab.overview, .calendar, .journal, .overview].enumerated() {
            let title = "\(session) \(step) \(tab)"
            scene.navigation.select(tab)
            try await eventually { scene.navigation.stack(for: tab) != nil }
            scene.navigation.push(.pending(title: title), in: tab)
            try await eventually { window.stackTitle == title }
            let shown = window.stackTitle
            XCTAssertEqual(shown, title, "The \(tab) tab must show the pushed screen", file: file, line: line)
        }
    }
}
