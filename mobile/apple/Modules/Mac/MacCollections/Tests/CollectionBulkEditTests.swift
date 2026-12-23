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
}
