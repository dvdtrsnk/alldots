@testable import DesignSystem
import XCTest

@MainActor
final class DragReorderTests: XCTestCase {

    private typealias Session = ReorderSession<String, String>
    private typealias Move = ReorderMove<String, String>

    /// Rows 40 high one under another: 0 header today, 1 a, 2 b, 3 header tomorrow, 4 c.
    private let layout = ReorderLayout(sections: [
        ReorderSection<String, String>(id: "today", items: ["a", "b"]),
        ReorderSection<String, String>(id: "tomorrow", items: ["c"])
    ])

    private func frames<ID: Hashable>(_ ids: [ID]) -> [ID: CGRect] {
        Dictionary(uniqueKeysWithValues: ids.enumerated().map { index, id in
            (id, CGRect(x: 0, y: CGFloat(index) * 40, width: 300, height: 40))
        })
    }

    private func session() -> Session {
        let session = Session()
        session.frames = frames(layout.rows.map(\.key))
        return session
    }

    func testTargetIsTheFirstRowLeftInPlaceWhoseMiddleIsBelowTheFinger() {
        let order = ["a", "b", "c", "d"]
        let cases: [(top: CGFloat, moving: Set<String>, target: Int)] = [
            (5, [], 0),
            (25, [], 1),
            (65, ["b"], 2),
            (65, ["c"], 3),
            (500, [], 4)
        ]
        for (top, moving, target) in cases {
            let found = DragReorder.target(at: top, in: order, frames: frames(order), moving: moving)
            XCTAssertEqual(found, target, "\(top)")
        }
        XCTAssertEqual(DragReorder.target(at: 5, in: order, frames: frames(["c", "d"]), moving: []), 2)
    }

    func testLineSitsBetweenTheRowsAroundTheTarget() {
        let order = ["a", "b", "c"]
        var gapped = frames(order)
        gapped["b"] = CGRect(x: 0, y: 50, width: 300, height: 40)
        XCTAssertEqual(DragReorder.lineY(for: 1, in: order, frames: gapped), 45)
        XCTAssertEqual(DragReorder.lineY(for: 0, in: order, frames: gapped), 0)
        XCTAssertEqual(DragReorder.lineY(for: 3, in: order, frames: gapped), 120)
        let onlyB = ["b": CGRect(x: 0, y: 50, width: 1, height: 1)]
        XCTAssertEqual(DragReorder.lineY(for: 1, in: order, frames: onlyB), 50)
    }

    func testAHeldItemMovesOnlyOnceTheFingerGoesAlongThePage() {
        let session = session()
        session.hold("a")
        XCTAssertEqual(session.held, "a")
        XCTAssertEqual(session.holds, 1)
        XCTAssertTrue(session.isActive)
        session.holdMoved("a", to: CGPoint(x: 10, y: 60), in: layout)
        session.holdMoved("a", to: CGPoint(x: 40, y: 66), in: layout)
        XCTAssertNil(session.drag)
        session.holdMoved("b", to: CGPoint(x: 10, y: 160), in: layout)
        XCTAssertNil(session.drag)
        session.holdMoved("a", to: CGPoint(x: 10, y: 150), in: layout)
        XCTAssertEqual(session.drag, Session.Drag(item: "a", location: CGPoint(x: 10, y: 150), target: 4, lineY: 160))
    }

    func testLiftingTheFingerMakesTheMoveToWhereTheLineIs() {
        let cases: [(item: String, top: CGFloat, move: Move?)] = [
            ("a", 150, Move(item: "a", from: "today", destination: "tomorrow", after: nil, before: "c")),
            ("c", 10, Move(item: "c", from: "tomorrow", destination: "today", after: nil, before: "a")),
            ("b", 50, Move(item: "b", from: "today", destination: "today", after: nil, before: "a")),
            ("b", 110, nil)
        ]
        for (item, top, move) in cases {
            let session = session()
            let start = session.frames[.item(item)]?.midY ?? 0
            session.hold(item)
            session.holdMoved(item, to: CGPoint(x: 10, y: start), in: layout)
            session.holdMoved(item, to: CGPoint(x: 10, y: top), in: layout)
            XCTAssertEqual(session.holdEnded(in: layout), move, "\(item) to \(top)")
            XCTAssertNil(session.held)
            XCTAssertNil(session.drag)
        }
    }

    func testAHoldLetGoWithoutMovingOrTakenAwayMovesNothing() {
        let session = session()
        session.hold("a")
        XCTAssertNil(session.holdEnded(in: layout))
        session.hold("b")
        session.holdMoved("b", to: CGPoint(x: 10, y: 100), in: layout)
        session.holdMoved("b", to: CGPoint(x: 10, y: 150), in: layout)
        session.cancelled()
        XCTAssertNil(session.held)
        XCTAssertNil(session.drag)
        XCTAssertFalse(session.isActive)
    }
}
