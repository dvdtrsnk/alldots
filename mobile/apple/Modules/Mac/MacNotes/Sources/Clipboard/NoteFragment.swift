import CoreKit
import Foundation

/// Blocks that are not in a note yet: read from pasted text, or cut out of a note to be copied. Their indents count
/// from the first level.
enum NoteFragment {

    static func block(
        _ type: NoteEditorBlockType, _ runs: [NoteEditorRun], indent: Int = 0, done: Bool = false
    ) -> NoteEditorBlock {
        NoteEditorBlock(id: "", type: type, indent: indent, done: done, runs: runs)
    }

    /// `text` as it is, each line a text block.
    static func lines(_ text: String) -> [NoteEditorBlock] {
        guard !text.isEmpty else { return [] }
        return split(text).map { block(.text, $0.isEmpty ? [] : [NoteEditorRun($0)]) }
    }

    static func split(_ text: String) -> [String] {
        text.replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .replacingOccurrences(of: "\u{2029}", with: "\n")
            .replacingOccurrences(of: NoteText.softBreak, with: "\n")
            .components(separatedBy: "\n")
    }

    /// `text` for a note: one line is taken as it is, several are read as Markdown.
    static func plainText(_ text: String) -> [NoteEditorBlock] {
        let trimmed = text.trimmingCharacters(in: .newlines)
        return NoteText.hasLines(trimmed) ? NoteMarkdownReader.read(trimmed) : lines(trimmed)
    }

    /// The blocks of `blocks` between two carets, with indents from the least one.
    static func cut(
        _ blocks: [NoteEditorBlock], from start: NoteEditorCaret, to end: NoteEditorCaret
    ) -> [NoteEditorBlock] {
        guard let first = blocks.firstIndex(where: { $0.id == start.blockId }),
              let last = blocks.firstIndex(where: { $0.id == end.blockId }), first <= last else { return [] }
        var part = Array(blocks[first...last])
        part[part.count - 1].runs = NoteText.slice(part[part.count - 1].runs, 0..<end.offset)
        part[0].runs = NoteText.slice(part[0].runs, start.offset..<max(blocks[first].length, start.offset))
        // A selection that starts inside a text takes the text, not its block.
        if start.offset > 0, part[0].type != .page {
            part[0].type = .text
            part[0].toggle = false
            part[0].done = false
        }
        // One that ends at the start of a block has nothing of that block.
        if part.count > 1, end.offset == 0 {
            part.removeLast()
        }
        return leveled(part)
    }

    static func leveled(_ blocks: [NoteEditorBlock]) -> [NoteEditorBlock] {
        let level = blocks.map(\.indent).min() ?? 0
        return blocks.map { block in
            var block = block
            block.indent -= level
            return block
        }
    }

    // MARK: - Writing
    /// The blocks as text another app shows well: lists with their marks, indented; one block alone is only its text.
    static func text(_ blocks: [NoteEditorBlock]) -> String {
        guard blocks.count > 1 else { return blocks.first?.text ?? "" }
        var numbers = [Int](repeating: 0, count: 16)
        return blocks.map { block in
            let level = min(block.indent, numbers.count - 1)
            for deeper in level..<numbers.count where block.type != .number || deeper > level { numbers[deeper] = 0 }
            if block.type == .number { numbers[level] += 1 }
            let mark = switch block.type {
            case .bullet: "- "
            case .number: "\(numbers[level]). "
            case .todo: block.done ? "[x] " : "[ ] "
            case .quote: "> "
            case .text, .heading1, .heading2, .heading3, .page, .toggle: ""
            }
            return String(repeating: "    ", count: level) + mark + block.text
        }
        .joined(separator: "\n")
    }

    static func html(_ blocks: [NoteEditorBlock]) -> String {
        "<meta charset=\"utf-8\">" + NoteHTMLWriter.html(blocks)
    }
}

/// The blocks a note puts on the pasteboard for another note, and the note they came from: only in that note a cut
/// subpage can come back as a subpage.
struct NoteClip: Codable {

    let noteId: String
    let blocks: [Block]

    struct Block: Codable {

        let type: String
        let indent: Int
        let done: Bool
        let toggle: Bool
        let pageId: String?
        let runs: [Run]
    }

    struct Run: Codable {

        let text: String
        let marks: [String]
        let link: String?
        let color: String?
        let highlight: String?
    }

    // MARK: - Init
    init(noteId: String, blocks: [NoteEditorBlock]) {
        self.noteId = noteId
        self.blocks = blocks.map { block in
            Block(
                type: "\(block.type)",
                indent: block.indent,
                done: block.done,
                toggle: block.toggle,
                pageId: block.pageId,
                runs: block.runs.map { run in
                    Run(
                        text: run.text,
                        marks: NoteEditorMark.allCases.filter { NoteFormat(run).has($0) }.map { "\($0)" },
                        link: run.link,
                        color: run.color.map { "\($0)" },
                        highlight: run.highlight.map { "\($0)" }
                    )
                }
            )
        }
    }

    // MARK: - Methods
    /// The blocks for the note `noteId`; a subpage of another note comes as its title.
    func blocks(for noteId: String) -> [NoteEditorBlock] {
        blocks.map { block in
            let type = NoteEditorBlockType.allCases.first { "\($0)" == block.type } ?? .text
            let isForeign = type == .page && noteId != self.noteId
            return NoteEditorBlock(
                id: "",
                type: isForeign ? .text : type,
                indent: block.indent,
                done: block.done,
                runs: block.runs.map(\.run),
                pageId: isForeign ? nil : block.pageId,
                toggle: block.toggle
            )
        }
    }
}

// MARK: - Run
private extension NoteClip.Run {

    var run: NoteEditorRun {
        NoteEditorRun(
            text,
            bold: marks.contains("bold"),
            italic: marks.contains("italic"),
            code: marks.contains("code"),
            link: link,
            strike: marks.contains("strike"),
            underline: marks.contains("underline"),
            color: Self.color(color),
            highlight: Self.color(highlight)
        )
    }

    static func color(_ name: String?) -> NoteEditorColor? {
        NoteEditorColor.allCases.first { "\($0)" == name }
    }
}
