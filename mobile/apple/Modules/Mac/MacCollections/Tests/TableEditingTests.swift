import CoreKit
@testable import MacCollections
import XCTest

final class TableEditingTests: XCTestCase {

    // MARK: - Properties
    private let title = TableCursor.Cell(row: RowRef(section: "a", id: "i1"), column: TableCursor.title)
    private let moved = TableCursor.Cell(row: RowRef(section: "b", id: "i1"), column: TableCursor.title)
    private let note = TableCursor.Cell(row: RowRef(section: "a", id: "i2"), column: "note")

    // MARK: - Ending
    func testOnlyTheEditedCellEndsTheEditing() {
        var editing = TableEditing()
        editing.begin(at: title)
        editing.begin(at: note)
        XCTAssertFalse(editing.end(of: title), "The first editor closes after the second cell was opened")
        XCTAssertEqual(editing.cell, note)
        XCTAssertTrue(editing.end(of: note))
        XCTAssertNil(editing.cell)
        XCTAssertFalse(editing.end(of: note))
    }

    // MARK: - Rights
    func testACellOpensAnEditorOnlyWithTheRight() {
        let row = { (readOnly: Bool) in
            CollectionRow(
                id: "a", title: "a", group: nil, date: nil, subtitle: [], fileType: nil, spaceId: "s",
                readOnly: readOnly
            )
        }
        XCTAssertTrue(row(false).mayEdit(TableCursor.title))
        XCTAssertTrue(row(false).mayEdit("status"))
        XCTAssertFalse(row(true).mayEdit(TableCursor.title))
        XCTAssertFalse(row(true).mayEdit("status"))
        XCTAssertTrue(row(true).mayEdit("tags"))
    }

    // MARK: - Following
    func testTheEditingGoesOnWithTheItemInAnotherSection() {
        var editing = TableEditing()
        editing.begin(at: title)
        editing.follow(title, in: [title.row, note.row])
        XCTAssertEqual(editing.cell, title)
        editing.follow(moved, in: [note.row, moved.row])
        XCTAssertEqual(editing.cell, moved)
        XCTAssertFalse(editing.end(of: title), "The editor in the old section closes after the item moved")
        XCTAssertEqual(editing.cell, moved)
        editing.follow(note, in: [note.row])
        XCTAssertNil(editing.cell, "The item is gone, and the cursor went on to another one")
    }
}
