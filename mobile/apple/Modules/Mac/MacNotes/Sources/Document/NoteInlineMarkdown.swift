import CoreKit
import Foundation

/// Markdown around a stretch of text, applied when its closing mark is typed: `**bold**`, `*italic*`, `_italic_`,
/// `~~strike~~`, `` `code` `` and `[text](address)`.
enum NoteInlineMarkdown {

    struct Result: Equatable {

        let runs: [NoteEditorRun]
        let caret: Int
    }

    private struct Rule {

        let open: String
        let close: String
        let mark: NoteEditorMark
    }

    private static let rules = [
        Rule(open: "**", close: "**", mark: .bold),
        Rule(open: "__", close: "__", mark: .bold),
        Rule(open: "~~", close: "~~", mark: .strike),
        Rule(open: "`", close: "`", mark: .code),
        Rule(open: "*", close: "*", mark: .italic),
        Rule(open: "_", close: "_", mark: .italic)
    ]

    /// The runs of `block` with the stretch that ends at `caret` formatted and its marks taken out, if `typed`, the
    /// character before the caret, closes one.
    static func apply(to block: NoteEditorBlock, caret: Int, typed: String) -> Result? {
        guard ["*", "_", "~", "`", ")"].contains(typed) else { return nil }
        let text = block.text as NSString
        guard caret <= text.length, !block.isCodePanel else { return nil }
        let head = text.substring(to: caret) as NSString
        if typed == ")" { return link(block, head) }
        guard let rule = rules.first(where: { head.hasSuffix($0.close) }) else { return nil }
        let length = (rule.close as NSString).length
        let inner = head.substring(to: head.length - length) as NSString
        let open = inner.range(of: rule.open, options: .backwards)
        guard open.location != NSNotFound, isDelimiter(rule, at: open, in: inner) else { return nil }
        let content = NSRange(location: open.upperBound, length: inner.length - open.upperBound)
        guard isContent(inner.substring(with: content)) else { return nil }
        return replaced(block, open.location..<caret, by: content) { run in
            var run = NoteFormat(run).setting(rule.mark, true).run
            run.text = ""
            return run
        }
    }

    /// An opening mark stands at the start of a word, and a single one is not half of a double one.
    private static func isDelimiter(_ rule: Rule, at open: NSRange, in text: NSString) -> Bool {
        guard open.location > 0 else { return true }
        let before = text.substring(with: NSRange(location: open.location - 1, length: 1))
        if before == rule.open { return false }
        return rule.mark == .code || !(before.first?.isLetter ?? false) && !(before.first?.isNumber ?? false)
    }

    private static func isContent(_ text: String) -> Bool {
        guard let first = text.first, let last = text.last else { return false }
        return !first.isWhitespace && !last.isWhitespace && !text.allSatisfy { "*_~`".contains($0) }
    }

    private static func link(_ block: NoteEditorBlock, _ head: NSString) -> Result? {
        guard let match = try? /\[([^\[\]]+)\]\((https?:\/\/[^\s()]+)\)$/.firstMatch(in: head as String) else {
            return nil
        }
        let whole = (match.output.0 as NSString).length
        let start = head.length - whole
        let content = NSRange(location: start + 1, length: (String(match.output.1) as NSString).length)
        let address = String(match.output.2)
        return replaced(block, start..<head.length, by: content) { run in NoteFormat(run).linked(to: address).run }
    }

    /// `block` with `range` replaced by the text in `content`, each run of it in the format `restyle` gives it.
    private static func replaced(
        _ block: NoteEditorBlock,
        _ range: Range<Int>,
        by content: NSRange,
        restyle: (NoteEditorRun) -> NoteEditorRun
    ) -> Result {
        var runs = NoteText.slice(block.runs, 0..<range.lowerBound)
        for run in NoteText.slice(block.runs, content.location..<content.upperBound) {
            var restyled = restyle(run)
            restyled.text = run.text
            NoteText.append(restyled, to: &runs)
        }
        for run in NoteText.slice(block.runs, range.upperBound..<block.length) { NoteText.append(run, to: &runs) }
        return Result(runs: runs, caret: range.lowerBound + content.length)
    }
}
