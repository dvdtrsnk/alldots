import CoreKit
import Foundation

/// One block as the text view holds it: a paragraph of `length` UTF-16 units and the line feed that ends it.
struct NoteRow: Equatable {

    var block: NoteEditorBlock
    /// A toggle or a toggle heading: it folds what is under it.
    var folds = false
    /// An open toggle without children says so in a line under its text.
    var showsEmptyHint = false
    var isFirst = false
    /// What a reply of Semp did to the block.
    var mark: NoteReviewMark?
    /// The blocks the reply removed from before this one, and from after it when it is the last.
    var removedAbove: [NoteEditorBlock] = []
    var removedBelow: [NoteEditorBlock] = []
    /// The room they are drawn in.
    var roomAbove: CGFloat = 0
    var roomBelow: CGFloat = 0

    var length: Int { block.length }
}

/// The visible blocks of a note in the order of the text, and where each one is in it.
struct NoteRows {

    // MARK: - Properties
    private(set) var rows: [NoteRow] = []
    /// Where each row starts, and at the end the length of the whole text.
    private(set) var starts: [Int] = [0]
    /// For each row, the index right after the rows under it.
    private(set) var ends: [Int] = []

    var count: Int { rows.count }
    var isEmpty: Bool { rows.isEmpty }
    var length: Int { starts[rows.count] }

    // MARK: - Init
    init(_ rows: [NoteRow] = [], ends: [Int] = []) {
        self.rows = rows
        self.ends = ends
        starts = rows.reduce(into: [0]) { $0.append(($0.last ?? 0) + $1.length + 1) }
    }

    // MARK: - Methods
    /// Changes the looks of the rows, which keep their text.
    mutating func decorate(_ decoration: (inout NoteRow) -> Void) {
        for index in rows.indices { decoration(&rows[index]) }
    }

    /// The text of the row at `index` was typed into.
    mutating func setRuns(_ runs: [NoteEditorRun], at index: Int) {
        let before = rows[index].length
        rows[index].block.runs = runs
        let change = rows[index].length - before
        guard change != 0 else { return }
        for next in (index + 1)..<starts.count { starts[next] += change }
    }

    func index(of blockId: String) -> Int? {
        rows.firstIndex { $0.block.id == blockId }
    }

    /// The row the text position `location` is in; a position past the end is in the last row.
    func index(at location: Int) -> Int {
        var low = 0
        var high = max(rows.count - 1, 0)
        while low < high {
            let middle = (low + high + 1) / 2
            if starts[middle] <= location { low = middle } else { high = middle - 1 }
        }
        return low
    }

    /// The text of the row, without its line feed.
    func textRange(_ index: Int) -> NSRange {
        NSRange(location: starts[index], length: rows[index].length)
    }

    /// The text of the row with its line feed.
    func fullRange(_ index: Int) -> NSRange {
        NSRange(location: starts[index], length: rows[index].length + 1)
    }

    func caret(at location: Int) -> NoteEditorCaret {
        let index = index(at: location)
        return NoteEditorCaret(
            blockId: rows[index].block.id,
            offset: min(max(location - starts[index], 0), rows[index].length)
        )
    }

    func location(of caret: NoteEditorCaret) -> Int? {
        index(of: caret.blockId).map { starts[$0] + min(max(caret.offset, 0), rows[$0].length) }
    }

    /// The rows `range` touches; a range that ends at the very start of a row does not touch it.
    func indices(in range: NSRange) -> ClosedRange<Int> {
        let first = index(at: range.location)
        guard range.length > 0 else { return first...first }
        return first...max(first, index(at: range.upperBound - 1))
    }
}

// MARK: - Block
extension NoteEditorBlock {

    /// The length of the text in UTF-16 units, as the shared layer counts offsets.
    var length: Int { runs.reduce(0) { $0 + $1.text.utf16.count } }
}
