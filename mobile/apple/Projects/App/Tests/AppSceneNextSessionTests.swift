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

    static func signedIn(_ email: String) -> SessionState {
        .signedIn(SessionUser(email: email, role: "member", serverUrl: "https://s.example"))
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
