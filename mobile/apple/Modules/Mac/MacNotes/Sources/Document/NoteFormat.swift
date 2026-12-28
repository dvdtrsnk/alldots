import AppKit
import CoreKit

/// The format of a stretch of text, as an attribute of the text storage. It is the only attribute the note's text is
/// read back from; everything else is only how the format looks, so nothing foreign ever reaches the note.
final class NoteFormat: NSObject, Sendable {

    // MARK: - Properties
    /// The format of a run whose text is empty.
    let run: NoteEditorRun

    static let plain = NoteFormat(NoteEditorRun(""))

    // MARK: - Init
    init(_ run: NoteEditorRun) {
        var format = run
        format.text = ""
        self.run = format
    }

    // MARK: - NSObject
    override func isEqual(_ object: Any?) -> Bool { (object as? NoteFormat)?.run == run }

    override var hash: Int { run.hashValue }

    // MARK: - Marks
    func has(_ mark: NoteEditorMark) -> Bool {
        switch mark {
        case .bold: run.bold
        case .italic: run.italic
        case .code: run.code
        case .strike: run.strike
        case .underline: run.underline
        }
    }

    func setting(_ mark: NoteEditorMark, _ isOn: Bool) -> NoteFormat {
        var format = run
        switch mark {
        case .bold: format.bold = isOn
        case .italic: format.italic = isOn
        case .code: format.code = isOn
        case .strike: format.strike = isOn
        case .underline: format.underline = isOn
        }
        return NoteFormat(format)
    }

    func linked(to address: String?) -> NoteFormat {
        var format = run
        format.link = address
        return NoteFormat(format)
    }
}

// MARK: - Attribute
extension NSAttributedString.Key {

    static let noteFormat = NSAttributedString.Key("app.alldots.noteFormat")
}

/// Text as the text storage holds it. A soft line break inside a block is a line separator there, so that a paragraph
/// is always one block, and a line feed in the note.
enum NoteText {

    static let softBreak = "\u{2028}"

    static func stored(_ text: String) -> String {
        text.replacingOccurrences(of: "\n", with: softBreak)
    }

    /// Whether `text` is more than one block: a soft line break does not end one.
    static func hasLines(_ text: String) -> Bool {
        text.contains { $0.isNewline && String($0) != softBreak }
    }

    /// The runs of `range` of `text`, joined where neighbours have the same format.
    static func runs(_ text: NSAttributedString, in range: NSRange) -> [NoteEditorRun] {
        var runs: [NoteEditorRun] = []
        text.enumerateAttribute(.noteFormat, in: range) { value, part, _ in
            var run = (value as? NoteFormat ?? .plain).run
            run.text = (text.string as NSString).substring(with: part)
                .replacingOccurrences(of: softBreak, with: "\n")
            append(run, to: &runs)
        }
        return runs
    }

    /// The part of `runs` in `range`, which counts UTF-16 units.
    static func slice(_ runs: [NoteEditorRun], _ range: Range<Int>) -> [NoteEditorRun] {
        var result: [NoteEditorRun] = []
        var position = 0
        for run in runs {
            let text = run.text as NSString
            let part = range.clamped(to: position..<(position + text.length))
            if !part.isEmpty {
                var cut = run
                cut.text = text.substring(with: NSRange(location: part.lowerBound - position, length: part.count))
                append(cut, to: &result)
            }
            position += text.length
        }
        return result
    }

    static func append(_ run: NoteEditorRun, to runs: inout [NoteEditorRun]) {
        guard !run.text.isEmpty else { return }
        if let last = runs.last, NoteFormat(last) == NoteFormat(run) {
            runs[runs.count - 1].text += run.text
        } else {
            runs.append(run)
        }
    }

    /// Where a position `offset` in `old` is in `new`: behind the same character, or where that one was.
    static func map(_ offset: Int, from old: String, to new: String) -> Int {
        guard old != new else { return offset }
        let (head, tail) = shared(old, new)
        let (before, after) = (Array(old.utf16), Array(new.utf16))
        if offset <= head { return offset }
        if before.count - offset < tail { return after.count - (before.count - offset) }
        let change = after[head..<(after.count - tail)].difference(from: before[head..<(before.count - tail)])
        var removed: Set<Int> = []
        var inserted: Set<Int> = []
        for step in change {
            switch step {
            case .remove(let index, _, _): removed.insert(head + index)
            case .insert(let index, _, _): inserted.insert(head + index)
            }
        }
        var (from, place) = (head, head)
        while from < offset {
            if removed.contains(from) {
                from += 1
            } else if inserted.contains(place) {
                place += 1
            } else {
                from += 1
                place += 1
            }
        }
        var boundary = min(place, after.count)
        while isInside(new as NSString, boundary) { boundary -= 1 }
        return boundary
    }

    /// Whether a character of `text`, as a person sees it, is on both sides of `offset`.
    private static func isInside(_ text: NSString, _ offset: Int) -> Bool {
        offset > 0 && offset < text.length && text.rangeOfComposedCharacterSequence(at: offset).location != offset
    }

    /// How many UTF-16 units two texts share at the start, and how many of the rest at the end. Both end between
    /// characters: a part of an emoji is no text of its own.
    static func shared(_ old: String, _ new: String) -> (head: Int, tail: Int) {
        let before = old as NSString
        let after = new as NSString
        let shortest = min(before.length, after.length)
        var head = 0
        while head < shortest, before.character(at: head) == after.character(at: head) { head += 1 }
        while isInside(before, head) || isInside(after, head) { head -= 1 }
        var tail = 0
        while tail < shortest - head,
              before.character(at: before.length - 1 - tail) == after.character(at: after.length - 1 - tail) {
            tail += 1
        }
        while isInside(before, before.length - tail) || isInside(after, after.length - tail) { tail -= 1 }
        return (head, tail)
    }
}

// MARK: - Colours
extension NoteEditorColor {

    /// The colour of text in this colour: the system's, which follows light and dark.
    var text: NSColor {
        switch self {
        case .gray: .systemGray
        case .brown: .systemBrown
        case .orange: .systemOrange
        case .yellow: .systemYellow
        case .green: .systemGreen
        case .blue: .systemBlue
        case .purple: .systemPurple
        case .pink: .systemPink
        case .red: .systemRed
        }
    }

    /// The colour behind text highlighted in this colour.
    var highlight: NSColor { text.withAlphaComponent(0.28) }

    var titleKey: String.LocalizationValue {
        switch self {
        case .gray: "notes.color.gray"
        case .brown: "notes.color.brown"
        case .orange: "notes.color.orange"
        case .yellow: "notes.color.yellow"
        case .green: "notes.color.green"
        case .blue: "notes.color.blue"
        case .purple: "notes.color.purple"
        case .pink: "notes.color.pink"
        case .red: "notes.color.red"
        }
    }

    var title: String { String(localized: titleKey, bundle: .module) }
}
