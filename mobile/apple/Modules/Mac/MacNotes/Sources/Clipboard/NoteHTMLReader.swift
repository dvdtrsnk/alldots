import CoreKit
import Foundation

/// Reads HTML another app or a web page put on the pasteboard into blocks: headings, paragraphs, lists with their
/// levels, boxes, quotes and code, and in them bold, italic, underline, strike, code and links. Styles, colours,
/// scripts and pictures are left out, and nothing is loaded.
struct NoteHTMLReader {

    // MARK: - State
    private var blocks: [NoteEditorBlock] = []
    private var runs: [NoteEditorRun] = []
    private var open: [Element] = []
    /// The type and level the text read next belongs to, until a block ends.
    private var shape: (type: NoteEditorBlockType, indent: Int, done: Bool)?

    private struct Element {

        let name: String
        var format: NoteEditorRun
        var keepsSpaces: Bool
        var isHidden: Bool
    }

    // MARK: - Reading
    static func read(_ html: String) -> [NoteEditorBlock] {
        var reader = NoteHTMLReader()
        var scanner = NoteHTMLScanner(html)
        while let token = scanner.next() {
            switch token {
            case .text(let text): reader.add(text)
            case .open(let name, let attributes, let isClosed): reader.begin(name, attributes, isClosed: isClosed)
            case .close(let name): reader.end(name)
            }
        }
        reader.endBlock()
        return reader.blocks
    }

    // MARK: - Tags
    private static let void: Set<String> = ["br", "hr", "img", "input", "meta", "link", "col", "source", "wbr"]
    private static let hidden: Set<String> = ["script", "style", "head", "title", "noscript", "template", "svg"]
    private static let headings: Set<String> = ["h1", "h2", "h3", "h4", "h5", "h6"]
    private static let blockTags: Set<String> = [
        "p", "div", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "table", "tr", "section",
        "article", "header", "footer", "main", "aside", "nav", "figure", "figcaption", "dl", "dt", "dd", "body", "html",
        "tbody", "thead", "details", "summary", "form"
    ]

    private mutating func begin(_ name: String, _ attributes: [String: String], isClosed: Bool) {
        switch name {
        case "br":
            lineBreak()
            return
        case "input" where attributes["type"]?.lowercased() == "checkbox":
            shape = (.todo, shape?.indent ?? level, attributes["checked"] != nil)
            return
        case "td", "th":
            if !runs.isEmpty { append(" \u{00B7} ") }
        default: break
        }
        guard !Self.void.contains(name), !isClosed else { return }
        if Self.blockTags.contains(name) { endBlock() }
        let parent = open.last
        let style = attributes["style"]?.lowercased().replacingOccurrences(of: " ", with: "") ?? ""
        open.append(Element(
            name: name,
            format: format(name, attributes, style, from: parent?.format ?? NoteEditorRun("")),
            keepsSpaces: (parent?.keepsSpaces ?? false) || name == "pre" || style.contains("white-space:pre"),
            isHidden: (parent?.isHidden ?? false) || Self.hidden.contains(name) || style.contains("display:none")
        ))
        startShape(name, attributes)
    }

    private mutating func end(_ name: String) {
        guard let index = open.lastIndex(where: { $0.name == name }) else { return }
        if Self.blockTags.contains(name) { endBlock() }
        // An empty heading or list item gives its type to nothing after it.
        if name == "li" || Self.headings.contains(name) { shape = nil }
        open.removeSubrange(index...)
    }

    private mutating func startShape(_ name: String, _ attributes: [String: String]) {
        switch name {
        case "h1": shape = (.heading1, 0, false)
        case "h2": shape = (.heading2, 0, false)
        case "h3", "h4", "h5", "h6": shape = (.heading3, 0, false)
        case "li":
            let list = open.last { $0.name == "ul" || $0.name == "ol" }?.name
            let checked = attributes["aria-checked"] ?? attributes["data-checked"]
            if let checked {
                shape = (.todo, level, checked == "true")
            } else {
                shape = (list == "ol" ? .number : .bullet, level, false)
            }
        default: break
        }
    }

    /// How deep in lists the text is.
    private var level: Int {
        max(open.filter { $0.name == "ul" || $0.name == "ol" }.count - 1, 0)
    }

    private func format(
        _ name: String, _ attributes: [String: String], _ style: String, from parent: NoteEditorRun
    ) -> NoteEditorRun {
        var format = parent
        switch name {
        case "b", "strong": format.bold = true
        case "i", "em", "cite": format.italic = true
        case "u", "ins": format.underline = true
        case "s", "del", "strike": format.strike = true
        case "code", "kbd", "samp", "tt", "pre": format.code = true
        case "a":
            if let address = attributes["href"], NotePastedText.isWebAddress(address) || address.hasPrefix("mailto:") {
                format.link = address
            }
        // A heading is bold by its type already.
        case "h1", "h2", "h3", "h4", "h5", "h6": format.bold = false
        default: break
        }
        for weight in ["font-weight:bold", "font-weight:600", "font-weight:700", "font-weight:800"]
        where style.contains(weight) && !name.hasPrefix("h") { format.bold = true }
        // Google Docs wraps everything in a bold element that is not bold.
        if style.contains("font-weight:normal") || style.contains("font-weight:400") { format.bold = false }
        if style.contains("font-style:italic") { format.italic = true }
        if style.contains("line-through") { format.strike = true }
        if style.contains("text-decoration:underline"), name != "a" { format.underline = true }
        return format
    }

    // MARK: - Text
    private mutating func add(_ text: String) {
        guard open.last?.isHidden != true else { return }
        guard open.last?.keepsSpaces != true else {
            return addLines(text)
        }
        let isAtStart = runs.last.map { $0.text.last?.isWhitespace == true } ?? true
        var collapsed = ""
        var wasSpace = isAtStart
        for character in text {
            let isSpace = character.isWhitespace && character != "\u{00A0}"
            if isSpace, wasSpace { continue }
            collapsed.append(isSpace ? " " : character == "\u{00A0}" ? " " : character)
            wasSpace = isSpace
        }
        append(collapsed)
    }

    /// Text that keeps its lines: inside code they stay one block, elsewhere each is a block of its own.
    private mutating func addLines(_ text: String) {
        let isCode = open.contains { $0.name == "pre" }
        let ends = CharacterSet(charactersIn: "\n\u{2028}\u{2029}")
        let lines = text.replacing("\r\n", with: "\n").replacing("\r", with: "\n").components(separatedBy: ends)
        for (index, line) in lines.enumerated() {
            if index > 0 {
                if isCode { append("\n") } else { endBlock() }
            }
            append(line)
        }
    }

    private mutating func append(_ text: String) {
        var run = open.last?.format ?? NoteEditorRun("")
        run.text = text
        NoteText.append(run, to: &runs)
    }

    /// A line break inside a paragraph is a block of its own; in a list item or a quote it stays inside.
    private mutating func lineBreak() {
        let staysInside = shape != nil || open.contains { $0.name == "pre" || $0.name == "blockquote" }
        if staysInside { append("\n") } else { endBlock() }
    }

    // MARK: - Blocks
    private mutating func endBlock() {
        trim()
        defer { runs = [] }
        guard !runs.isEmpty else { return }
        let isQuote = open.contains { $0.name == "blockquote" }
        let place = shape ?? (isQuote ? .quote : .text, inListItem ? level + 1 : 0, false)
        blocks.append(NoteFragment.block(place.type, runs, indent: place.indent, done: place.done))
        shape = nil
    }

    /// Whether the text belongs to a list item whose own line was read already.
    private var inListItem: Bool { open.contains { $0.name == "li" } }

    private mutating func trim() {
        let isCode = open.contains { $0.name == "pre" }
        while let last = runs.last {
            let text = last.text.replacing(/\s+$/, with: "")
            if text.isEmpty { runs.removeLast() } else { runs[runs.count - 1].text = text; break }
        }
        guard !isCode else { return }
        while let first = runs.first {
            let text = first.text.replacing(/^\s+/, with: "")
            if text.isEmpty { runs.removeFirst() } else { runs[0].text = text; break }
        }
    }
}

/// Splits HTML into tags and text, forgiving what is not well formed.
struct NoteHTMLScanner {

    enum Token: Equatable {

        case text(String)
        case open(String, [String: String], isClosed: Bool)
        case close(String)
    }

    // MARK: - State
    private var rest: Substring

    // MARK: - Init
    init(_ html: String) {
        rest = html[...]
    }

    // MARK: - Methods
    mutating func next() -> Token? {
        skipSilentTags()
        guard let first = rest.first else { return nil }
        guard first == "<" else {
            let end = rest.firstIndex(of: "<") ?? rest.endIndex
            defer { rest = rest[end...] }
            return .text(Self.unescaped(String(rest[..<end])))
        }
        let second = rest.dropFirst().first
        guard second == "/" || second?.isLetter == true else {
            rest = rest.dropFirst()
            return .text("<")
        }
        let tag = takeTag()
        if second == "/" { return .close(tag.dropFirst().trimmingCharacters(in: .whitespaces).lowercased()) }
        return Self.opening(tag)
    }

    /// Passes the comments and the declarations that stand here, however many follow each other.
    private mutating func skipSilentTags() {
        while rest.hasPrefix("<!") || rest.hasPrefix("<?") {
            if rest.hasPrefix("<!--") {
                rest = rest.range(of: "-->").map { rest[$0.upperBound...] } ?? ""
            } else {
                _ = takeTag()
            }
        }
    }

    /// The inside of the tag that starts here; a `>` in a quoted value does not end it.
    private mutating func takeTag() -> Substring {
        var quote: Character?
        var index = rest.index(after: rest.startIndex)
        let start = index
        while index < rest.endIndex {
            let character = rest[index]
            if let open = quote {
                if character == open { quote = nil }
            } else if character == "\"" || character == "'" {
                quote = character
            } else if character == ">" {
                break
            }
            index = rest.index(after: index)
        }
        let tag = rest[start..<index]
        rest = index < rest.endIndex ? rest[rest.index(after: index)...] : ""
        return tag
    }

    private static func opening(_ tag: Substring) -> Token {
        let name = tag.prefix { !$0.isWhitespace && $0 != "/" }
        var attributes: [String: String] = [:]
        let pattern = /([^\s=\/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/
        for match in tag.dropFirst(name.count).matches(of: pattern) {
            let value = match.output.2 ?? match.output.3 ?? match.output.4 ?? ""
            attributes[match.output.1.lowercased()] = unescaped(String(value))
        }
        return .open(name.lowercased(), attributes, isClosed: tag.hasSuffix("/"))
    }

    // MARK: - Entities
    private static let entities = [
        "amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": "\u{00A0}", "ndash": "–", "mdash": "—",
        "hellip": "…", "bdquo": "„", "ldquo": "“", "rdquo": "”", "lsquo": "‘", "rsquo": "’", "sbquo": "‚", "laquo": "«",
        "raquo": "»", "bull": "•", "middot": "·", "copy": "©", "reg": "®", "trade": "™", "euro": "€", "deg": "°",
        "times": "×", "rarr": "→", "larr": "←", "shy": "", "zwnj": "", "zwj": ""
    ]

    static func unescaped(_ text: String) -> String {
        guard text.contains("&") else { return text }
        return text.replacing(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z]+);/) { match in
            let name = String(match.output.1)
            guard name.hasPrefix("#") else { return entities[name] ?? String(match.output.0) }
            let isHex = name.dropFirst().first?.lowercased() == "x"
            let code = isHex ? UInt32(name.dropFirst(2), radix: 16) : UInt32(name.dropFirst())
            return code.flatMap(Unicode.Scalar.init).map { String($0) } ?? ""
        }
    }
}
