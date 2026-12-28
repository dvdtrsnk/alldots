import CoreKit
@testable import MacShell
import XCTest

final class ProjectOutlineTests: XCTestCase {

    /// Work shows A with B and C below; Home shows B on its own, because A is not in it, and D.
    private let outline = ProjectOutline(sections: [
        section("work", [row("a", 0), row("b", 1, hasParent: true), row("c", 2, hasParent: true)]),
        section("home", [row("b", 0, hasParent: true), row("c", 1, hasParent: true), row("d", 0)])
    ])

    func testEachProjectStandsOnceUnderItsParentWhateverAreasShowIt() {
        XCTAssertEqual(outline.roots, ["a", "d"])
        XCTAssertEqual(outline.nodes["a"]?.children, ["b"])
        XCTAssertEqual(outline.nodes["b"]?.children, ["c"])
    }

    func testOnlyTheProjectsBelowAnOpenOneShow() {
        let rows = outline.rows(from: outline.roots) { $0 == "a" }
        XCTAssertEqual(rows.map(\.id), ["a", "b", "d"])
        XCTAssertEqual(rows.map(\.depth), [0, 1, 0])
        XCTAssertEqual(rows.map(\.isExpanded), [true, false, false])
    }

    func testAProjectShownBeforeItsParentStillStandsUnderIt() {
        let outline = ProjectOutline(sections: [
            Self.section("home", [Self.row("b", 0, hasParent: true)]),
            Self.section("work", [Self.row("a", 0), Self.row("b", 1, hasParent: true)])
        ])
        XCTAssertEqual(outline.roots, ["a"])
    }

    func testARowKnowsItsTenantWhetherItIsTheRootOfASharedProjectAndWhatThePersonMayDo() {
        let cases: [(access: Access, canEdit: Bool)] = [
            (Access(), true),
            (Access(spaceId: "s", isShared: true), true),
            (Access(spaceId: "s"), true),
            (Access(spaceId: "s", isShared: true, readOnly: true), false),
            (Access(spaceId: "s", readOnly: true), false),
            // The shared rows say who may be moved: the menu takes their answer whatever the role reads.
            (Access(spaceId: "s", isShared: true, readOnly: true, takesNewParent: false), false),
            (Access(spaceId: "s", readOnly: true, takesNewParent: true), false)
        ]
        for (access, canEdit) in cases {
            let row = CollectionRow(
                id: "a", title: "a", group: nil, date: nil, subtitle: [], fileType: nil,
                spaceId: access.spaceId, isShared: access.isShared, readOnly: access.readOnly,
                takesNewParent: access.takesNewParent
            )
            let outline = ProjectOutline(sections: [Self.section("home", [
                ProjectTreeRow(row: row, depth: 0, childCount: 0, expanded: true, dimmed: false, hasParent: false)
            ])])
            let node = outline.nodes["a"]
            XCTAssertEqual(node?.spaceId, access.spaceId)
            XCTAssertEqual(node?.isShared, access.isShared)
            XCTAssertEqual(node?.canEdit, canEdit, "\(access)")
            XCTAssertEqual(node?.takesNewParent, access.takesNewParent, "\(access)")
            XCTAssertEqual(node?.sempTarget(named: "Cottage").spaceId, access.spaceId)
        }
    }

    // MARK: - Values
    private struct Access {

        var spaceId: String?
        var isShared = false
        var readOnly = false
        var takesNewParent = true
    }

    private static func section(_ key: String, _ tree: [ProjectTreeRow]) -> CollectionSection {
        CollectionSection(kind: .option, key: key, label: key, color: nil, rows: tree.map(\.row), tree: tree)
    }

    private static func row(_ id: String, _ depth: Int, hasParent: Bool = false) -> ProjectTreeRow {
        ProjectTreeRow(
            row: CollectionRow(id: id, title: id, group: nil, date: nil, subtitle: [], fileType: nil),
            depth: depth, childCount: 0, expanded: true, dimmed: false, hasParent: hasParent
        )
    }
}
