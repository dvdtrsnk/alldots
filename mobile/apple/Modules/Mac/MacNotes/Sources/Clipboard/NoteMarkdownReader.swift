import CoreKit
import Foundation

/// Reads pasted plain text of several lines, which may be Markdown as people and other apps write it: each line is a
/// block, its indentation a level, and blank lines only stand between blocks. The page's own Markdown is read by the
/// shared layer; this one takes what comes from elsewhere.
enum NoteMarkdownReader {

    static func read(_ text: String) -> [NoteEditorBlock] {
        var blocks: [NoteEditorBlock] = []
        var fence: [String]?
        /// The widths of the indentations of the list items above, from the outermost.
        var levels: [Int] = []
        for line in NoteFragment.split(text) {
            let content = line.trimmingCharacters(in: .whitespaces)
            if content.hasPrefix("```"), !content.dropFirst(3).contains("`") {
                if let code = fence { blocks.append(codeBlock(code)) }
                fence = fence == nil ? [] : nil
                continue
            }
            if fence != nil {
                fence?.append(line)
                continue
            }
            // Three marks alone are a rule between paragraphs.
            let isRule = content.count >= 3 && content.allSatisfy { "-*_ ".contains($0) }
            guard !content.isEmpty, !isRule else { continue }
            let (type, done, rest) = kind(of: content)
            let isList = [.bullet, .number, .todo].contains(type)
            let width = line.prefix { $0 == " " || $0 == "\t" }.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
            if isList || width > 0 {
                levels.removeAll { $0 >= width }
            } else {
                levels = []
            }
            blocks.append(NoteFragment.block(type, inline(rest), indent: levels.count, done: done))
            if isList { levels.append(width) }
        }
        if let code = fence, !code.isEmpty { blocks.append(codeBlock(code)) }
        return blocks
    }

    /// Lines of code stay one block, their breaks soft.
    static func codeBlock(_ lines: [String]) -> NoteEditorBlock {
        let text = lines.joined(separator: "\n")
        return NoteFragment.block(.text, text.isEmpty ? [] : [NoteEditorRun(text, code: true)])
    }

    private static func kind(of line: String) -> (NoteEditorBlockType, done: Bool, rest: String) {
        let todo = /^(?:[-*+] )?\[([ xX]?)\] +(.*)$/
        if let match = line.firstMatch(of: todo) {
            return (.todo, match.output.1.lowercased() == "x", String(match.output.2))
        }
        if let match = line.firstMatch(of: /^(#{1,6}) +(.*?)(?: +#+)?$/) {
            let types: [NoteEditorBlockType] = [.heading1, .heading2, .heading3]
            return (types[min(match.output.1.count, types.count) - 1], false, String(match.output.2))
        }
        if let match = line.firstMatch(of: /^[-*+•◦▪‣] +(.*)$/) { return (.bullet, false, String(match.output.1)) }
        if let match = line.firstMatch(of: /^\d{1,3}[.)] +(.*)$/) { return (.number, false, String(match.output.1)) }
        if let match = line.firstMatch(of: /^> ?(.*)$/) { return (.quote, false, String(match.output.1)) }
        return (.text, false, line)
    }

    /// The inline formats of one line, read by the system's Markdown parser.
    private static func inline(_ text: String) -> [NoteEditorRun] {
        guard !text.isEmpty else { return [] }
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        guard let parsed = try? AttributedString(markdown: text, options: options), !parsed.characters.isEmpty else {
            return [NoteEditorRun(text)]
        }
        var runs: [NoteEditorRun] = []
        for run in parsed.runs {
            let intent = run.inlinePresentationIntent ?? []
            NoteText.append(NoteEditorRun(
                String(parsed[run.range].characters),
                bold: intent.contains(.stronglyEmphasized),
                italic: intent.contains(.emphasized),
                code: intent.contains(.code),
                link: run.link?.absoluteString,
                strike: intent.contains(.strikethrough)
            ), to: &runs)
        }
        return runs
    }
}
