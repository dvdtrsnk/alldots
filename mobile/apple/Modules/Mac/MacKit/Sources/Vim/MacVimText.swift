import Foundation

/// The motions and text objects of Vim over a text of lines divided by line feeds. Positions are UTF-16 offsets, as
/// the text system counts them, and always stand on the start of a composed character.
struct MacVimText {

    // MARK: - Class of a character
    enum Class: Equatable {

        case space, word, punctuation
    }

    /// What `f`, `F`, `t` and `T` look for.
    struct Find {

        let target: Character
        let forward: Bool
        let till: Bool
    }

    // MARK: - Dependencies
    let string: NSString

    var length: Int { string.length }

    // MARK: - Characters
    /// The composed character at `index`; empty at the end.
    func character(_ index: Int) -> String {
        guard index >= 0, index < length else { return "" }
        return string.substring(with: string.rangeOfComposedCharacterSequence(at: index))
    }

    /// The position after the character at `index`, or `length`.
    func next(_ index: Int) -> Int {
        guard index < length else { return length }
        return string.rangeOfComposedCharacterSequence(at: max(index, 0)).upperBound
    }

    /// The position of the character before `index`, or 0.
    func previous(_ index: Int) -> Int {
        guard index > 0 else { return 0 }
        return string.rangeOfComposedCharacterSequence(at: min(index, length) - 1).location
    }

    func isLineFeed(_ index: Int) -> Bool { index >= 0 && index < length && string.character(at: index) == 10 }

    // MARK: - Lines
    func lineStart(_ index: Int) -> Int {
        var start = min(max(index, 0), length)
        while start > 0, string.character(at: start - 1) != 10 { start -= 1 }
        return start
    }

    /// The position of the line feed that ends the line of `index`, or `length` for the last line.
    func lineEnd(_ index: Int) -> Int {
        var end = min(max(index, 0), length)
        while end < length, string.character(at: end) != 10 { end += 1 }
        return end
    }

    /// The last position the normal mode cursor can stand on in the line of `index`: its last character, or its start
    /// when the line is empty.
    func lastColumn(_ index: Int) -> Int {
        let start = lineStart(index)
        let end = lineEnd(index)
        return end > start ? previous(end) : start
    }

    /// The position the normal mode cursor takes when it is asked to stand at `index`.
    func clamped(_ index: Int) -> Int {
        let index = min(max(index, 0), length)
        guard index >= lineEnd(index) else {
            return index < length ? string.rangeOfComposedCharacterSequence(at: index).location : index
        }
        return lastColumn(index)
    }

    func firstNonBlank(_ index: Int) -> Int {
        var position = lineStart(index)
        let end = lineEnd(index)
        while position < end, isBlank(position) { position += 1 }
        return position
    }

    var lineCount: Int { number(ofLineAt: length) }

    /// The number of the line of `index`, from 1.
    func number(ofLineAt index: Int) -> Int {
        var number = 1
        for position in 0..<min(max(index, 0), length) where string.character(at: position) == 10 { number += 1 }
        return number
    }

    /// The start of the line `number`, from 1; a number past the end is the last line.
    func start(ofLine number: Int) -> Int {
        var position = 0
        var line = 1
        while line < number {
            let end = lineEnd(position)
            guard end < length else { break }
            position = end + 1
            line += 1
        }
        return position
    }

    /// The start of the line `count` lines below (above, for a negative count) the line of `index`.
    func line(_ index: Int, offsetBy count: Int) -> Int {
        start(ofLine: max(number(ofLineAt: index) + count, 1))
    }

    /// The whole lines from the line of `first` to the line of `last`, with the line feed after them when there is one.
    func lines(from first: Int, to last: Int) -> NSRange {
        let start = lineStart(min(first, last))
        let end = lineEnd(max(first, last))
        return NSRange(location: start, length: min(end + 1, length) - start)
    }

    // MARK: - Words
    func isBlank(_ index: Int) -> Bool {
        guard index < length else { return false }
        let code = string.character(at: index)
        return code == 32 || code == 9 || code == 0x2028 || code == 0xA0
    }

    func kind(_ index: Int, big: Bool) -> Class {
        let value = character(index)
        guard let scalar = value.unicodeScalars.first else { return .space }
        if CharacterSet.whitespacesAndNewlines.contains(scalar) { return .space }
        if big { return .word }
        return CharacterSet.alphanumerics.contains(scalar) || value == "_" ? .word : .punctuation
    }

    /// An empty line is a word of its own.
    private func isEmptyLine(_ index: Int) -> Bool {
        isLineFeed(index) && (index == 0 || isLineFeed(index - 1))
    }

    /// `w` and `W`: the start of the next word.
    func nextWordStart(_ index: Int, big: Bool) -> Int {
        var position = index
        guard position < length else { return length }
        let first = kind(position, big: big)
        if first != .space {
            while position < length, kind(position, big: big) == first { position = next(position) }
        }
        while position < length, kind(position, big: big) == .space {
            let after = next(position)
            if isLineFeed(position), isEmptyLine(after) { return after }
            position = after
        }
        return position
    }

    /// `e` and `E`: the last character of this or the next word.
    func nextWordEnd(_ index: Int, big: Bool) -> Int {
        var position = next(index)
        while position < length, kind(position, big: big) == .space { position = next(position) }
        guard position < length else { return max(previous(length), index) }
        let first = kind(position, big: big)
        while next(position) < length, kind(next(position), big: big) == first { position = next(position) }
        return position
    }

    /// `b` and `B`: the start of this or the previous word.
    func previousWordStart(_ index: Int, big: Bool) -> Int {
        var position = previous(index)
        while position > 0, kind(position, big: big) == .space, !isEmptyLine(position) { position = previous(position) }
        guard !isEmptyLine(position) else { return position }
        let first = kind(position, big: big)
        while position > 0, kind(previous(position), big: big) == first { position = previous(position) }
        return position
    }

    /// `ge` and `gE`: the last character of the previous word.
    func previousWordEnd(_ index: Int, big: Bool) -> Int {
        var position = index
        guard position < length else { return previous(length) }
        let first = kind(position, big: big)
        if first != .space {
            while position > 0, kind(position, big: big) == first { position = previous(position) }
            if position == 0, kind(position, big: big) == first { return 0 }
        } else {
            position = previous(position)
        }
        while position > 0, kind(position, big: big) == .space, !isEmptyLine(position) { position = previous(position) }
        return position
    }

    // MARK: - Search in the line
    /// `f`, `F`, `t` and `T`: nil when the line has no `count`th `target` on that side.
    func find(_ search: Find, from index: Int, count: Int, repeated: Bool) -> Int? {
        let (forward, till) = (search.forward, search.till)
        let value = String(search.target)
        var position = index
        // A repeated `t` would find the character it already stands before.
        if repeated, till { position = forward ? next(position) : previous(position) }
        var found = 0
        while found < count {
            if forward {
                position = next(position)
                guard position < lineEnd(index) else { return nil }
            } else {
                guard position > lineStart(index) else { return nil }
                position = previous(position)
            }
            if character(position) == value { found += 1 }
        }
        guard till else { return position }
        return forward ? previous(position) : next(position)
    }

    // MARK: - Brackets
    private static let brackets: [String: (other: String, forward: Bool)] = [
        "(": (")", true), ")": ("(", false), "[": ("]", true), "]": ("[", false), "{": ("}", true), "}": ("{", false),
        "<": (">", true), ">": ("<", false)
    ]

    /// `%`: the bracket that matches the one at or after `index` in its line.
    func matchingBracket(_ index: Int) -> Int? {
        var position = index
        let end = lineEnd(index)
        while position < end, Self.brackets[character(position)] == nil { position = next(position) }
        let open = character(position)
        guard let pair = Self.brackets[open], position < end else { return nil }
        return match(from: position, open: open, close: pair.other, forward: pair.forward)
    }

    func match(from start: Int, open: String, close: String, forward: Bool) -> Int? {
        var depth = 0
        var position = start
        while true {
            let value = character(position)
            if value == open { depth += 1 }
            if value == close {
                depth -= 1
                if depth == 0 { return position }
            }
            if forward {
                position = next(position)
                if position >= length { return nil }
            } else {
                if position == 0 { return nil }
                position = previous(position)
            }
        }
    }

    // MARK: - Paragraphs and sentences
    /// `}`: the next empty line, or the end of the text.
    func nextParagraph(_ index: Int) -> Int {
        var position = lineStart(index)
        while position < length, lineStart(position) == lineEnd(position) { position = lineEnd(position) + 1 }
        while position < length, lineStart(position) != lineEnd(position) { position = lineEnd(position) + 1 }
        return min(position, length)
    }

    /// `{`: the previous empty line, or the start of the text.
    func previousParagraph(_ index: Int) -> Int {
        var position = lineStart(index)
        while position > 0, lineStart(position) == lineEnd(position) { position = lineStart(position - 1) }
        while position > 0, lineStart(position) != lineEnd(position) { position = lineStart(position - 1) }
        return position
    }

    var sentenceStarts: [Int] {
        var starts = [0]
        var position = 0
        while position < length {
            let value = character(position)
            var after = next(position)
            if isLineFeed(position) {
                while after < length, isBlank(after) { after = next(after) }
                starts.append(after)
            } else if [".", "!", "?"].contains(value) {
                while after < length, [")", "]", "\"", "'"].contains(character(after)) { after = next(after) }
                if after < length, isBlank(after) {
                    while after < length, isBlank(after) { after = next(after) }
                    starts.append(after)
                }
            }
            position = next(position)
        }
        return Array(Set(starts)).sorted()
    }

    /// `)`: the start of the next sentence.
    func nextSentence(_ index: Int) -> Int { sentenceStarts.first { $0 > index } ?? length }

    /// `(`: the start of this or the previous sentence.
    func previousSentence(_ index: Int) -> Int { sentenceStarts.last { $0 < index } ?? 0 }
}
