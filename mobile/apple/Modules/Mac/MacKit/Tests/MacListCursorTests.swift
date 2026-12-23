@testable import MacKit
import XCTest

final class MacListCursorTests: XCTestCase {

    private let ids = [1, 2, 3, 4, 5]

    func testAClickSelectsOneCommandTogglesAndShiftTakesTheRangeFromTheLastClick() {
        var cursor = MacListCursor<Int>()
        cursor.click(2, in: ids)
        cursor.click(4, in: ids, modifiers: .command)
        XCTAssertEqual(cursor.selected, [2, 4])
        cursor.click(4, in: ids, modifiers: .command)
        XCTAssertEqual(cursor.selected, [2])
        cursor.click(2, in: ids)
        cursor.click(5, in: ids, modifiers: .shift)
        XCTAssertEqual(cursor.selection(in: ids), [2, 3, 4, 5])
        cursor.click(1, in: ids, modifiers: .shift)
        XCTAssertEqual(cursor.selection(in: ids), [1, 2])
    }

    func testTheArrowsStartAtAnEndStopAtTheEndsAndExtendWithShift() {
        var cursor = MacListCursor<Int>()
        cursor.move(1, in: ids)
        XCTAssertEqual(cursor.current, 1)
        cursor.move(-1, in: ids)
        XCTAssertEqual(cursor.current, 1)
        cursor.move(1, in: ids, extending: true)
        cursor.move(1, in: ids, extending: true)
        XCTAssertEqual(cursor.selected, [1, 2, 3])
        cursor.move(-1, in: ids, extending: true)
        XCTAssertEqual(cursor.selected, [1, 2])
        cursor.move(9, in: ids)
        XCTAssertEqual(cursor.selected, [5])
    }

    func testHomeAndEndGoToTheirEndsWithoutACurrentRowToo() {
        for (steps, end) in [(-ids.count, 1), (ids.count, 5)] {
            var cursor = MacListCursor<Int>()
            cursor.move(steps, in: ids)
            XCTAssertEqual(cursor.current, end)
            cursor.click(3, in: ids)
            cursor.move(steps, in: ids, extending: true)
            XCTAssertEqual(cursor.selected, Set(min(3, end)...max(3, end)))
        }
        var cursor = MacListCursor<Int>()
        cursor.move(-1, in: ids)
        XCTAssertEqual(cursor.current, 5)
    }

    func testDeletingRowAfterRowKeepsACurrentRow() {
        var cursor = MacListCursor(3)
        cursor.follow(from: ids, to: [1, 2, 4, 5])
        XCTAssertEqual(cursor.current, 4)
        XCTAssertEqual(cursor.selected, [4])
        cursor.move(1, in: [1, 2, 4, 5])
        cursor.follow(from: [1, 2, 4, 5], to: [1, 2, 4])
        XCTAssertEqual(cursor.current, 4)
        cursor.follow(from: [1, 2, 4], to: [])
        XCTAssertNil(cursor.current)
        XCTAssertEqual(cursor.selected, [])
    }

    func testARowThatLeavesTheSelectionDoesNotDisturbTheRest() {
        var cursor = MacListCursor(1)
        cursor.click(3, in: ids, modifiers: .shift)
        cursor.follow(from: ids, to: [1, 3, 4, 5])
        XCTAssertEqual(cursor.selected, [1, 3])
        XCTAssertEqual(cursor.current, 3)
    }
}
