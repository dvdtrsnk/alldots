import CoreKit
import XCTest

@testable import CollectionsFeature

/// How the relation picker names a candidate: a project by its path, any other item by its title.
final class RelationPickerPathTests: XCTestCase {

    func testAProjectUnderAnotherIsShownWithTheNamesAboveIt() {
        let child = FieldTarget(
            id: "c",
            databaseKey: "projects",
            title: "Child",
            color: nil,
            path: ["Parent", "Child"]
        )
        XCTAssertEqual(RelationPickerSheet.name(of: child), "Parent > Child")
        XCTAssertEqual(RelationPickerSheet.spokenName(of: child), "Parent, Child")
    }

    func testATopLevelProjectIsShownByItsName() {
        let top = FieldTarget(id: "p", databaseKey: "projects", title: "Parent", color: nil, path: ["Parent"])
        XCTAssertEqual(RelationPickerSheet.name(of: top), "Parent")
        XCTAssertEqual(RelationPickerSheet.spokenName(of: top), "Parent")
    }

    func testAnItemOfAnotherDatabaseIsShownByItsTitle() {
        let company = FieldTarget(id: "c", databaseKey: "companies", title: "Novák Web", color: nil)
        XCTAssertTrue(company.path.isEmpty)
        XCTAssertEqual(RelationPickerSheet.name(of: company), "Novák Web")
        XCTAssertEqual(RelationPickerSheet.spokenName(of: company), "Novák Web")
    }
}
