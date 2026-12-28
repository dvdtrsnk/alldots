import CoreKit
@testable import MacNotes
import XCTest

final class NoteBlockMatchTests: XCTestCase {

    /// Blocks named by letters; a `^` in front makes a toggle.
    private func note(_ lines: String...) -> [NoteEditorBlock] {
        lines.map { line in
            let name = line.filter(\.isLetter)
            return NoteEditorBlock(
                id: name, type: line.contains("^") ? .toggle : .bullet, runs: [NoteEditorRun(name)]
            )
        }
    }

    func testBlocksReadAnewAreFoundByTheirTextAndPlace() {
        let old = note("a", "^b", "c", "d")
        var new = old
        for index in new.indices { new[index].id = "new-\(index)" }
        new[2].type = .page
        XCTAssertEqual(
            NoteBlockMatch.renamed(from: old, to: new), ["a": "new-0", "b": "new-1", "c": "new-2", "d": "new-3"]
        )
        XCTAssertEqual(NoteBlockMatch.renamed(from: old, to: Array(new.prefix(2))), ["a": "new-0", "b": "new-1"])
    }

    func testAPlaceInAChangedTextStaysWithTheTextAroundIt() {
        XCTAssertEqual(NoteText.map(5, from: "hello world", to: "hello big world"), 5)
        XCTAssertEqual(NoteText.map(11, from: "hello world", to: "hello big world"), 15)
        XCTAssertEqual(NoteText.map(3, from: "abcdef", to: "af"), 1)
        XCTAssertEqual(NoteText.map(2, from: "ab", to: ""), 0)
    }

    func testWhatTwoTextsShareEndsBetweenCharacters() {
        let cases: [(String, String, [Int])] = [
            ("abc", "abXc", [2, 1]),
            // Both faces start with the same half of a pair.
            ("😀", "😁😀", [0, 2]),
            ("a😀", "a😁", [1, 0]),
            // The same accent on two letters.
            ("e\u{301}", "o\u{301}", [0, 0])
        ]
        for (old, new, headAndTail) in cases {
            let shared = NoteText.shared(old, new)
            XCTAssertEqual([shared.head, shared.tail], headAndTail, "\(old) → \(new)")
        }
        XCTAssertEqual(NoteText.map(1, from: "a", to: "a\u{301}"), 0)
    }
}
