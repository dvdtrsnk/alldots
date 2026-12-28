import SharedSDK
import XCTest

@testable import CoreKit

/// A project a task or an event can be put in, with the place it has in the tree of projects.
final class ProjectRefMappingTests: XCTestCase {

    func testATopLevelProjectHasNoParentAndItsPathIsItsName() {
        let mapped = CoreKit.ProjectRef(ProjectKotlin.topLevel(id: "a", title: "Renovation", color: "#AF52DE"))
        XCTAssertEqual(mapped, CoreKit.ProjectRef(id: "a", title: "Renovation", color: "#AF52DE"))
        XCTAssertNil(mapped.parentId)
        XCTAssertEqual(mapped.ancestors, [])
        XCTAssertEqual(mapped.path, ["Renovation"])
    }

    func testANestedProjectKeepsItsParentAndTheNamesAboveItTopLevelFirst() {
        let kotlin = ProjectKotlin.nested(
            id: "c",
            title: "Kitchen",
            parentId: "b",
            ancestors: ["Renovation", "Painting"],
            color: "#34C759"
        )
        let mapped = CoreKit.ProjectRef(kotlin)
        XCTAssertEqual(
            mapped,
            CoreKit.ProjectRef(
                id: "c",
                title: "Kitchen",
                color: "#34C759",
                parentId: "b",
                ancestors: ["Renovation", "Painting"]
            )
        )
        XCTAssertEqual(mapped.path, ["Renovation", "Painting", "Kitchen"])
        XCTAssertEqual(ProjectPath.text(mapped.path), "Renovation > Painting > Kitchen")
    }

    func testAProjectOfASharedSpaceKeepsItsSpaceItsMarkAndThatItIsReadOnly() {
        let kotlin = SharedSDK.ProjectRef(
            id: "s",
            title: "Cottage",
            color: nil,
            parentId: nil,
            ancestors: [],
            spaceId: "space",
            isShared: true,
            readOnly: true, eventColor: nil
        )
        XCTAssertEqual(
            CoreKit.ProjectRef(kotlin),
            CoreKit.ProjectRef(id: "s", title: "Cottage", spaceId: "space", isShared: true, readOnly: true)
        )
    }

    func testAProjectMadeWithoutASpaceHasNoSpaceAndNoMark() {
        let made = CoreKit.ProjectRef(id: "a", title: "Renovation")
        XCTAssertNil(made.spaceId)
        XCTAssertFalse(made.isShared)
        XCTAssertFalse(made.readOnly)
    }

    func testTwoProjectsOfOneNameAreNotTheSameProject() {
        let top = CoreKit.ProjectRef(ProjectKotlin.topLevel(id: "d", title: "Painting"))
        let nested = CoreKit.ProjectRef(
            ProjectKotlin.nested(id: "b", title: "Painting", parentId: "a", ancestors: ["Renovation"])
        )
        XCTAssertNotEqual(top, nested)
        XCTAssertNotEqual(top.path, nested.path)
    }

    func testTheEventColorArrivesAsTheSharedLayerWorkedItOut() {
        for color in ["#111111", nil] {
            let kotlin = SharedSDK.ProjectRef(
                id: "p", title: "Chata", color: nil, parentId: nil, ancestors: [], spaceId: "s1", isShared: true,
                readOnly: false, eventColor: color
            )
            XCTAssertEqual(CoreKit.ProjectRef(kotlin).eventColor, color)
        }
    }
}
