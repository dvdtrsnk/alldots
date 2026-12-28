import CoreKit
@testable import MacCollections
import XCTest

final class CollectionBulkEditTests: XCTestCase {

    func testWhatChangedOnOneItemIsChangedOnAllOfThem() {
        let options = ["home", "work", "garden"].map { FieldOption(key: $0, label: $0, color: nil) }
        let table = CollectionTable(
            titleKey: "name",
            titleName: "Name",
            columns: [
                CollectionColumn(propertyKey: "tags", name: "Tags", kind: .multiSelect, options: options),
                CollectionColumn(propertyKey: "status", name: "Status", kind: .select, options: options)
            ],
            cells: ["a": ["tags": CollectionCell(content: .choices([options[0], options[1]]))]]
        )
        XCTAssertEqual(
            table.changing("tags", to: ["work", "garden"], on: "a", for: ["a", "b"]),
            .changeChoices(itemIds: ["a", "b"], propertyKey: "tags", added: ["garden"], removed: ["home"])
        )
        XCTAssertNil(table.changing("status", to: ["work"], on: "a", for: ["a", "b"]))
        XCTAssertNil(table.changing("missing", to: ["work"], on: "a", for: ["a", "b"]))
    }

    func testASelectionWritesOnlyWhatEachRowMayTake() {
        let rows = [("mine", false, false), ("root", true, true), ("below", true, false)].map { id, readOnly, shared in
            CollectionRow(
                id: id, title: id, group: nil, date: nil, subtitle: [], fileType: nil, spaceId: "s",
                isShared: shared, readOnly: readOnly
            )
        }
        let state = CollectionState(sections: [
            CollectionSection(kind: .option, key: "home", label: "Home", color: nil, rows: rows)
        ])
        let ids = ["mine", "root", "below", "unloaded"]
        XCTAssertEqual(state.editable(ids, "status"), ["mine", "unloaded"])
        XCTAssertEqual(state.editable(ids, "tags"), ids)
        XCTAssertEqual(state.editable(ids, "parent"), ["mine", "root", "unloaded"])
        XCTAssertEqual(["mine", "root", "below"].map { state.offersDeletion([$0]) }, [true, true, false])
        XCTAssertTrue(state.offersDeletion(["mine", "below"]))
        var tabled = state
        tabled.table = CollectionTable(
            titleKey: "name", titleName: "Name", columns: [],
            cells: ["below": ["privateNote": CollectionCell(content: .empty, isEditable: true)]]
        )
        XCTAssertEqual(tabled.editable(["below"], "privateNote"), ["below"], "The shared cell answers")
    }
}
