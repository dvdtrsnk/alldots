import CoreKit
@testable import MacCollections
import XCTest

@MainActor
final class CollectionBulkEditTests: XCTestCase {

    // MARK: - Choices
    func testAChoiceIsAddedToEveryItemThatLacksItAndEachKeepsItsOwn() {
        let table = table(["a": ["home"], "b": ["work"], "c": ["home", "work"]])
        XCTAssertEqual(table.choices(adding: ["work"], removing: [], of: "tags", for: ["a", "b", "c"]), [
            .setChoices(itemIds: ["a"], propertyKey: "tags", keys: ["home", "work"])
        ])
        XCTAssertEqual(table.choices(adding: [], removing: ["home"], of: "tags", for: ["a", "b", "c"]), [
            .setChoices(itemIds: ["a"], propertyKey: "tags", keys: []),
            .setChoices(itemIds: ["c"], propertyKey: "tags", keys: ["work"])
        ])
        XCTAssertEqual(table.choices(adding: ["work"], removing: [], of: "missing", for: ["a"]), [])
    }

    // MARK: - Sections
    func testSectionsStandForThePropertyThatHasTheirChoices() {
        var state = CollectionState(phase: .content, table: table([:]))
        state.sections = [CollectionSection(kind: .option, key: "home", label: "Home", color: nil, rows: [])]
        XCTAssertNil(state.sectionPropertyKey)
        state.sectionsMovable = true
        XCTAssertEqual(state.sectionPropertyKey, "tags")
        state.sections = [CollectionSection(kind: .month, key: "2026-12", label: "", color: nil, rows: [])]
        XCTAssertNil(state.sectionPropertyKey)
    }

    // MARK: - Helpers
    private func table(_ held: [String: [String]]) -> CollectionTable {
        let options = ["home", "work"].map { FieldOption(key: $0, label: $0, color: nil) }
        return CollectionTable(
            titleKey: "name",
            titleName: "Name",
            columns: [CollectionColumn(propertyKey: "tags", name: "Tags", kind: .multiSelect, options: options)],
            cells: held.mapValues { keys in
                ["tags": CollectionCell(content: .choices(options.filter { keys.contains($0.key) }))]
            }
        )
    }
}
