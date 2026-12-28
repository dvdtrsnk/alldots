#if os(macOS)
import DesignSystem
import SwiftUI
import XCTest

@testable import Alldots

/// Which registry of droppable objects a destination sees on macOS: a sheet gets the registry of its own bubble, any
/// other destination keeps the one it inherits, so that what sits on a pushed screen can be dropped on the bubble.
final class SempSheetBubbleTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testADestinationThatIsNoSheetKeepsTheRegistryItInherits() async throws {
        let composition = AppComposition(models: SignedInModels())
        let probe = RegistryProbe()
        let window = try SceneWindow(closedAfter: self)

        try await window.show(
            RegistryReader(probe: probe)
                .sempSheetBubble(composition, enabled: false)
                .environment(\.dropTargets, composition.dropTargets)
        )

        try await eventually { probe.reported }
        XCTAssertTrue(probe.registry === composition.dropTargets)
        window.close()
    }

    @MainActor
    func testASheetGetsARegistryOfItsOwn() async throws {
        let composition = AppComposition(models: SignedInModels())
        let probe = RegistryProbe()
        let window = try SceneWindow(closedAfter: self)

        try await window.show(
            RegistryReader(probe: probe)
                .sempSheetBubble(composition, enabled: true)
                .environment(\.dropTargets, composition.dropTargets)
        )

        try await eventually { probe.reported }
        XCTAssertNotNil(probe.registry)
        XCTAssertFalse(probe.registry === composition.dropTargets)
        window.close()
    }
}

// MARK: - Probe
@MainActor
private final class RegistryProbe {

    var registry: DropTargetRegistry?
    var reported = false
}

private struct RegistryReader: View {

    let probe: RegistryProbe
    @Environment(\.dropTargets)
    private var registry

    var body: some View {
        Color.clear.onAppear {
            probe.registry = registry
            probe.reported = true
        }
    }
}
#endif
