import CoreGraphics
import CoreKit
import XCTest

@testable import Alldots

/// The layer of the Semp bubble and the chat in a window, by the touches it takes.
final class SempLayerTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testTheBubbleIsAwayWhileTheChatIsOnScreenAndBackOnceItClosed() async throws {
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: SignedInModels())
        let region = SempLayerHitRegion()
        try await window.show(
            SempLayer(composition: scene, presenter: scene.sempChat, dock: scene.sempDock, hitRegion: region)
        )
        try await eventually { region.bubbleShown && !region.bubble.isEmpty }
        let bubble = CGPoint(x: region.bubble.midX, y: region.bubble.midY)
        XCTAssertTrue(region.bubbleShown)
        XCTAssertTrue(region.takes(bubble))

        // The second round opens the chat from the bubble that came back.
        for _ in 1...2 {
            scene.sempChat.present()
            try await eventually { !region.bubbleShown && window.presentsSheet }
            XCTAssertFalse(region.bubbleShown, "The bubble must be away while the chat is on screen")
            XCTAssertTrue(window.presentsSheet)

            scene.sempChat.dismiss()
            try await eventually { region.bubbleShown }
            XCTAssertTrue(region.bubbleShown, "The bubble must come back once the chat closed")
            XCTAssertTrue(region.takes(bubble))
            XCTAssertFalse(window.presentsSheet, "The bubble must stay away until the chat left the screen")
        }
        window.close()
    }

    @MainActor
    func testTheLayerTakesTheTouchesOfTheBarOfChangesOnlyOverTheMarkedPage() async throws {
        let window = try SceneWindow(closedAfter: self)
        let models = SignedInModels()
        models.sempReview = ScriptedSempReviewScreenModel(
            state: SempReviewState(phase: .ready, itemId: "i1", canRevert: true)
        )
        let scene = AppComposition(models: models)
        let region = SempLayerHitRegion()
        try await window.show(
            SempLayer(composition: scene, presenter: scene.sempChat, dock: scene.sempDock, hitRegion: region)
        )

        scene.navigation.frontItem.value = "i1"
        try await eventually { !region.changesBar.isNull }
        XCTAssertTrue(region.takes(CGPoint(x: region.changesBar.midX, y: region.changesBar.midY)))

        scene.navigation.frontItem.value = "i2"
        try await eventually { region.changesBar.isNull }
        XCTAssertTrue(region.changesBar.isNull)
        window.close()
    }
}
