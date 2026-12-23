import CoreKit

/// How blocks hold each other: the blocks right after one that are indented deeper are under it. A toggle and a toggle
/// heading fold what is under them; which ones are closed is kept in the open editor only. On the Mac every block is
/// indented, moved, copied and deleted as a whole together with what is under it.
enum NoteOutline {

    /// Whether `block` folds what is under it.
    static func folds(_ block: NoteEditorBlock) -> Bool {
        block.type == .toggle || block.toggle
    }

    /// The rows to show when the toggles in `folded` are closed.
    static func rows(_ blocks: [NoteEditorBlock], folded: Set<String>) -> [NoteRow] {
        var rows: [NoteRow] = []
        var closed: Int?
        for (index, block) in blocks.enumerated() {
            if let level = closed, block.indent > level { continue }
            let isClosed = folds(block) && folded.contains(block.id)
            closed = isClosed ? block.indent : nil
            rows.append(NoteRow(
                block: block,
                showsEmptyHint: folds(block) && !isClosed && subtreeEnd(of: index, in: blocks) == index + 1,
                isFirst: rows.isEmpty
            ))
        }
        return rows
    }

    /// The index right after what is under the block at `index`.
    static func subtreeEnd(of index: Int, in blocks: [NoteEditorBlock]) -> Int {
        let level = blocks[index].indent
        return blocks[(index + 1)...].firstIndex { $0.indent <= level } ?? blocks.count
    }

    /// `ids` with what is under each of them, in the order of the note.
    static func withSubtrees(_ ids: Set<String>, in blocks: [NoteEditorBlock]) -> [String] {
        var result: [String] = []
        var level: Int?
        for block in blocks {
            if let current = level, block.indent > current {
                result.append(block.id)
                continue
            }
            let isChosen = ids.contains(block.id)
            level = isChosen ? block.indent : nil
            if isChosen { result.append(block.id) }
        }
        return result
    }

    /// The blocks of `ids` that can go one level up, each with what is under it: a block goes only when the one it is
    /// under among `ids` goes, if there is one, and not from the first level.
    static func outdentable(_ ids: Set<String>, in blocks: [NoteEditorBlock]) -> [String] {
        var roots: Set<String> = []
        var level: Int?
        for block in blocks {
            if let current = level, block.indent > current { continue }
            let isChosen = ids.contains(block.id)
            level = isChosen ? block.indent : nil
            if isChosen, block.indent > 0 { roots.insert(block.id) }
        }
        return withSubtrees(roots, in: blocks)
    }

    /// The new id of each block of `old` in `blocks`, by the runs of equal blocks from the start and from the end and,
    /// between them, by the place.
    static func renamed(from old: [NoteEditorBlock], to blocks: [NoteEditorBlock]) -> [String: String] {
        let isSame = { (first: NoteEditorBlock, second: NoteEditorBlock) in
            first.id == second.id || (first.type == second.type && first.runs == second.runs)
        }
        let head = zip(old, blocks).prefix { isSame($0, $1) }.count
        let shortest = min(old.count, blocks.count) - head
        let tail = zip(old.reversed(), blocks.reversed()).prefix(shortest).prefix { isSame($0, $1) }.count
        var ids: [String: String] = [:]
        for index in 0..<head { ids[old[index].id] = blocks[index].id }
        for index in 0..<tail { ids[old[old.count - 1 - index].id] = blocks[blocks.count - 1 - index].id }
        if old.count == blocks.count {
            for index in head..<(old.count - tail) { ids[old[index].id] = blocks[index].id }
        }
        return ids
    }

    /// `folded` with every toggle that hides `blockId` opened.
    static func revealing(_ blockId: String, in blocks: [NoteEditorBlock], folded: Set<String>) -> Set<String> {
        guard let index = blocks.firstIndex(where: { $0.id == blockId }) else { return folded }
        var open = folded
        var level = blocks[index].indent
        for above in blocks[..<index].reversed() where above.indent < level {
            level = above.indent
            open.remove(above.id)
        }
        return open
    }

    /// Whether the blocks `ids` can go one level deeper: no more than one level under the block above them.
    static func canIndent(_ ids: [String], in blocks: [NoteEditorBlock]) -> Bool {
        guard let index = blocks.firstIndex(where: { ids.contains($0.id) }), index > 0 else { return false }
        return blocks[index].indent <= blocks[index - 1].indent
    }

    /// The levels blocks dropped before the row `target` can take: as deep as the row above and one more, no shallower
    /// than the row below, so that a block stays where the children of a toggle are, and inside an open toggle right
    /// under it. `moving` are the blocks being dropped.
    static func levels(
        before target: Int, in rows: [NoteRow], moving: Set<String>, maxIndent: Int
    ) -> ClosedRange<Int> {
        guard let aboveIndex = rows[..<min(target, rows.count)].lastIndex(where: { !moving.contains($0.block.id) })
        else { return 0...0 }
        let above = rows[aboveIndex].block
        let below = rows[min(target, rows.count)...].first { !moving.contains($0.block.id) }?.block
        let deepest = min(above.indent + 1, maxIndent)
        let isOpenToggle = rows[aboveIndex].showsEmptyHint || (folds(above) && (below?.indent ?? 0) > above.indent)
        let shallowest = isOpenToggle ? deepest : min(below?.indent ?? 0, deepest)
        return shallowest...deepest
    }
}
