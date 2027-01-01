import Foundation

/// Keeps the mentions of a draft where their text is while the draft is edited. All places are in UTF-16 units.
public enum SempDraftMentions {

    /// The range an edit must replace so that no mention is left half written: a deletion that reaches into one takes
    /// it whole.
    public static func deletion(of range: NSRange, mentions: [SempDraftMention]) -> NSRange {
        mentions.reduce(range) { whole, mention in
            let token = NSRange(location: mention.start, length: mention.length)
            return NSIntersectionRange(range, token).length > 0 ? NSUnionRange(whole, token) : whole
        }
    }

    /// The mentions once `range` was replaced by `length` units: those after it move, and one that was written into is
    /// a mention no more.
    public static func adjusted(
        _ mentions: [SempDraftMention], replacing range: NSRange, length: Int
    ) -> [SempDraftMention] {
        mentions.compactMap { mention in
            var mention = mention
            if NSMaxRange(range) <= mention.start {
                mention.start += length - range.length
            } else if range.location < mention.start + mention.length {
                return nil
            }
            return mention
        }
    }

    /// The mentions whose text still stands where they say, which an undo of the field may have changed.
    public static func intact(_ mentions: [SempDraftMention], in text: String) -> [SempDraftMention] {
        let whole = text as NSString
        return mentions.filter { mention in
            let range = NSRange(location: mention.start, length: mention.length)
            return NSMaxRange(range) <= whole.length && whole.substring(with: range) == "@\(mention.title)"
        }
    }

    /// The draft with `suggestion` mentioned where `@` and what followed it stood, and the caret after it.
    public static func choosing(
        _ suggestion: SempMentionSuggestion,
        in text: String,
        from start: Int,
        caret: Int,
        mentions: [SempDraftMention]
    ) -> (text: String, mentions: [SempDraftMention], caret: Int)? {
        let whole = text as NSString
        guard start >= 0, caret >= start, caret <= whole.length else { return nil }
        let token = "@\(suggestion.title)"
        let range = NSRange(location: start, length: caret - start)
        let length = (token as NSString).length
        // A space follows, unless one is already there.
        let follows = caret < whole.length && whole.substring(with: NSRange(location: caret, length: 1)) == " "
        let inserted = follows ? token : token + " "
        var next = adjusted(mentions, replacing: range, length: (inserted as NSString).length)
        next.append(SempDraftMention(
            start: start, length: length, itemId: suggestion.itemId, databaseId: suggestion.databaseId,
            title: suggestion.title
        ))
        return (
            whole.replacingCharacters(in: range, with: inserted), next.sorted { $0.start < $1.start },
            start + length + 1
        )
    }
}
