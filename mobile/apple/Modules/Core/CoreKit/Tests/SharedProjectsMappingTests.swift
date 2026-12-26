import SharedSDK
import XCTest

@testable import CoreKit

/// Checks what the bridges map of shared projects, with Kotlin values built here.
final class SharedProjectsMappingTests: XCTestCase {

    @MainActor
    func testCollectionMapsTheMoveAnswersAndTheTenantOfAnOpenedItem() {
        let action = SharedCollectionScreenModel.action
        XCTAssertEqual(action(.confirmMove) as? NSObject, SharedSDK.CollectionActionConfirmMove.shared)
        XCTAssertEqual(action(.dismissMove) as? NSObject, SharedSDK.CollectionActionDismissMove.shared)
        XCTAssertEqual(
            SharedCollectionScreenModel.effect(
                SharedSDK.CollectionEffectOpenItem(itemId: "g", databaseKey: "projects", spaceId: "s1")
            ),
            .openItem(itemId: "g", databaseKey: "projects", spaceId: "s1")
        )
    }

    @MainActor
    func testCollectionMapsWhatItSaysOfSharedProjects() {
        // The two rights differ in each case, so a field that is not mapped keeps its default and fails one of them.
        for (parent, section) in [(false, true), (true, false)] {
            let row = SharedSDK.CollectionRow(
                id: "g", title: "Garden", group: nil, date: nil, subtitle: [], fileType: nil, rating: nil,
                subproject: nil, subprojectColor: nil, color: nil, spaceId: "s1", isShared: true, readOnly: true,
                takesNewParent: parent, takesNewSection: section
            )
            XCTAssertEqual(
                SharedCollectionScreenModel.row(row),
                CollectionRow(
                    id: "g", title: "Garden", group: nil, date: nil, subtitle: [], fileType: nil,
                    spaceId: "s1", isShared: true, readOnly: true, takesNewParent: parent, takesNewSection: section
                )
            )
        }
        let candidate = SharedSDK.MoveCandidate(
            id: "g", title: "Garden", path: ["Garden"], spaceId: "s1", isShared: true
        )
        let picker = SharedSDK.MovePicker(
            projectId: "b", title: "B", canClearParent: false, search: "", candidates: [candidate]
        )
        XCTAssertEqual(
            SharedCollectionScreenModel.picker(picker).candidates,
            [MoveCandidate(id: "g", title: "Garden", path: ["Garden"], spaceId: "s1", isShared: true)]
        )
    }

    @MainActor
    func testItemMapsWhatItSaysOfSharedProjects() {
        let header = SharedSDK.ItemHeader(
            itemId: "g", databaseId: "db", databaseKey: "projects", databaseName: "Projects", icon: nil,
            color: nil, title: "Garden", readOnly: true, isShared: true
        )
        XCTAssertTrue(SharedItemScreenModel.header(header).readOnly)
        XCTAssertTrue(SharedItemScreenModel.header(header).isShared)
        let line = SharedSDK.ProjectLine(
            id: "g", title: "Garden", color: nil, closed: false, spaceId: "s1", isShared: true
        )
        XCTAssertEqual(
            SharedItemScreenModel.line(line),
            ProjectLine(id: "g", title: "Garden", color: nil, closed: false, spaceId: "s1", isShared: true)
        )
        let target = SharedSDK.TargetView(
            id: "g", databaseKey: "projects", title: "Garden", color: nil, path: [], spaceId: "s1", isShared: true
        )
        XCTAssertEqual(
            FieldTarget(target),
            FieldTarget(id: "g", databaseKey: "projects", title: "Garden", color: nil, spaceId: "s1", isShared: true)
        )
        let group = SharedSDK.PersonalLinkGroup(
            databaseId: "d", databaseKey: "events", databaseName: "Events", count: 2,
            items: [SharedSDK.PersonalLinkItem(id: "e", title: "Dentist")]
        )
        XCTAssertEqual(
            SharedItemScreenModel.personalLinks(group),
            PersonalLinkGroup(
                databaseId: "d", databaseKey: "events", databaseName: "Events", count: 2,
                items: [PersonalLinkItem(id: "e", title: "Dentist")]
            )
        )
    }

    @MainActor
    func testItemMapsTheMoveAnswersAndOpeningAPersonalLink() {
        let action = SharedItemScreenModel.action
        XCTAssertEqual(action(.confirmMove) as? NSObject, SharedSDK.ItemActionConfirmMove.shared)
        XCTAssertEqual(action(.dismissMove) as? NSObject, SharedSDK.ItemActionDismissMove.shared)
        XCTAssertEqual(
            action(.navigate(.openPersonalLink(itemId: "e", databaseKey: "events"))) as? NSObject,
            SharedSDK.ItemActionNavigateOpenPersonalLink(itemId: "e", databaseKey: "events")
        )
        XCTAssertEqual(
            SharedItemScreenModel.effect(
                SharedSDK.ItemEffectOpenItem(itemId: "g", databaseKey: nil, spaceId: "s1")
            ),
            .openItem(itemId: "g", databaseKey: nil, spaceId: "s1")
        )
    }
}

// MARK: - Overview
extension OverviewMappingTests {

    @MainActor
    func testOverviewMapsTheSharedProjectsAndTheOnesThatWereNotRead() {
        let shared = SharedSDK.OverviewProjectItem(
            id: "g", name: "Garden", color: nil, status: nil, closed: false, spaceId: "s1", isShared: true
        )
        let state = overviewState(
            .content, projects: [shared], unavailableProjects: ["Club"]
        )

        guard case .content(let content) = SharedOverviewScreenModel.state(state)
        else { return XCTFail("Content expected") }

        XCTAssertEqual(
            content.projects,
            [OverviewProject(id: "g", name: "Garden", color: nil, status: nil, spaceId: "s1", isShared: true)]
        )
        XCTAssertEqual(content.unavailableProjects, ["Club"])
        XCTAssertEqual(
            SharedOverviewScreenModel.target(SharedSDK.OverviewTargetProject(id: "g", spaceId: "s1")),
            .project(id: "g", spaceId: "s1")
        )
    }
}
