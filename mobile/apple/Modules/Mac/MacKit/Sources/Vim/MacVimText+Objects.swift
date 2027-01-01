import Foundation

// MARK: - Text objects
extension MacVimText {

    /// The range of the text object `object` around `index`; `around` is `a`, else `i`. Nil when there is none.
    func textObject(_ object: Character, around: Bool, at index: Int) -> NSRange? {
        switch object {
        case "w": word(at: index, big: false, around: around)
        case "W": word(at: index, big: true, around: around)
        case "\"", "'", "`": quoted(String(object), at: index, around: around)
        case "(", ")", "b": block("(", ")", at: index, around: around)
        case "[", "]": block("[", "]", at: index, around: around)
        case "{", "}", "B": block("{", "}", at: index, around: around)
        case "<", ">": block("<", ">", at: index, around: around)
        case "p": paragraph(at: index, around: around)
        case "s": sentence(at: index, around: around)
        default: nil
        }
    }

    private func word(at index: Int, big: Bool, around: Bool) -> NSRange? {
        let start = lineStart(index)
        let end = lineEnd(index)
        guard end > start else { return nil }
        let position = min(index, previous(end))
        let target = kind(position, big: big)
        var low = position
        var high = next(position)
        while low > start, kind(previous(low), big: big) == target { low = previous(low) }
        while high < end, kind(high, big: big) == target { high = next(high) }
        guard around else { return NSRange(location: low, length: high - low) }
        if target == .space {
            guard high < end else { return NSRange(location: low, length: high - low) }
            let following = kind(high, big: big)
            while high < end, kind(high, big: big) == following { high = next(high) }
            return NSRange(location: low, length: high - low)
        }
        let trailing = high
        while high < end, kind(high, big: big) == .space { high = next(high) }
        if high == trailing {
            while low > start, kind(previous(low), big: big) == .space { low = previous(low) }
        }
        return NSRange(location: low, length: high - low)
    }

    private func quoted(_ quote: String, at index: Int, around: Bool) -> NSRange? {
        let start = lineStart(index)
        let end = lineEnd(index)
        var quotes: [Int] = []
        var position = start
        while position < end {
            if character(position) == quote, position == start || character(previous(position)) != "\\" {
                quotes.append(position)
            }
            position = next(position)
        }
        let pairs = stride(from: 0, to: quotes.count - quotes.count % 2, by: 2).map { (quotes[$0], quotes[$0 + 1]) }
        // The pair around the cursor, else the first one after it.
        guard let pair = pairs.first(where: { index <= $0.1 }) else { return nil }
        guard around else { return NSRange(location: pair.0 + 1, length: pair.1 - pair.0 - 1) }
        var high = pair.1 + 1
        var low = pair.0
        while high < end, isBlank(high) { high += 1 }
        if high == pair.1 + 1 {
            while low > start, isBlank(low - 1) { low -= 1 }
        }
        return NSRange(location: low, length: high - low)
    }

    private func block(_ open: String, _ close: String, at index: Int, around: Bool) -> NSRange? {
        var depth = 0
        var position = min(index, max(length - 1, 0))
        var opening: Int?
        if character(position) == close { position = previous(position) }
        while length > 0 {
            let value = character(position)
            if value == close { depth += 1 }
            if value == open {
                if depth == 0 {
                    opening = position
                    break
                }
                depth -= 1
            }
            if position == 0 { break }
            position = previous(position)
        }
        guard let opening, let closing = match(from: opening, open: open, close: close, forward: true),
              closing >= index else { return nil }
        return around
            ? NSRange(location: opening, length: next(closing) - opening)
            : NSRange(location: opening + 1, length: closing - opening - 1)
    }

    private func paragraph(at index: Int, around: Bool) -> NSRange? {
        let isEmpty = lineStart(index) == lineEnd(index)
        var low = lineStart(index)
        var high = lineEnd(index)
        while low > 0, (lineStart(low - 1) == lineEnd(low - 1)) == isEmpty { low = lineStart(low - 1) }
        while high < length, (lineStart(high + 1) == lineEnd(high + 1)) == isEmpty { high = lineEnd(high + 1) }
        if around {
            while high < length, (lineStart(high + 1) == lineEnd(high + 1)) != isEmpty {
                high = lineEnd(high + 1)
            }
        }
        return lines(from: low, to: high)
    }

    private func sentence(at index: Int, around: Bool) -> NSRange? {
        let starts = sentenceStarts
        let low = starts.last { $0 <= index } ?? 0
        var high = min(starts.first { $0 > index } ?? length, lineEnd(index))
        if !around {
            while high > low, isBlank(high - 1) { high -= 1 }
        }
        return NSRange(location: low, length: max(high - low, 0))
    }
}
