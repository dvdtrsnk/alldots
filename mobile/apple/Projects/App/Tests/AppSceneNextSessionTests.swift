import CoreKit
import NavigatorUI
import XCTest

@testable import Alldots

/// A shown `AppScene` whose session ends and is followed by another one, without the app starting again.
final class AppSceneNextSessionTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testTheTabsOfTheNextSessionOpenTheirDestinationsInTheSameWindow() async throws {
        let models = SignedInModels()
        let signedIn = SessionState.signedIn(
            SessionUser(email: "a@b.cz", role: "member", serverUrl: "https://s.example")
        )
        let session = ScriptedSessionScreenModel(state: signedIn)
        models.scriptedSession = session
        let window = try SceneWindow()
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
        window.close()
    }
}
