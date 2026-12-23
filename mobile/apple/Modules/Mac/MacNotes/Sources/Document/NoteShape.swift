import CoreKit

/// The shared outline of the blocks last given to it, kept while only their text changes: typing asks for it with every
/// key, and it takes the whole note over to the shared layer.
@MainActor
struct NoteShape {

    // MARK: - Properties
    private(set) var outline = NoteOutline([])
    private var blocks: [NoteEditorBlock] = []
    private var shown: (folded: Set<String>, rows: [NoteOutline.Row])?

    // MARK: - Methods
    mutating func take(_ blocks: [NoteEditorBlock]) {
        let isKept = self.blocks.elementsEqual(blocks) { old, new in
            old.id == new.id && old.indent == new.indent && old.type == new.type && old.toggle == new.toggle
        }
        self.blocks = blocks
        guard !isKept else { return }
        outline = NoteOutline(blocks)
        shown = nil
    }

    /// The rows to show when the toggles in `folded` are closed.
    mutating func rows(folded: Set<String>) -> NoteRows {
        let places = shown.flatMap { $0.folded == folded ? $0.rows : nil } ?? outline.rows(folded: folded)
        shown = (folded, places)
        return NoteRows(places.enumerated().map { offset, place in
            NoteRow(
                block: blocks[place.index],
                folds: place.folds,
                showsEmptyHint: place.showsEmptyHint,
                isFirst: offset == 0
            )
        }, ends: places.map(\.end))
    }
}
