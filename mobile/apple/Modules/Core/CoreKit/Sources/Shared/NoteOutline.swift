@preconcurrency internal import SharedSDK

/// How the blocks of a note hold each other, by the rules of the shared note: the blocks right after one that are
/// indented deeper are under it, and a toggle folds them. It is for an editor that takes a block together with
/// everything under it. The text of the blocks does not matter, so one outline serves for as long as only text changes.
@MainActor
public struct NoteOutline {

    /// A block that is shown: its `index` among all blocks, whether it folds what is under it, whether it is an open
    /// toggle that holds nothing yet, and the index among the shown blocks right after those under it.
    public struct Row: Equatable, Sendable {

        public let index: Int
        public let folds: Bool
        public let showsEmptyHint: Bool
        public let end: Int
    }

    // MARK: - Dependencies
    private let outline: SharedSDK.NoteEditorOutline

    // MARK: - Init
    public init(_ blocks: [NoteEditorBlock]) {
        outline = SharedSDK.NoteEditorOutline(blocks: blocks.map { block in
            var bare = block
            bare.runs = []
            return bare.shared
        })
    }

    // MARK: - Methods
    /// The blocks shown while the toggles in `folded` are closed.
    public func rows(folded: Set<String>) -> [Row] {
        outline.rows(folded: folded).map { row in
            Row(index: Int(row.index), folds: row.folds, showsEmptyHint: row.showsEmptyHint, end: Int(row.end))
        }
    }

    /// `ids` with what is under each of them, in the order of the note.
    public func withChildren(_ ids: [String]) -> [String] {
        outline.withChildren(ids: Set(ids))
    }

    /// The blocks to indent by `delta` levels when `ids` are to be, with what is under them; none when none can. An
    /// outdent never takes a block out of its toggle.
    public func shiftable(_ ids: [String], by delta: Int) -> [String] {
        outline.shiftable(ids: Set(ids), delta: Int32(delta))
    }

    /// `folded` with every toggle that hides `blockId` opened.
    public func revealing(_ blockId: String, folded: Set<String>) -> Set<String> {
        outline.revealing(blockId: blockId, folded: folded)
    }

    /// The levels the blocks `moving` can take when they are dropped before the shown block `target`.
    public func dropLevels(before target: Int, moving: Set<String>, folded: Set<String>) -> ClosedRange<Int> {
        let levels = outline.dropLevels(target: Int32(target), moving: moving, folded: folded)
        return Int(levels.shallowest)...Int(levels.deepest)
    }
}
