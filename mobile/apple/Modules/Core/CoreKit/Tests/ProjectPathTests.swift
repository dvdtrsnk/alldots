import XCTest

@testable import CoreKit

/// The project path every picker shows: "Parent > Child".
final class ProjectPathTests: XCTestCase {

    // MARK: - Text
    func testATopLevelProjectIsItsName() {
        XCTAssertEqual(ProjectPath.text(["Parent"]), "Parent")
    }

    func testANestedProjectIsItsNamesFromTheTopJoinedBySeparator() {
        XCTAssertEqual(ProjectPath.text(["Parent", "Child", "Leaf"]), "Parent > Child > Leaf")
        XCTAssertEqual(ProjectPath.separator, " > ")
    }

    func testAProjectRefTellsItsPathFromItsAncestors() {
        let child = ProjectRef(id: "c", title: "Child", parentId: "p", ancestors: ["Parent"])
        XCTAssertEqual(child.path, ["Parent", "Child"])
        XCTAssertEqual(ProjectRef(id: "p", title: "Parent").path, ["Parent"])
        XCTAssertNil(ProjectRef(id: "p", title: "Parent").parentId)
        XCTAssertEqual(child.parentId, "p")
    }
}
