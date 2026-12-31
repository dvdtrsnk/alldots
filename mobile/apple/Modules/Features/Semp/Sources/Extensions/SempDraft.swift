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
        var start = prefix
        var end = oldEnd
        var kept: [SempDraftMention] = []
        for mention in mentions {
            let mentionEnd = mention.start + mention.length
            if oldEnd > prefix, mention.start < oldEnd, mentionEnd > prefix {
                start = min(start, mention.start)
                end = max(end, mentionEnd)
            } else if !(oldEnd == prefix && prefix > mention.start && prefix < mentionEnd) {
                kept.append(mention)
            }
        }
        // A deletion takes the whole mention it reaches into. Text typed over part of one keeps what stands around it.
        let insertion = inserted > 0 ? after[start..<(after.count - (before.count - end))] : after[prefix..<prefix]
        var result = replacing(start..<end, with: String(decoding: insertion, as: UTF16.self), keeping: kept)
        if inserted > 0 || start == prefix && end == oldEnd { result.caret = newCaret }
        return result
    }

    /// The draft with the text from `start` to the cursor replaced by a mention of `suggestion`, the cursor after the
    /// space that follows it.
    func choosing(_ suggestion: SempMentionSuggestion, from start: Int) -> SempDraft {
        guard start >= 0, start <= caret else { return self }
        let token = "@\(suggestion.title)"
        let kept = mentions.filter { $0.start + $0.length <= start || $0.start >= caret }
        // A space follows, unless one is already there.
        let units = Array(text.utf16)
        let follows = caret < units.count && units[caret] == 32
        var result = replacing(start..<caret, with: follows ? token : token + " ", keeping: kept)
        if follows { result.caret += 1 }
        result.mentions.append(SempDraftMention(
            start: start,
            length: token.utf16.count,
            itemId: suggestion.itemId,
            databaseId: suggestion.databaseId,
            title: suggestion.title
        ))
        result.mentions.sort { $0.start < $1.start }
        return result
    }

    private func replacing(_ range: Range<Int>, with insertion: String, keeping: [SempDraftMention]) -> SempDraft {
        var units = Array(text.utf16)
        units.replaceSubrange(range, with: insertion.utf16)
        let shift = insertion.utf16.count - range.count
        return SempDraft(
            text: String(decoding: units, as: UTF16.self),
            mentions: keeping.map { mention in
                var moved = mention
                if mention.start >= range.upperBound { moved.start += shift }
                return moved
            },
            caret: range.lowerBound + insertion.utf16.count
        )
    }
}
