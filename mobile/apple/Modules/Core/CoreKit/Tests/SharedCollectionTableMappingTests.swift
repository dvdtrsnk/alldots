import SharedSDK
import XCTest

@testable import CoreKit

/// Checks how a collection crosses the bridge as a table, and the actions a table sends.
@MainActor
final class SharedCollectionTableMappingTests: XCTestCase {

    // MARK: - State
    func testATableMapsItsColumnsItsCellsAndItsOrder() {
        let mapped = SharedCollectionScreenModel.table(sharedTable)
        let done = FieldOption(key: "done", label: "Done", color: "#8E8E93")
        XCTAssertEqual(mapped, CollectionTable(
            titleKey: "name",
            titleName: "Name",
            columns: [
                CollectionColumn(propertyKey: "status", name: "Status", kind: .select, options: [done]),
                CollectionColumn(
                    propertyKey: "file",
                    name: "File",
                    kind: .file,
                    isSystem: true,
                    isEditable: false,
                    isSortable: false
                )
            ],
            cells: ["p1": [
                "status": CollectionCell(content: .choices([done])),
                "file": CollectionCell(
                    content: .empty,
                    isEditable: false,
                    origin: ValueOrigin(kind: .derived, sources: [], brokenBy: nil)
                )
            ], "e1": [:]],
            pictures: ["p1": ItemPicture(propertyKey: "cover", blobId: "b1")],
            sort: ColumnSort(propertyKey: "status", isDescending: true),
            locks: ["e1": .guestsInvited],
            sharedRecords: ["e1": CoreKit.SharedRecord(userId: "u1", displayName: "Eva", mine: true, canRemove: false)]
        ))
    }

    // MARK: - Actions
    func testEveryActionOfATableIsMapped() {
        let action = { SharedCollectionScreenModel.action(.table($0)) as? NSObject }
        let ids = ["p1", "p2"]
        XCTAssertEqual(action(.show), SharedSDK.CollectionActionTableShow.shared)
        XCTAssertEqual(action(.subprojects(.close)), SharedSDK.CollectionActionTableSubprojectsClose.shared)
        XCTAssertEqual(action(.subprojects(.leave)), SharedSDK.CollectionActionTableSubprojectsLeave.shared)
        XCTAssertEqual(
            action(.sort(ColumnSort(propertyKey: "date", isDescending: true))),
            SharedSDK.CollectionActionTableSort(propertyKey: "date", descending: true)
        )
        XCTAssertEqual(action(.sort(nil)), SharedSDK.CollectionActionTableSort(propertyKey: nil, descending: false))
        XCTAssertEqual(
            action(.setText(itemIds: ids, propertyKey: "note", text: "Hi")),
            SharedSDK.CollectionActionTableSetText(itemIds: ids, propertyKey: "note", text: "Hi", shown: [:])
        )
        XCTAssertEqual(
            action(.setText(itemIds: ids, propertyKey: "note", text: "Hi", shown: ["a": "Old"])),
            SharedSDK.CollectionActionTableSetText(itemIds: ids, propertyKey: "note", text: "Hi", shown: ["a": "Old"])
        )
        XCTAssertEqual(
            action(.setNumber(itemIds: ids, propertyKey: "year", number: 2.5)),
            SharedSDK.CollectionActionTableSetNumber(
                itemIds: ids,
                propertyKey: "year",
                number: KotlinDouble(double: 2.5)
            )
        )
        XCTAssertEqual(
            action(.setNumber(itemIds: ids, propertyKey: "year", number: nil)),
            SharedSDK.CollectionActionTableSetNumber(itemIds: ids, propertyKey: "year", number: nil)
        )
        XCTAssertEqual(
            action(.setFlag(itemIds: ids, propertyKey: "pinned", isOn: true)),
            SharedSDK.CollectionActionTableSetFlag(itemIds: ids, propertyKey: "pinned", on: true)
        )
        XCTAssertEqual(
            action(.setChoices(itemIds: ids, propertyKey: "tags", keys: ["a", "b"])),
            SharedSDK.CollectionActionTableSetChoices(itemIds: ids, propertyKey: "tags", keys: ["a", "b"])
        )
        XCTAssertEqual(
            action(.changeChoices(itemIds: ids, propertyKey: "tags", added: ["a"], removed: ["b"])),
            SharedSDK.CollectionActionTableChangeChoices(
                itemIds: ids,
                propertyKey: "tags",
                added: ["a"],
                removed: ["b"]
            )
        )
        XCTAssertEqual(action(.delete(itemIds: ids)), SharedSDK.CollectionActionTableDelete(itemIds: ids))
    }
}

// MARK: - Helpers
private extension SharedCollectionTableMappingTests {

    /// A table of an item, with a status it holds and a file computed from another item, and of a locked event.
    var sharedTable: SharedSDK.CollectionTable {
        let option = SharedSDK.OptionView(key: "done", label: "Done", color: "#8E8E93", icon: nil)
        let status = SharedSDK.CollectionColumn(
            propertyKey: "status",
            name: "Status",
            kind: .select,
            options: [option],
            system: false,
            editable: true,
            sortable: true
        )
        let file = SharedSDK.CollectionColumn(
            propertyKey: "file",
            name: "File",
            kind: .file,
            options: [],
            system: true,
            editable: false,
            sortable: false
        )
        let held = SharedSDK.CollectionCell(
            propertyKey: "status",
            content: SharedSDK.FieldContentChoices(options: [option]),
            editable: true,
            origin: nil
        )
        let derived = SharedSDK.CollectionCell(
            propertyKey: "file",
            content: SharedSDK.FieldContentEmpty.shared,
            editable: false,
            origin: SharedSDK.OriginView(kind: .derived, sources: [], brokenBy: nil)
        )
        let picture = SharedSDK.ItemPicture(propertyKey: "cover", blobId: "b1")
        return SharedSDK.CollectionTable(
            titleKey: "name",
            titleName: "Name",
            columns: [status, file],
            rows: [
                SharedSDK.CollectionTableRow(itemId: "p1", cells: [held, derived], picture: picture, calendarLock: nil,
                    sharedRecord: nil),
                SharedSDK.CollectionTableRow(itemId: "e1", cells: [], picture: nil, calendarLock: .guestsInvited,
                    sharedRecord: SharedSDK.SharedRecord(userId: "u1", displayName: "Eva", mine: true, canRemove: false))
            ],
            sort: SharedSDK.ColumnSort(propertyKey: "status", descending: true)
        )
    }
}
