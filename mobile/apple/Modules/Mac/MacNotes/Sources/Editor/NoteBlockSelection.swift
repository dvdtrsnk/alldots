import CoreKit

/// Blocks selected as blocks: the rows between the one the selection started on and the one it was extended to.
struct NoteBlockSelection: Equatable {

    let anchor: String
    var head: String

    init(_ blockId: String, to head: String? = nil) {
        anchor = blockId
        self.head = head ?? blockId
    }

    /// The selected rows, each with the rows under it that show.
    func indices(in rows: NoteRows) -> ClosedRange<Int>? {
        guard let from = rows.index(of: anchor), let end = rows.index(of: head) else { return nil }
        let last = max(from, end)
        return min(from, end)...(rows.ends[last] - 1)
    }
}
