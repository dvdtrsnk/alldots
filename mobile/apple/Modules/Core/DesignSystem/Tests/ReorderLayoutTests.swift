@testable import DesignSystem
import XCTest

final class ReorderLayoutTests: XCTestCase {

    private typealias Layout = ReorderLayout<String, String>
    private typealias Move = ReorderMove<String, String>

    /// Rows: 0 header today, 1 a, 2 b, 3 header tomorrow, 4 placeholder tomorrow, 5 header later, 6 c.
    private let layout = Layout(sections: [
        ReorderSection(id: "today", items: ["a", "b"], showsPlaceholder: true),
        ReorderSection(id: "tomorrow", items: [], showsPlaceholder: true),
        ReorderSection(id: "later", items: ["c"])
    ])

    func testRunHoldsEachHeaderItsItemsAndThePlaceholderOfAnEmptyGroup() {
        XCTAssertEqual(layout.rows, [
            .header("today"), .item("a", section: "today"), .item("b", section: "today"),
            .header("tomorrow"), .placeholder("tomorrow"),
            .header("later"), .item("c", section: "later")
        ])
        let hidden = Layout(sections: [ReorderSection(id: "none", items: [])])
        XCTAssertEqual(hidden.rows, [.header("none")])
    }

    func testDropsReadAsTheGroupAndTheNeighboursTheItemLandsBetween() {
        let cases: [(source: Int, destination: Int, move: Move?)] = [
            (2, 1, Move(item: "b", from: "today", destination: "today", after: nil, before: "a")),
            (1, 3, Move(item: "a", from: "today", destination: "today", after: "b", before: nil)),
            (1, 4, Move(item: "a", from: "today", destination: "tomorrow", after: nil, before: nil)),
            (1, 5, Move(item: "a", from: "today", destination: "tomorrow", after: nil, before: nil)),
            (6, 7, nil),
            (6, 2, Move(item: "c", from: "later", destination: "today", after: "a", before: "b")),
            (2, 7, Move(item: "b", from: "today", destination: "later", after: "c", before: nil)),
            (6, 0, Move(item: "c", from: "later", destination: "today", after: nil, before: "a"))
        ]
        for (source, destination, move) in cases {
            XCTAssertEqual(layout.move(from: source, to: destination), move, "\(source) → \(destination)")
        }
    }

    func testAnItemLeftWhereItWasAndARowThatIsNoItemMoveNothing() {
        XCTAssertNil(layout.move(from: 1, to: 1))
        XCTAssertNil(layout.move(from: 1, to: 2))
        XCTAssertNil(layout.move(from: 0, to: 3))
        XCTAssertNil(layout.move(from: 4, to: 0))
    }

    func testAMoveShowsTheItemInItsNewPlaceAndEmptiesTheGroupItLeft() {
        let later = layout.applying(Move(item: "c", from: "later", destination: "today", after: "a", before: "b"))
        XCTAssertEqual(later.map(\.items), [["a", "c", "b"], [], []])
        let first = layout.applying(Move(item: "b", from: "today", destination: "tomorrow", after: nil, before: nil))
        XCTAssertEqual(first.map(\.items), [["a"], ["b"], ["c"]])
        let top = layout.applying(Move(item: "b", from: "today", destination: "today", after: nil, before: "a"))
        XCTAssertEqual(top.map(\.items), [["b", "a"], [], ["c"]])
    }

    func testADropOntoAnItemGoesRightAfterItInItsGroup() {
        XCTAssertEqual(
            layout.nest("c", onto: "a"),
            Move(item: "c", from: "later", destination: "today", after: "a", before: "b", onto: "a")
        )
        XCTAssertEqual(
            layout.nest("a", onto: "b"),
            Move(item: "a", from: "today", destination: "today", after: "b", before: nil, onto: "b")
        )
        XCTAssertNil(layout.nest("a", onto: "missing"))
    }

    func testAnItemKeepsItsKeyInEveryGroup() {
        XCTAssertEqual(Layout.Row.item("a", section: "today").key, Layout.Row.item("a", section: "later").key)
    }
}
