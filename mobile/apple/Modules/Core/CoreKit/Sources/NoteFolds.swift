/// The toggles of a page the person closed, and which of them are drawn closed while the page shows what a reply
/// changed: a toggle that hides a change is drawn open as long as the review is shown, unless the person opened or
/// closed it meanwhile.
public struct NoteFolds: Equatable, Sendable {

    /// The toggles the person closed.
    public private(set) var folded: Set<String> = []
    /// The toggles the person opened or closed while a review was shown.
    private var chosen: Set<String> = []
    /// The toggles the shown review has opened, which stay open when its marks move.
    private var held: Set<String> = []

    public init() {}

    /// The toggles to draw closed: under `review`, those that hide a marked block, or one with a removed block before
    /// it, and those held open for it are drawn open.
    @MainActor
    public func closed(review: NoteEditorReview?, outline: @autoclosure () -> NoteOutline) -> Set<String> {
        guard let review, !folded.isEmpty else { return folded }
        let opened = held.union(opening(review, outline: outline()))
        return folded.subtracting(opened.subtracting(chosen))
    }

    /// Keeps open what `review` opens in `outline`, also once its marks move elsewhere, as while the person writes in
    /// a block beside a removed one.
    @MainActor
    public mutating func hold(review: NoteEditorReview?, outline: @autoclosure () -> NoteOutline) {
        guard let review, !folded.isEmpty else { return }
        held.formUnion(opening(review, outline: outline()))
    }

    /// Opens or closes `ids` as the person asked; `reviewing` while a review is shown.
    public mutating func set(_ ids: Set<String>, closed: Bool, reviewing: Bool) {
        if closed { folded.formUnion(ids) } else { folded.subtract(ids) }
        if reviewing { chosen.formUnion(ids) }
    }

    /// Opens the toggles among `closed`, those drawn closed, that hide `blockId`.
    @MainActor
    public mutating func reveal(_ blockId: String, outline: NoteOutline, closed: Set<String>) {
        folded.subtract(closed.subtracting(outline.revealing(blockId, folded: closed)))
    }

    /// The marks are gone: every toggle the person closed is drawn closed again.
    public mutating func endReview() {
        chosen = []
        held = []
    }

    /// Follows the toggles to the new ids of blocks that came back under other ones.
    public mutating func rename(_ ids: [String: String]) {
        folded = Set(folded.compactMap { ids[$0] })
        chosen = Set(chosen.compactMap { ids[$0] })
        held = Set(held.compactMap { ids[$0] })
    }

    @MainActor
    private func opening(_ review: NoteEditorReview, outline: NoteOutline) -> Set<String> {
        let changed = review.added.union(review.changed).union(review.removed.compactMap(\.beforeBlockId))
        return folded.subtracting(changed.reduce(folded) { outline.revealing($1, folded: $0) })
    }
}
