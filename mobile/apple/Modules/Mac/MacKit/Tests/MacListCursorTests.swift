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

    // MARK: - Keys
    func testAKeyIsUsedOnlyWhereItHasAMeaning() {
        let picked = [2, 3]
        let table: [(MacKeyPress, isPicked: Bool, MacListKeyUse<Int>)] = [
            (MacKeyPress(.return), true, .open(3)),
            (MacKeyPress(.return, isCommand: true), true, .unused),
            (MacKeyPress(.return), false, .unused),
            (MacKeyPress(.space), true, .toggle(picked)),
            (MacKeyPress(.space, isOption: true), true, .unused),
            (MacKeyPress(.space), false, .unused),
            (MacKeyPress(.delete), true, .delete(picked)),
            (MacKeyPress(.delete, isCommand: true), true, .delete(picked)),
            (MacKeyPress(.delete, isShift: true), true, .unused),
            (MacKeyPress(.delete, isOption: true), true, .unused),
            (MacKeyPress(.delete, isControl: true), true, .unused),
            (MacKeyPress(.delete), false, .unused),
            (MacKeyPress(.escape), true, .moved),
            (MacKeyPress(.escape), false, .unused),
            (MacKeyPress(.upArrow, isCommand: true), true, .unused),
            (MacKeyPress(.character("a")), true, .unused),
            (MacKeyPress(.tab), true, .unused)
        ]
        for (press, isPicked, use) in table {
            var cursor = MacListCursor(isPicked ? 2 : nil)
            if isPicked { cursor.click(3, in: ids, modifiers: .shift) }
            XCTAssertEqual(cursor.take(press, in: ids, toggles: true, deletes: true), use, "\(press)")
        }
        var cursor = MacListCursor(2)
        for key in [MacKeyPress.Key.space, .delete] {
            XCTAssertEqual(cursor.take(MacKeyPress(key), in: ids, toggles: false, deletes: false), .unused)
        }
        XCTAssertEqual(cursor.take(MacKeyPress(.return), in: [1], toggles: false, deletes: false), .unused)
    }

    func testTheKeysThatMoveChangeTheSelection() {
        let table: [(MacKeyPress, [Int])] = [
            (MacKeyPress(.downArrow), [4]), (MacKeyPress(.upArrow), [2]),
            (MacKeyPress(.downArrow, isShift: true), [3, 4]), (MacKeyPress(.end, isShift: true), [3, 4, 5]),
            (MacKeyPress(.home), [1]), (MacKeyPress(.character("a"), isCommand: true), ids), (MacKeyPress(.escape), [])
        ]
        for (press, selection) in table {
            var cursor = MacListCursor(3)
            XCTAssertEqual(cursor.take(press, in: ids, toggles: true, deletes: true), .moved)
            XCTAssertEqual(cursor.selection(in: ids), selection, "\(press)")
        }
    }

    // MARK: - Rows that go
    func testARowThatLeavesTheSelectionDoesNotDisturbTheRest() {
        var cursor = MacListCursor(1)
        cursor.click(3, in: ids, modifiers: .shift)
        cursor.follow(from: ids, to: [1, 3, 4, 5])
        XCTAssertEqual(cursor.selected, [1, 3])
        XCTAssertEqual(cursor.current, 3)
    }
}
