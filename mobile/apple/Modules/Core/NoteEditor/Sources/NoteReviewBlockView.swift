import CoreKit
import DesignSystem
import SwiftUI

/// A block of a page as the editor draws it, read only: for looking through what changed. `struck` draws the text of a
/// removed block through.
struct NoteReviewBlockView: View {

    // MARK: - Dependencies
    private let block: NoteEditorBlock
    private let struck: Bool

    // MARK: - Init
    init(block: NoteEditorBlock, struck: Bool) {
        self.block = block
        self.struck = struck
    }

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: 2) {
            if hasMarker {
                NoteBlockMarker(block: block, isFolded: false, onToggleDone: {}, onFold: {})
            }
            if block.type == .quote {
                NoteQuoteBar().padding(.vertical, NoteEditorMetrics.editorInset.height)
            }
            Text(content)
                .font(NoteBlockStyle.font(block.type))
                .foregroundStyle(NoteBlockStyle.color(block))
                .strikethrough(struck || (block.type == .todo && block.done))
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, NoteEditorMetrics.editorInset.width)
                .padding(.vertical, NoteEditorMetrics.editorInset.height)
        }
        .padding(.leading, CGFloat(block.indent) * NoteBlockStyle.indentWidth)
        // A link in it is only shown: it takes no tap, and VoiceOver's action on it opens nothing.
        .allowsHitTesting(false)
        .environment(\.openURL, OpenURLAction { _ in .discarded })
    }
}

// MARK: - Subviews
private extension NoteReviewBlockView {

    var hasMarker: Bool {
        block.marker != nil || block.type == .todo || block.type == .page
    }

    /// An empty block keeps the height of one line.
    var content: AttributedString {
        block.runs.isEmpty ? AttributedString(" ") : NoteText.attributed(block.runs)
    }
}
