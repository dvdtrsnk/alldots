import CoreKit
@testable import MacCollections
import MacKit
import UniformTypeIdentifiers
import XCTest

/// The lines of the table, and what drags of its rows ask for.
@MainActor
final class CollectionMovesTests: XCTestCase {

    // MARK: - Lines
    func testAFoldedSectionKeepsItsHeadingAndLettersHaveNone() {
        let area = section(.option, "home", ["a", "b"])
        let letter = section(.letter, "A", ["c"])
        let ids = { [area, letter].lines(collapsed: $0).map(\.id) }
        XCTAssertEqual(ids([]), [
            "section:\(area.id)", "row:\(area.id):a", "row:\(area.id):b", "row:\(letter.id):c"
        ])
        XCTAssertEqual(ids([area.id]), ["section:\(area.id)", "row:\(letter.id):c"])
    }

    // MARK: - Drops
    func testADropOnASectionMovesWhatCameFromAnotherOrLiesUnderAProject() {
        let drag = CollectionItemDrag(
            items: [
                .init(id: "same", section: "home", hasParent: false),
                .init(id: "other", section: "work", hasParent: false),
                .init(id: "nested", section: "home", hasParent: true)
            ],
            target: .item(id: "same", title: "Same", databaseKey: "projects")
        )
        XCTAssertEqual(drag.moves(toSection: "home"), [
            .moveToSection(itemId: "other", fromSection: "work", toSection: "home"),
            .moveToSection(itemId: "nested", fromSection: "home", toSection: "home")
        ])
        XCTAssertEqual(drag.movesToTopLevel, [.tree(.clearParent(projectId: "nested"))])
    }

    /// A drop is given no type but the first one of a drag, so that one has to serve both Semp and the table.
    func testARowTravelsAsAnObjectForSempAndAnObjectOfAnotherPageIsNoRow() throws {
        let target = SempTarget.item(id: "a", title: "Ada", databaseKey: "people")
        let row = CollectionItemDrag(items: [.init(id: "a", section: "", hasParent: false)], target: target)
        let provider = NSItemProvider()
        provider.register(row)
        XCTAssertEqual(provider.registeredTypeIdentifiers.first, UTType.sempTarget.identifier)

        let data = try JSONEncoder().encode(row)
        XCTAssertEqual(try JSONDecoder().decode(MacSempDrag.self, from: data).target, target)
        XCTAssertEqual(try JSONDecoder().decode(CollectionItemDrag.self, from: data).items, row.items)
        let foreign = try JSONEncoder().encode(MacSempDrag(target: target))
        XCTAssertThrowsError(try JSONDecoder().decode(CollectionItemDrag.self, from: foreign))
    }

    func testAnItemIsNamedToSempAsWhatItIs() {
        let kinds: [String: SempTargetKind] = [
            "projects": .project, "people": .person, "companies": .company, "events": .event, "files": .file,
            "tasks": .task, "books": .book, "movies": .movie, "recipes": .recipe, "healthRecords": .health,
            "journal": .journal, "transcripts": .recording, "emails": .other
        ]
        for (key, kind) in kinds {
            XCTAssertEqual(SempTarget.item(id: "a", title: "A", databaseKey: key).kind, kind, key)
        }
    }

    func testAProjectCannotBeDroppedOnItselfOrBelowItself() {
        let rows = [("a", 0), ("b", 1), ("c", 2), ("d", 0)].map { id, depth in
            var row = TableRow(ref: RowRef(section: "s", id: id), row: Self.row(id), sectionKey: "s")
            row.depth = depth
            return row
        }
        XCTAssertEqual(CollectionDragState.subtree(of: "a", in: rows), ["a", "b", "c"])
        XCTAssertEqual(CollectionDragState.subtree(of: "d", in: rows), ["d"])
        XCTAssertEqual(CollectionDragState.subtree(of: "elsewhere", in: rows), ["elsewhere"])
    }

    func testADragMovesOnlyWhatEachRowMayDo() {
        let target = SempTarget.item(id: "root", title: "Cottage", databaseKey: "projects")
        let drag = CollectionItemDrag(
            items: [
                // The root of a shared project the person can only read, and a subproject of it.
                .init(id: "root", section: "home", hasParent: false, takesNewSection: true, takesNewParent: true),
                .init(id: "sub", section: "home", hasParent: true, takesNewSection: false, takesNewParent: false)
            ],
            target: target
        )
        XCTAssertEqual(drag.moves(toSection: "work"), [
            .moveToSection(itemId: "root", fromSection: "home", toSection: "work")
        ])
        XCTAssertEqual(drag.moves(under: "p"), [.tree(.move(projectId: "root", parentId: "p"))])
        XCTAssertEqual(drag.movesToTopLevel, [])
        XCTAssertEqual(drag.target, target)
        // Without the tree a subproject keeps its areas though it cannot be nested.
        let flat = CollectionItemDrag(
            items: [.init(id: "sub", section: "home", hasParent: false, takesNewSection: true, takesNewParent: false)],
            target: target
        )
        XCTAssertEqual(flat.moves(toSection: "work"), [
            .moveToSection(itemId: "sub", fromSection: "home", toSection: "work")
        ])
        XCTAssertEqual(flat.moves(under: "p"), [])
        // Under another project, but its section is not the person's to write: its own section takes nothing.
        let nested = CollectionItemDrag(
            items: [.init(id: "root", section: "home", hasParent: true, takesNewSection: false, takesNewParent: true)],
            target: target
        )
        XCTAssertEqual(nested.moves(toSection: "home"), [])
        XCTAssertEqual(nested.movesToTopLevel, [.tree(.clearParent(projectId: "root"))])
    }

    // MARK: - Areas
    func testAnAreaSavesOnlyWhatChanged() {
        let area = CollectionSection(kind: .option, key: "home", label: "Home", color: "#EB4D3D", rows: [])
        XCTAssertNil(AreaEditor.edit(of: area, name: " Home ", colorHex: "#eb4d3d", icon: nil))
        XCTAssertEqual(
            AreaEditor.edit(of: area, name: "House", colorHex: "#EB4D3D", icon: "house.fill"),
            .editSection(key: "home", label: "House", color: nil, icon: "house.fill")
        )
        let plain = CollectionSection(kind: .option, key: "home", label: "Home", color: nil, rows: [])
        XCTAssertNil(AreaEditor.edit(of: plain, name: "Home", colorHex: nil, icon: nil))
        XCTAssertEqual(
            AreaEditor.edit(of: plain, name: "Home", colorHex: "#EB4D3D", icon: nil),
            .editSection(key: "home", label: nil, color: "#EB4D3D", icon: nil)
        )
    }

    // MARK: - Edits
    func testATableWritesValuesAndLeavesTheRestToTheItem() {
        XCTAssertEqual(
            CollectionAction.Table(.setFlag(propertyKey: "pinned", isOn: true), itemIds: ["a", "b"]),
            .setFlag(itemIds: ["a", "b"], propertyKey: "pinned", isOn: true)
        )
        XCTAssertNil(CollectionAction.Table(.unlink(propertyKey: "company"), itemIds: ["a"]))
        let typed = ItemAction.Edit.setText(propertyKey: "note", text: "Mine", shown: "Old")
        XCTAssertEqual(
            CollectionAction.Table(typed, itemIds: ["a", "b"], on: "b"),
            .setText(itemIds: ["a", "b"], propertyKey: "note", text: "Mine", shown: ["b": "Old"])
        )
    }

    // MARK: - Helpers
    private func section(_ kind: SectionKind, _ key: String, _ ids: [String]) -> CollectionSection {
        CollectionSection(kind: kind, key: key, label: key, color: nil, rows: ids.map(Self.row))
    }

    private static func row(_ id: String) -> CollectionRow {
        CollectionRow(id: id, title: id, group: nil, date: nil, subtitle: [], fileType: nil)
    }
}
