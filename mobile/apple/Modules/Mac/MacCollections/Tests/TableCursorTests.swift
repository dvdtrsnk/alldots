@testable import MacCollections
import XCTest

final class TableCursorTests: XCTestCase {

    // MARK: - Properties
    private let rows = ["a", "b", "c", "d"].map { RowRef(section: "s", id: $0) }
    private let columns = [TableCursor.title, "status", "date"]

    // MARK: - Moving
    func testTheArrowsMoveTheCellAndStopAtTheEdges() {
        var cursor = TableCursor()
        cursor.move(rows: 1, columns: 0, in: rows, columns: columns)
        XCTAssertEqual(cursor.cell, .init(row: rows[0], column: TableCursor.title))
        cursor.move(rows: 1, columns: 2, in: rows, columns: columns)
        cursor.move(rows: 9, columns: 9, in: rows, columns: columns)
        XCTAssertEqual(cursor.cell, .init(row: rows[3], column: "date"))
        cursor.move(rows: -9, columns: -9, in: rows, columns: columns)
        XCTAssertEqual(cursor.cell, .init(row: rows[0], column: TableCursor.title))
    }

    func testUpWithoutACellStartsAtTheLastRow() {
        var cursor = TableCursor()
        cursor.move(rows: -1, columns: 0, in: rows, columns: columns)
        XCTAssertEqual(cursor.cell?.row, rows[3])
    }

    // MARK: - Selecting
    func testExtendingSelectsFromTheRowItBeganAt() {
        var cursor = TableCursor()
        cursor.place(at: .init(row: rows[1], column: "status"))
        cursor.extend(by: 1, in: rows)
        cursor.extend(by: 1, in: rows)
        XCTAssertEqual(cursor.ids(in: rows), ["b", "c", "d"])
        cursor.extend(by: -1, in: rows)
        XCTAssertEqual(cursor.ids(in: rows), ["b", "c"])
        cursor.extend(by: -2, in: rows)
        XCTAssertEqual(cursor.ids(in: rows), ["a", "b"])
        XCTAssertEqual(cursor.cell?.column, "status")
    }

    func testAChangeIsForAllSelectedRowsOnlyWhenItsRowIsAmongThem() {
        var cursor = TableCursor()
        cursor.toggle(rows[0])
        cursor.toggle(rows[2])
        XCTAssertEqual(cursor.targets(of: rows[2], in: rows), ["a", "c"])
        XCTAssertEqual(cursor.targets(of: rows[1], in: rows), ["b"])
        XCTAssertTrue(cursor.isInSelection(rows[2]))
        XCTAssertFalse(cursor.isInSelection(rows[1]))
        cursor.toggle(rows[0])
        XCTAssertEqual(cursor.ids(in: rows), ["c"])
    }

    func testAnItemOfTwoSectionsIsSelectedOnce() {
        let twice = rows + [RowRef(section: "other", id: "a")]
        var cursor = TableCursor()
        cursor.selectAll(in: twice)
        XCTAssertEqual(cursor.ids(in: twice), ["a", "b", "c", "d"])
    }

    func testARowThatOnlyShowsWhereAFoundOneBelongsIsNotSelectedWithOthers() {
        var cursor = TableCursor()
        cursor.selectAll(in: rows, except: [rows[1]])
        XCTAssertEqual(cursor.ids(in: rows), ["a", "c", "d"])
        cursor.place(at: .init(row: rows[0], column: "date"))
        cursor.extend(by: 2, in: rows, except: [rows[1]])
        XCTAssertEqual(cursor.ids(in: rows), ["a", "c"])
        cursor.place(at: .init(row: rows[0], column: "date"))
        cursor.select(to: rows[3], in: rows, except: [rows[1]])
        XCTAssertEqual(cursor.ids(in: rows), ["a", "c", "d"])
    }

    // MARK: - Following
    func testTheCellOfALostRowGoesToTheOneThatTookItsPlace() {
        var cursor = TableCursor()
        cursor.selectAll(in: rows)
        cursor.place(at: .init(row: rows[1], column: "date"))
        cursor.follow(from: rows, to: [rows[0], rows[2], rows[3]])
        XCTAssertEqual(cursor.cell, .init(row: rows[2], column: "date"))
        XCTAssertFalse(cursor.selected.contains(rows[1]))
        cursor.follow(from: [rows[0], rows[2]], to: [rows[0]])
        XCTAssertEqual(cursor.cell?.row, rows[0])
        cursor.follow(from: [rows[0]], to: [])
        XCTAssertNil(cursor.cell)
    }

    func testTheCellGoesWithItsItemToAnotherSection() {
        var cursor = TableCursor()
        cursor.place(at: .init(row: rows[1], column: "tags"))
        let moved = RowRef(section: "other", id: "b")
        cursor.follow(from: rows, to: [rows[0], rows[2], moved])
        XCTAssertEqual(cursor.cell, .init(row: moved, column: "tags"))
    }

    // MARK: - Viewport
    func testTheTableScrollsNoFurtherThanTheCellNeeds() {
        let offset = { TableViewport.offset(100, length: 200, toShow: $0, $1) }
        XCTAssertEqual(offset(150, 180), 100)
        XCTAssertEqual(offset(40, 72), 40)
        XCTAssertEqual(offset(290, 322), 122)
        XCTAssertEqual(offset(120, 420), 120)
    }

    func testNothingThatFloatsOverTheTableCoversTheCell() {
        let visible = CGRect(x: 40, y: 100, width: 400, height: 300)
        let room = CollectionMetrics.selectionBarRoom
        for (scrollBar, isSelecting, foot) in [
            (CGFloat(0), false, CGFloat(0)), (17, false, 17), (0, true, room), (17, true, room)
        ] {
            let free = TableViewport.inSight(visible, scrollBar: scrollBar, isSelecting: isSelecting)
            let place = "bar \(scrollBar), selecting \(isSelecting)"
            XCTAssertEqual(free.origin, visible.origin, place)
            // A cell at the foot and at the trailing edge comes in by what covers it.
            XCTAssertEqual(TableViewport.offset(100, length: free.height, toShow: 368, 400), 100 + foot, place)
            XCTAssertEqual(TableViewport.offset(40, length: free.width, toShow: 340, 440), 40 + scrollBar, place)
        }
    }
}
