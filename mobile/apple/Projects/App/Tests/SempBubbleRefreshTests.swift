import CoreKit
import DesignSystem
import SempFeature
import SwiftUI
import XCTest

@testable import Alldots

/// When the bubble reads the number of requests that wait again: each time it comes to the front, and not while it
/// stays behind the chat or the scene is in the background.
final class SempBubbleRefreshTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testTheBubbleRefreshesEachTimeItComesToTheFront() async throws {
        let model = ScriptedSempBubbleScreenModel(state: SempBubbleState())
        let front = FrontSwitch()
        let window = try SceneWindow(closedAfter: self)
        let composition = AppComposition(models: SignedInModels())
        try await window.show(BubbleHost(model: model, composition: composition, front: front))
        try await eventually { model.observations == 1 }
        XCTAssertEqual(model.actions, [], "A bubble behind the chat must not read the count")

        front.isInFront = true
        try await eventually { model.actions == [.refresh] }
        front.isInFront = false
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(model.actions, [.refresh], "Going behind the chat must not read the count")

        front.isInFront = true
        try await eventually { model.actions == [.refresh, .refresh] }
        XCTAssertEqual(model.actions, [.refresh, .refresh])
        window.close()
    }
}

// MARK: - Host
@MainActor
private final class FrontSwitch: ObservableObject {

    @Published var isInFront = false
}

private struct BubbleHost: View {

    let model: ScriptedSempBubbleScreenModel
    let composition: AppComposition
    @ObservedObject var front: FrontSwitch

    var body: some View {
        SempScreenFactory.bubble(
            makeModel: { model },
            router: composition.sempRouter,
            registry: DropTargetRegistry(),
            isInFront: front.isInFront,
            open: {}
        )
    }
}
