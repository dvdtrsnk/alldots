import XCTest

@testable import Alldots

/// Semp's button of the tab bar in a shown `AppScene`, pressed as VoiceOver presses it: the bubble docked over the
/// button takes only touches.
final class SempTabTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testPressingSempsButtonOpensTheChatOverTheTabThatWasSelected() async throws {
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: SignedInModels())
        try await window.show(AppScene(composition: scene, selectedTab: .calendar))
        try await eventually { window.selectedTabIndex == 1 }
        XCTAssertEqual(window.selectedTabIndex, 1)

        // The second press finds the tab bar as the first one left it.
        for _ in 1...2 {
            try window.pressProminentTab()
            XCTAssertTrue(scene.sempChat.isPresented)
            // Shorter than the time after which other updates of the scene move the tab bar back as well.
            try await Task.sleep(for: .milliseconds(100))
            XCTAssertEqual(window.selectedTabIndex, 1, "The tab bar must not stay on Semp's empty tab")
            scene.sempChat.dismiss()
            XCTAssertFalse(scene.sempChat.isPresented)
        }
        window.close()
    }
}
