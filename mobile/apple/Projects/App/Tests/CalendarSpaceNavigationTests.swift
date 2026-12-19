import CoreKit
import NavigatorUI
import XCTest

@testable import Alldots

/// An item of a shared space that the calendar shows opens in its space's screens, over scripted models.
final class CalendarSpaceNavigationTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testATappedSpaceEventAndSpaceTaskOpenTheDetailsOfTheSpaceAndNoEventPage() async throws {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let window = try SceneWindow()
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        scene.navigation.select(.calendar)
        let calendar = try await registeredStack(.calendar, of: scene)

        scene.calendarRouter.showDetails(itemId: "e1", kind: .event, day: "2026-10-16", space: "s1")
        try await eventually { space.itemDetails == ["e1"] }
        XCTAssertEqual(
            calendar.navigator.presentingSheetOrCover as? AppDestination,
            .details(ItemDetailsTarget(kind: .event, id: "e1", tab: .calendar, space: "s1")),
            "A space event opens as its Podrobnosti on the calendar's stack"
        )
        scene.navigation.dismissSheets(in: .calendar)

        scene.calendarRouter.showDetails(itemId: "t1", kind: .task, day: "2026-10-16", space: "s1")
        try await eventually { space.itemDetails == ["e1", "t1"] }

        XCTAssertEqual(space.itemDetailKinds, [.event, .task])
        XCTAssertEqual(
            models.ownContentModels,
            ["overview"],
            "An item of a space gets its model from the space; only the Overview's own overview is made over own data"
        )
        window.close()
    }

    @MainActor
    func testAPersonalEventOpensThePersonalDetailsAndNotTheSpace() async throws {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let window = try SceneWindow()
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        scene.navigation.select(.calendar)
        _ = try await registeredStack(.calendar, of: scene)

        scene.calendarRouter.showDetails(itemId: "e9", kind: .task, day: "2026-10-16", space: nil)
        try await eventually { models.ownContentModels == ["overview", "details"] }

        XCTAssertEqual(space.itemDetails, [])
        window.close()
    }

    // MARK: - Helpers
    @MainActor
    private func registeredStack(_ tab: AppTab, of scene: AppComposition) async throws -> NavigatorStackAdapter {
        try await eventually { scene.navigation.stack(for: tab) != nil }
        return try XCTUnwrap(
            scene.navigation.stack(for: tab) as? NavigatorStackAdapter,
            "The \(tab) tab must register its NavigatorUI stack"
        )
    }
}
