import CoreKit
import DesignSystem
import SwiftUI

/// The draft as the text editor holds it, and its mentions drawn in it.
enum SempDraftText {

    static func attributed(_ draft: SempDraft) -> AttributedString {
        var text = AttributedString(draft.text)
        style(&text, mentions: draft.mentions)
        return text
    }

    /// Draws `mentions` highlighted and everything else as plain text.
    static func style(_ text: inout AttributedString, mentions: [SempDraftMention]) {
        text.foregroundColor = nil
        text.backgroundColor = nil
        for mention in mentions {
            let start = index(at: mention.start, in: text)
            let end = index(at: mention.start + mention.length, in: text)
            text[start..<end].foregroundColor = Theme.Colors.accent
            text[start..<end].backgroundColor = Theme.Colors.accent.opacity(0.14)
        }
    }

    /// The UTF-16 offset of the cursor, the end of a selection.
    static func caret(of selection: AttributedTextSelection, in text: AttributedString) -> Int {
        switch selection.indices(in: text) {
        case .insertionPoint(let index): offset(of: index, in: text)
        case .ranges(let ranges): ranges.ranges.last.map { offset(of: $0.upperBound, in: text) } ?? 0
        }
    }

    static func offset(of index: AttributedString.Index, in text: AttributedString) -> Int {
        String(text[text.startIndex..<index].characters).utf16.count
    }

    /// The index `offset` UTF-16 units into `text`, kept inside it.
    static func index(at offset: Int, in text: AttributedString) -> AttributedString.Index {
        var index = text.startIndex
        var counted = 0
        while index < text.endIndex {
            let next = text.index(afterCharacter: index)
            let width = String(text[index..<next].characters).utf16.count
            if counted + width > offset { break }
            counted += width
            index = next
        }
        return index
    }
}
