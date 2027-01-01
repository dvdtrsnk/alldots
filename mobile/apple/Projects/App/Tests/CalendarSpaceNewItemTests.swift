import CoreKit
import NavigatorUI
import XCTest

@testable import Alldots

/// The new item sheet of the calendar, over a scripted model that offers a shared project: the scene presents it on
/// the calendar's stack, the sheet takes its model from the scene, and an item created in the shared project dismisses
/// it.
final class CalendarSpaceNewItemTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testAnEventCreatedInASharedProjectDismissesTheSheetThatOfferedIt() async throws {
        let family = ProjectRef(id: "p1", title: "Family", color: "#0B8043", spaceId: "s1", isShared: true)
        let model = ScriptedNewItemScreenModel(
            state: NewItemState(
                phase: .editing,
                groups: [
                    NewItemCalendarGroup(calendars: [
                        NewItemCalendar(id: "personal", name: "Personal", color: "#5856D6", isDefault: true)
                    ])
                ],
                defaultDay: "2026-10-16",
                projects: [family]
            )
        )
        let models = SignedInModels()
        models.scriptedNewItem = model
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        scene.navigation.select(.calendar)
        let calendar = try await registeredStack(.calendar, of: scene)

        scene.calendarRouter.showNewItem(day: "2026-10-16", startMinutes: 540) {}
        try await eventually { model.observations > 0 }

        XCTAssertEqual(
            calendar.navigator.presentingSheetOrCover as? AppDestination,
            .newItem(day: "2026-10-16", startMinutes: 540)
        )
        XCTAssertEqual(models.newItemDays, ["2026-10-16"], "The sheet's model comes from the scene")
        XCTAssertEqual(model.state.projects, [family], "The sheet is made over the state that offers the project")

        model.emit(.created(itemId: "e-space"))
        try await eventually { calendar.navigator.presentingSheetOrCover == nil }

        XCTAssertNil(
            calendar.navigator.presentingSheetOrCover,
            "An item created in the shared project dismisses the sheet"
        )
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
