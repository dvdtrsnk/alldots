import CoreKit
@testable import MacNotes
import XCTest

final class NoteOutlineTests: XCTestCase {

    /// Blocks named by letters; a `^` in front makes a toggle and each `>` a level.
    private func note(_ lines: String...) -> [NoteEditorBlock] {
        lines.map { line in
            let name = line.filter(\.isLetter)
            return NoteEditorBlock(
                id: name, type: line.contains("^") ? .toggle : .bullet, indent: line.filter { $0 == ">" }.count,
                runs: [NoteEditorRun(name)]
            )
        }
    }

    private func ids(_ rows: [NoteRow]) -> [String] { rows.map(\.block.id) }

    func testClosedTogglesHideWhatIsUnderThemAndOpenEmptyOnesSaySo() {
        let blocks = note("^a", ">^b", ">>c", "d", "^e")
        XCTAssertEqual(ids(NoteOutline.rows(blocks, folded: ["a"])), ["a", "d", "e"])
        XCTAssertEqual(ids(NoteOutline.rows(blocks, folded: ["b"])), ["a", "b", "d", "e"])
        XCTAssertEqual(NoteOutline.rows(blocks, folded: []).filter(\.showsEmptyHint).map(\.block.id), ["e"])
        XCTAssertEqual(NoteOutline.rows(blocks, folded: ["e"]).filter(\.showsEmptyHint).count, 0)
    }

    func testABlockIsShownByOpeningTheTogglesOverIt() {
        let blocks = note("^a", ">^b", ">>c", "^d")
        XCTAssertEqual(NoteOutline.revealing("c", in: blocks, folded: ["a", "b", "d"]), ["d"])
        XCTAssertEqual(NoteOutline.revealing("b", in: blocks, folded: ["a", "b"]), ["b"])
    }

    func testBlocksGoWithWhatIsUnderThem() {
        let blocks = note("a", ">b", ">>c", "d", ">e")
        XCTAssertEqual(NoteOutline.withSubtrees(["a"], in: blocks), ["a", "b", "c"])
        XCTAssertEqual(NoteOutline.withSubtrees(["b", "d"], in: blocks), ["b", "c", "d", "e"])
        XCTAssertFalse(NoteOutline.canIndent(["a"], in: blocks))
        XCTAssertFalse(NoteOutline.canIndent(["b"], in: blocks))
        XCTAssertTrue(NoteOutline.canIndent(["d"], in: blocks))
    }

    func testBlocksReadAnewAreFoundByTheirTextAndPlace() {
        let old = note("a", "^b", "c", "d")
        var new = old
        for index in new.indices { new[index].id = "new-\(index)" }
        new[2].type = .page
        XCTAssertEqual(
            NoteOutline.renamed(from: old, to: new), ["a": "new-0", "b": "new-1", "c": "new-2", "d": "new-3"]
        )
        XCTAssertEqual(NoteOutline.renamed(from: old, to: Array(new.prefix(2))), ["a": "new-0", "b": "new-1"])
    }

    func testDroppedBlocksTakeALevelBetweenTheirNeighbours() {
        let rows = NoteOutline.rows(note("a", ">b", "^t", ">x", "z"), folded: [])
        let levels = { NoteOutline.levels(before: $0, in: rows, moving: ["z"], maxIndent: 5) }
        XCTAssertEqual(levels(0), 0...0)
        XCTAssertEqual(levels(1), 1...1)
        XCTAssertEqual(levels(2), 0...2)
        // Right under an open toggle a block goes inside it.
        XCTAssertEqual(levels(3), 1...1)
        XCTAssertEqual(levels(5), 0...2)
    }

    func testAPlaceInAChangedTextStaysWithTheTextAroundIt() {
        XCTAssertEqual(NoteText.map(5, from: "hello world", to: "hello big world"), 5)
        XCTAssertEqual(NoteText.map(11, from: "hello world", to: "hello big world"), 15)
        XCTAssertEqual(NoteText.map(3, from: "abcdef", to: "af"), 1)
        XCTAssertEqual(NoteText.map(2, from: "ab", to: ""), 0)
    }
}
