import CoreKit
import NavigatorUI
import SwiftUI
import XCTest

@testable import Alldots

/// The members of a shared space on the app's screens: the list of the tasks assigned to the person and the member
/// picker both get their models from the space and never from the person's own data.
final class SpaceMembersNavigationTests: XCTestCase {

    // MARK: - Assigned to me
    @MainActor
    func testTheAssignedToMeListOfASpaceIsMadeByTheSpaceAndNoneOverOwnData() async throws {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let start = TasksStart(tab: .assignedToMe)

        scene.navigation.push(.tasks(start, tab: .overview, space: "s1"), in: .overview)

        try await eventually { space.tasks == [start] }
        XCTAssertEqual(space.tasks, [start], "The space's own factory must make the list of the assigned tasks")
        XCTAssertEqual(models.ownContentModels, ["overview"], "No list of tasks may be made over the person's own data")
        window.close()
    }

    // MARK: - Member picker
    @MainActor
    func testTheMemberPickerOfASpaceOpensOverTheSpaceMarkingTheChosenMembers() async throws {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let scene = AppComposition(models: models)
        var confirmed: [[String]] = []
        let window = try SceneWindow(closedAfter: self)

        try await window.show(
            AppScene.memberPicker(in: "s1", composition: scene)(["u1", "u2"]) { confirmed.append($0) }
        )

        try await eventually { space.memberPickers == [["u1", "u2"]] }
        XCTAssertEqual(space.memberPickers, [["u1", "u2"]], "The picker must come from the space, marked as chosen")
        XCTAssertEqual(models.ownContentModels, [], "The picker must not make a model over the person's own data")
        XCTAssertEqual(confirmed, [], "Nothing is handed over before the person confirms")
        window.close()
    }

    @MainActor
    func testThePickerOfARowOfTheMergedListIsMadeByTheRowsTenant() {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let destination = TasksDestination(
            start: TasksStart(), tab: .overview, space: nil, composition: AppComposition(models: models)
        )

        _ = destination.makeMembers(spaceId: "s1", chosen: ["u1"])

        XCTAssertEqual(space.memberPickers, [["u1"]])
        XCTAssertEqual(models.ownContentModels, [])
    }

    @MainActor
    func testThePickerOfTheNewItemSheetIsMadeByTheTenantOfTheProject() {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let sheet = NewItemSheet(day: "2026-12-28", startMinutes: nil, composition: AppComposition(models: models))

        _ = sheet.makeMembers(spaceId: "s1", chosen: ["u1"])

        XCTAssertEqual(space.memberPickers, [["u1"]])
        XCTAssertEqual(models.ownContentModels, [])
    }

    @MainActor
    func testThePersonalDataHasNoMembersToPick() {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let scene = AppComposition(models: models)

        let picker = scene.makeMemberPicker(in: nil, chosen: ["u1"])

        XCTAssertEqual(picker.state, MemberPickerState(phase: .content))
        XCTAssertEqual(space.memberPickers, [], "A personal screen must not ask a space for its members")
    }
}
