import CoreKit
import NavigatorUI
import XCTest

@testable import Alldots

/// An item of a shared space that the calendar shows opens in its space's screens, over scripted models.
final class CalendarSpaceNavigationTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testATappedSpaceEventOpensItsPodrobnostiInTheSpaceAndMakesItsPageOnlyWhenItIsShown() async throws {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        scene.navigation.select(.calendar)
        let calendar = try await registeredStack(.calendar, of: scene)

        scene.calendarRouter.showDetails(itemId: "e1", kind: .event, day: "2026-10-16", space: "s1")
        try await eventually { space.itemDetails == ["e1"] }

        XCTAssertEqual(space.itemDetailKinds, [.event])
        XCTAssertEqual(space.meetings, [], "The page is made when the switch shows it")
        XCTAssertEqual(
            calendar.navigator.presentingSheetOrCover as? AppDestination,
            .details(ItemDetailsTarget(kind: .event, id: "e1", tab: .calendar, space: "s1")),
            "A space event opens as its sheet on the calendar's stack"
        )
        XCTAssertEqual(
            models.ownContentModels,
            ["overview"],
            "An item of a space gets its model from the space; only the Overview's own overview is made over own data"
        )
        window.close()
    }

    @MainActor
    func testATappedSpaceTaskOpensTheDetailsOfTheSpace() async throws {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        scene.navigation.select(.calendar)
        let calendar = try await registeredStack(.calendar, of: scene)

        scene.calendarRouter.showDetails(itemId: "t1", kind: .task, day: "2026-10-16", space: "s1")
        try await eventually { space.itemDetails == ["t1"] }

        XCTAssertEqual(space.itemDetailKinds, [.task])
        XCTAssertEqual(
            calendar.navigator.presentingSheetOrCover as? AppDestination,
            .details(ItemDetailsTarget(kind: .task, id: "t1", tab: .calendar, space: "s1")),
            "A space task opens as its Podrobnosti on the calendar's stack"
        )
        XCTAssertEqual(models.ownContentModels, ["overview"])
        window.close()
    }

    @MainActor
    func testAPersonalEventOpensThePersonalDetailsAndNotTheSpace() async throws {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        scene.navigation.select(.calendar)
        let calendar = try await registeredStack(.calendar, of: scene)

        scene.calendarRouter.showDetails(itemId: "e9", kind: .event, day: "2026-10-16", space: nil)
        try await eventually { models.ownContentModels == ["overview", "details"] }

        XCTAssertEqual(models.ownContentModels, ["overview", "details"])
        XCTAssertEqual(
            calendar.navigator.presentingSheetOrCover as? AppDestination,
            .details(ItemDetailsTarget(kind: .event, id: "e9", tab: .calendar, space: nil))
        )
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

    @MainActor
    func testASpaceEventOpenedOnItsPageMakesThePageOfTheSpaceAndItsRecorderOverTheSpaceModels() async throws {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        scene.navigation.select(.calendar)
        _ = try await registeredStack(.calendar, of: scene)

        scene.navigation.showDetails(kind: .event, id: "e1", from: .calendar, opening: .page, space: "s1")
        try await eventually { space.meetings == ["e1"] && space.recorders == ["e1"] }

        XCTAssertEqual(space.itemDetails, [], "Podrobnosti is made when the switch shows it")
        XCTAssertEqual(models.ownContentModels, ["overview"], "Nothing of the page is made over own data")
        window.close()
    }

    @MainActor
    func testAPageTheServerRefusedTheMemberLeavesTheSheetWithItsPodrobnostiOfTheSpace() async throws {
        let space = RecordingSpaceModels()
        space.meetingState = MeetingState(
            phase: .error, failure: .unauthorized, inSpace: true, readOnly: true, pageRefused: true
        )
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        scene.navigation.select(.calendar)
        _ = try await registeredStack(.calendar, of: scene)

        scene.navigation.showDetails(kind: .event, id: "o1", from: .calendar, opening: .page, space: "s1")

        try await eventually { space.itemDetails == ["o1"] }
        XCTAssertEqual(space.meetings, ["o1"])
        XCTAssertEqual(models.ownContentModels, ["overview"])
        window.close()
    }
}
