import CoreKit
import XCTest

@testable import CollectionsFeature

final class ProjectTreeLayoutTests: XCTestCase {

    // MARK: - Helpers
    private static func row(_ id: String, depth: Int = 0, children: Int = 0) -> ProjectTreeRow {
        ProjectTreeRow(
            row: CollectionRow(id: id, title: "Project \(id)", group: nil, date: nil, subtitle: [], fileType: nil),
            depth: depth,
            childCount: children,
            expanded: children > 0,
            dimmed: false,
            hasParent: depth > 0
        )
    }

    // MARK: - The space of a chevron
    func testASectionWithAProjectThatHasProjectsUnderItKeepsTheSpaceOfAChevronForEveryRow() {
        let rows = [Self.row("a", children: 1), Self.row("b", depth: 1), Self.row("c")]
        XCTAssertTrue(rows.hasDisclosures)
    }

    func testASectionWhoseProjectsHaveNoneUnderThemKeepsNoSpace() {
        XCTAssertFalse([Self.row("a"), Self.row("b")].hasDisclosures)
    }

    func testASectionWithNoRowsKeepsNoSpace() {
        XCTAssertFalse([ProjectTreeRow]().hasDisclosures)
    }
}
