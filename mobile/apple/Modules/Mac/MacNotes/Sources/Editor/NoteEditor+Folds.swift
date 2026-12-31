import CoreKit
import Foundation

/// The toggles of the note: which the person closed, and what the caret does when the marks of a review stop holding
/// one open.
extension NoteEditor {

    /// Takes the toggles to draw closed in `state`; those over `caret` open.
    func takeFolds(of state: NoteEditorState, caret: NoteEditorCaret?, outline: NoteOutline) {
        let endsReview = isReviewShown && state.review == nil
        isReviewShown = state.review != nil
        if state.review == nil { folds.endReview() }
        folds.hold(review: state.review, outline: outline)
        var next = folds.closed(review: state.review, outline: outline)
        if let caret, !next.isEmpty {
            folds.reveal(caret.blockId, outline: outline, closed: next)
            next = folds.closed(review: state.review, outline: outline)
        }
        if endsReview { leaveWhatCloses(next.subtracting(closed)) }
        closed = next
    }

    /// Opens or closes the toggles `ids`.
    func setFolded(_ ids: Set<String>, closed: Bool) {
        // The page is not shown again over a composition, so a click on a toggle ends it first.
        if textView.hasMarkedText() { textView.unmarkText() }
        var next = folds
        next.set(ids, closed: closed, reviewing: isReviewShown)
        guard next != folds else { return }
        sendTyped()
        folds = next
        showAgain()
    }

    /// The marks that held `toggles` open are gone: the caret and a selection of blocks leave what they hide again.
    private func leaveWhatCloses(_ toggles: Set<String>) {
        guard !rows.isEmpty, !toggles.isEmpty else { return }
        // The first one found is the outermost, whose own line stays shown.
        let hidden = rows.rows.indices.filter { toggles.contains(rows.rows[$0].block.id) }
            .map { (toggle: $0, under: ($0 + 1)..<max(rows.ends[$0], $0 + 1)) }
        let range = textView.selectedRange()
        let ends = [rows.index(at: range.location), rows.index(at: range.upperBound)]
        if let place = hidden.first(where: { place in ends.contains { place.under.contains($0) } }) {
            select(NSRange(location: rows.textRange(place.toggle).upperBound, length: 0))
        }
        if let selection = blockSelection,
           [selection.anchor, selection.head].compactMap(rows.index(of:))
            .contains(where: { index in hidden.contains { $0.under.contains(index) } }) {
            blockSelection = nil
        }
    }
}
