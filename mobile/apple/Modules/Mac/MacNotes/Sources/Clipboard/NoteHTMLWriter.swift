import CoreKit
import Foundation

/// Writes copied blocks as HTML, which other apps paste with their headings, lists and formats.
enum NoteHTMLWriter {

    static func html(_ blocks: [NoteEditorBlock]) -> String {
        var html = ""
        /// The lists that are open, from the outermost.
        var lists: [String] = []
        for block in blocks {
            let list = listTag(block.type)
            let depth = list == nil ? 0 : min(block.indent + 1, lists.count + 1)
            while lists.count > depth { html += "</li></\(lists.removeLast())>" }
            if let list {
                if lists.count == depth, lists.last == list {
                    html += "</li>"
                } else {
                    if lists.count == depth, let other = lists.popLast() { html += "</li></\(other)>" }
                    html += "<\(list)>"
                    lists.append(list)
                }
                let box = block.type == .todo ? "<input type=\"checkbox\"\(block.done ? " checked" : "")> " : ""
                html += "<li>" + box + inline(block.runs)
            } else {
                html += element(block)
            }
        }
        while let list = lists.popLast() { html += "</li></\(list)>" }
        return html
    }

    private static func listTag(_ type: NoteEditorBlockType) -> String? {
        switch type {
        case .bullet, .todo: "ul"
        case .number: "ol"
        case .text, .heading1, .heading2, .heading3, .quote, .page, .toggle: nil
        }
    }

    private static func element(_ block: NoteEditorBlock) -> String {
        let tag = switch block.type {
        case .heading1: "h1"
        case .heading2: "h2"
        case .heading3: "h3"
        case .quote: "blockquote"
        case .text, .bullet, .number, .todo, .page, .toggle: "p"
        }
        return "<\(tag)>\(inline(block.runs))</\(tag)>"
    }

    static func inline(_ runs: [NoteEditorRun]) -> String {
        runs.map { run in
            var text = escaped(run.text).replacingOccurrences(of: "\n", with: "<br>")
            let marks = [
                ("code", run.code), ("strong", run.bold), ("em", run.italic), ("s", run.strike), ("u", run.underline)
            ]
            for (tag, isOn) in marks where isOn { text = "<\(tag)>\(text)</\(tag)>" }
            if let link = run.link { text = "<a href=\"\(escaped(link))\">\(text)</a>" }
            return text
        }
        .joined()
    }

    private static func escaped(_ text: String) -> String {
        text.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
    }
}
