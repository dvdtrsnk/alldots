import CoreKit

/// Finds the blocks of a note again after it was read anew, for the closed toggles and the selection, which only the
/// open editor knows.
enum NoteBlockMatch {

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
}
