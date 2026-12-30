import CoreKit
import DesignSystem
import SwiftUI

/// A block of a page as the editor draws it, read only: for looking through what changed. `struck` draws the text of a
/// removed block through.
public struct NoteReviewBlockView: View {

    // MARK: - Dependencies
    private let block: NoteEditorBlock
    private let struck: Bool

    // MARK: - Init
    public init(block: NoteEditorBlock, struck: Bool) {
        self.block = block
        self.struck = struck
    }

    // MARK: - Body
    public var body: some View {
        HStack(alignment: .top, spacing: 2) {
            if hasMarker {
                NoteBlockMarker(block: block, isFolded: false, onToggleDone: {}, onFold: {})
                    .allowsHitTesting(false)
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
