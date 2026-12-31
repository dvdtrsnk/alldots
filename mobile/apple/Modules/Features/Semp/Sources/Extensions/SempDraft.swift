import CoreKit
import Foundation

/// The message being written: its text, the mentions in it and the cursor. Positions count UTF-16 units, as the shared
/// layer does.
struct SempDraft: Equatable {

    var text = ""
    var mentions: [SempDraftMention] = []
    var caret = 0

    /// The draft after the field's text became `new` with the cursor at `newCaret`. A mention that lost a character
    /// goes as a whole; one that got text put inside it becomes plain text; the others move with their text.
    func edited(to new: String, caret newCaret: Int) -> SempDraft {
        let before = Array(text.utf16)
        let after = Array(new.utf16)
        // The cursor tells apart the places an edit among equal characters can have happened.
        var prefix = 0
        while prefix < min(before.count, after.count, newCaret), before[prefix] == after[prefix] { prefix += 1 }
        // Neither end of the edit may split a character of two units, which many emoji are.
        if prefix > 0, UTF16.isLeadSurrogate(before[prefix - 1]) { prefix -= 1 }
        var suffix = 0
        while suffix < min(before.count, after.count) - prefix,
              before[before.count - 1 - suffix] == after[after.count - 1 - suffix] {
            suffix += 1
        }
        if suffix > 0, UTF16.isTrailSurrogate(before[before.count - suffix]) { suffix -= 1 }
        let oldEnd = before.count - suffix
        let inserted = after.count - suffix - prefix
        // A deletion takes the whole mention it reaches into. Text typed over part of one keeps what stands around it.
        let replaced = SempDraftMentions.deletion(
            of: NSRange(location: prefix, length: oldEnd - prefix), mentions: mentions
        )
        let start = replaced.location
        let end = NSMaxRange(replaced)
        let insertion = inserted > 0 ? after[start..<(after.count - (before.count - end))] : after[prefix..<prefix]
        var units = before
        units.replaceSubrange(start..<end, with: insertion)
        return SempDraft(
            text: String(decoding: units, as: UTF16.self),
            mentions: SempDraftMentions.adjusted(mentions, replacing: replaced, length: insertion.count),
            caret: inserted > 0 || start == prefix && end == oldEnd ? newCaret : start + insertion.count
        )
    }

    /// The draft with the text from `start` to the cursor replaced by a mention of `suggestion`, the cursor after the
    /// space that follows it.
    func choosing(_ suggestion: SempMentionSuggestion, from start: Int) -> SempDraft {
        guard let next = SempDraftMentions.choosing(
            suggestion, in: text, from: start, caret: caret, mentions: mentions
        ) else { return self }
        return SempDraft(text: next.text, mentions: next.mentions, caret: next.caret)
    }
}
