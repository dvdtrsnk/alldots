import CoreKit
import SwiftUI

/// How the page marks what a reply of Semp did to a block: a faint blue as of selected text for what it added, red for
/// what it removed, grey for what it only edited.
extension NoteReviewMark {

    var color: Color {
        switch self {
        case .added: Color.blue.opacity(0.18)
        case .changed: Color.gray.opacity(0.2)
        case .removed: Color.red.opacity(0.14)
        }
    }

    /// What the colour says, for VoiceOver.
    var name: String {
        switch self {
        case .added: String(localized: "noteEditor.review.added", bundle: .module)
        case .changed: String(localized: "noteEditor.review.changed", bundle: .module)
        case .removed: String(localized: "noteEditor.review.removed", bundle: .module)
        }
    }
}

// MARK: - Marked rows
extension View {

    /// The row on the colour of what Semp did to its block, when the page shows that, below the blocks Semp removed
    /// from before it.
    @ViewBuilder
    func noteReviewMark(of blockId: String, review: NoteEditorReview?, blocks: [NoteEditorBlock]) -> some View {
        let mark = review?.mark(of: blockId)
        NoteReviewGhosts(review: review, blocks: blocks, before: blockId)
        background(mark?.color ?? .clear, in: RoundedRectangle(cornerRadius: 6))
            .background { NoteReviewFirstPlace(review: review, blocks: blocks, blockId: blockId) }
            .accessibilityValue(mark?.name ?? "")
    }
}

/// The blocks Semp removed from before the block `before`, or from the end of the page, struck through; they are only
/// shown.
struct NoteReviewGhosts: View {

    let review: NoteEditorReview?
    let blocks: [NoteEditorBlock]
    let before: String?

    var body: some View {
        ForEach(review?.ghosts(before: before) ?? []) { ghost in
            NoteReviewBlockView(block: ghost.block, struck: true)
                .background(NoteReviewMark.removed.color, in: RoundedRectangle(cornerRadius: 6))
                .background {
                    if before == nil { NoteReviewFirstPlace(review: review, blocks: blocks, blockId: nil) }
                }
                .accessibilityElement(children: .combine)
                .accessibilityValue(NoteReviewMark.removed.name)
                .accessibilityIdentifier(NoteEditorIdentifiers.ghost(ghost.id))
        }
    }
}

/// Scrolls to the first change of the page, when this is its place.
private struct NoteReviewFirstPlace: View {

    let review: NoteEditorReview?
    let blocks: [NoteEditorBlock]
    let blockId: String?

    var body: some View {
        if let review, review.firstPlace(in: blocks) == blockId, blockId != nil || !review.removed.isEmpty {
            NoteReviewReveal()
        }
    }
}

/// Scrolls the page around it until this place shows, once it is on screen.
struct NoteReviewReveal: UIViewRepresentable {

    func makeUIView(context: Context) -> RevealView { RevealView() }

    func updateUIView(_ view: RevealView, context: Context) {}

    final class RevealView: UIView {

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            // The page lays its blocks out first.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in self?.reveal() }
        }

        private func reveal() {
            var ancestor = superview
            while let view = ancestor, !(view is UIScrollView) { ancestor = view.superview }
            guard let scroll = ancestor as? UIScrollView else { return }
            // The room around the change stops at the ends of the content: scrolling past them would stay there.
            let around = convert(bounds, to: scroll).insetBy(dx: 0, dy: -160)
            let content = CGRect(origin: .zero, size: scroll.contentSize)
            scroll.scrollRectToVisible(around.intersection(content), animated: true)
        }
    }
}
