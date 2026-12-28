@testable import DesignSystem
import XCTest

@MainActor
final class DragReorderTests: XCTestCase {

    private typealias Session = ReorderSession<String, String>
    private typealias Move = ReorderMove<String, String>

    /// Rows 40 high one under another: 0 header today, 1 a, 2 b, 3 header tomorrow, 4 c.
    private let sections = [
        ReorderSection<String, String>(id: "today", items: ["a", "b"]),
        ReorderSection<String, String>(id: "tomorrow", items: ["c"])
    ]

    private func frames<ID: Hashable>(_ ids: [ID]) -> [ID: CGRect] {
        Dictionary(uniqueKeysWithValues: ids.enumerated().map { index, id in
            (id, CGRect(x: 0, y: CGFloat(index) * 40, width: 300, height: 40))
        })
    }

    private func session() -> Session {
        let session = Session()
        session.sections = sections
        session.frames = frames(ReorderLayout(sections: sections).rows.map(\.key))
        return session
    }

    /// A hold that began with the finger at `top`.
    private func press(_ session: Session, at top: CGFloat, canMove: (String) -> Bool = { _ in true }) {
        session.pressed()
        session.pressMoved(to: CGPoint(x: 10, y: top), canMove: canMove)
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

    func testAHoldLiftsTheItemUnderTheFingerOrInTheGapNextToIt() {
        let cases: [(top: CGFloat, held: String?)] = [(60, "a"), (125, "b"), (20, nil), (190, "c")]
        for (top, held) in cases {
            let session = session()
            press(session, at: top)
            XCTAssertEqual(session.held, held, "\(top)")
            XCTAssertEqual(session.holds, held == nil ? 0 : 1)
            XCTAssertEqual(session.isActive, held != nil)
        }
        let refused = session()
        press(refused, at: 60) { $0 != "a" }
        XCTAssertNil(refused.held)
    }

    func testAHeldItemMovesOnlyOnceTheFingerGoesAlongThePage() {
        let session = session()
        press(session, at: 60)
        session.pressMoved(to: CGPoint(x: 40, y: 66)) { _ in true }
        XCTAssertNil(session.drag)
        session.pressMoved(to: CGPoint(x: 10, y: 150)) { _ in true }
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
            press(session, at: session.frames[.item(item)]?.midY ?? 0)
            session.pressMoved(to: CGPoint(x: 10, y: top)) { _ in true }
            XCTAssertEqual(session.pressEnded(), move, "\(item) to \(top)")
            XCTAssertNil(session.held)
            XCTAssertNil(session.drag)
        }
    }

    func testAnItemHeldOverTheMiddleOfOneThatTakesItGoesUnderIt() {
        let cases: [(top: CGFloat, nests: Bool, onto: String?)] = [
            (180, true, "c"), (165, true, nil), (195, true, nil), (180, false, nil)
        ]
        for (top, nests, onto) in cases {
            let session = session()
            press(session, at: 60)
            session.pressMoved(to: CGPoint(x: 10, y: top), canNest: { _, _ in nests }, canMove: { _ in true })
            XCTAssertEqual(session.drag?.onto, onto, "\(top)")
            let move = session.pressEnded()
            XCTAssertEqual(move?.onto, onto, "\(top)")
        }
        let session = session()
        press(session, at: 60)
        session.pressMoved(to: CGPoint(x: 10, y: 180), canNest: { $0 == "a" && $1 == "c" }, canMove: { _ in true })
        XCTAssertEqual(
            session.pressEnded(),
            Move(item: "a", from: "today", destination: "tomorrow", after: "c", before: nil, onto: "c")
        )
    }

    func testTheMoveIsReadFromTheRowsAsTheLastMoveLeftThem() {
        let session = session()
        session.moved = [
            ReorderSection(id: "today", items: ["b"]),
            ReorderSection(id: "tomorrow", items: ["a", "c"])
        ]
        // Rows now: 0 header today, 1 b, 2 header tomorrow, 3 a, 4 c, measured as before.
        press(session, at: 60)
        session.pressMoved(to: CGPoint(x: 10, y: 190)) { _ in true }
        XCTAssertEqual(
            session.pressEnded(),
            Move(item: "a", from: "tomorrow", destination: "tomorrow", after: "c", before: nil)
        )
    }

    func testAHoldLetGoWithoutMovingOrTakenAwayMovesNothing() {
        let session = session()
        press(session, at: 60)
        XCTAssertNil(session.pressEnded())
        press(session, at: 100)
        session.pressMoved(to: CGPoint(x: 10, y: 150)) { _ in true }
        session.cancelled()
        XCTAssertNil(session.held)
        XCTAssertNil(session.drag)
        XCTAssertFalse(session.isActive)
    }
}
