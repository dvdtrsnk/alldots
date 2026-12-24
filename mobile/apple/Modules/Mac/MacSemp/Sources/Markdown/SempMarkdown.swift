import Foundation

/// One block of a reply's Markdown. The text of a block still holds its inline marks.
indirect enum SempMarkdown: Equatable {

    // MARK: - Marker
    enum Marker: Equatable {

        case bullet
        case number(Int)
        case toDo(isDone: Bool)
    }

    // MARK: - Alignment
    enum Alignment: Equatable {

        case leading
        case center
        case trailing
    }

    case paragraph(String)
    case heading(level: Int, String)
    /// `level` is how deep the item is nested, 0 for the outermost list.
    case item(Marker, level: Int, String)
    case quote([SempMarkdown])
    case code(String)
    case table(header: [String], rows: [[String]], alignments: [Alignment])
    case rule
}

// MARK: - Parsing
extension SempMarkdown {

    /// Splits `text` into its blocks. A line break inside a paragraph stays a line break, as in a chat.
    static func parse(_ text: String) -> [SempMarkdown] {
        var parser = SempMarkdownParser(lines: text.components(separatedBy: .newlines))
        return parser.parse()
    }
}

/// Reads a Markdown text line by line.
private struct SempMarkdownParser {

    // MARK: - Properties
    let lines: [String]
    private var index = 0
    private var blocks: [SempMarkdown] = []
    /// The indentations of the lists that are open, outermost first.
    private var indents: [Int] = []
    /// Whether a line without a mark continues the block above it.
    private var continues = false

    // MARK: - Init
    init(lines: [String]) {
        self.lines = lines
    }

    // MARK: - Methods
    mutating func parse() -> [SempMarkdown] {
        while index < lines.count {
            let line = lines[index]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty {
                continues = false
                index += 1
            } else if !takeCode(line) && !takeQuote(trimmed) && !takeTable(trimmed) && !takeItem(line) {
                takeText(line, trimmed)
            }
        }
        return blocks
    }

    // MARK: - Blocks
    private mutating func takeCode(_ line: String) -> Bool {
        guard let match = line.firstMatch(of: /^(\s*)(`{3,}|~{3,})[^`]*$/) else { return false }
        let indent = match.output.1.count
        let fence = String(match.output.2)
        var code: [String] = []
        index += 1
        while index < lines.count {
            let next = lines[index]
            index += 1
            if next.trimmingCharacters(in: .whitespaces).hasPrefix(fence) { break }
            code.append(String(next.dropFirst(min(indent, next.prefix { $0 == " " }.count))))
        }
        add(.code(code.joined(separator: "\n")))
        return true
    }

    private mutating func takeQuote(_ trimmed: String) -> Bool {
        guard trimmed.hasPrefix(">") else { return false }
        var quoted: [String] = []
        while index < lines.count {
            let next = lines[index].trimmingCharacters(in: .whitespaces)
            guard next.hasPrefix(">") else { break }
            let content = next.dropFirst()
            quoted.append(String(content.first == " " ? content.dropFirst() : content))
            index += 1
        }
        add(.quote(SempMarkdown.parse(quoted.joined(separator: "\n"))))
        return true
    }

    private mutating func takeTable(_ trimmed: String) -> Bool {
        guard trimmed.contains("|"), index + 1 < lines.count else { return false }
        let delimiter = lines[index + 1].trimmingCharacters(in: .whitespaces)
        guard delimiter.contains("|"), delimiter.contains("-") else { return false }
        let marks = Self.cells(delimiter)
        let header = Self.cells(trimmed)
        let isTable = marks.count == header.count && marks.allSatisfy { $0.wholeMatch(of: /:?-+:?/) != nil }
        guard isTable else { return false }
        index += 2
        var rows: [[String]] = []
        while index < lines.count {
            let next = lines[index].trimmingCharacters(in: .whitespaces)
            guard next.contains("|") else { break }
            let cells = Self.cells(next)
            rows.append((0..<header.count).map { $0 < cells.count ? cells[$0] : "" })
            index += 1
        }
        add(.table(header: header, rows: rows, alignments: marks.map(Self.alignment)))
        return true
    }

    private mutating func takeItem(_ line: String) -> Bool {
        if line.wholeMatch(of: /\s*([-*_])(\s*\1){2,}\s*/) != nil {
            index += 1
            add(.rule)
            return true
        }
        guard let match = line.firstMatch(of: /^(\s*)([-*+\u{2022}]|\d{1,4}[.)])\s+(.*)$/) else { return false }
        let indent = match.output.1.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
        while let last = indents.last, indent < last { indents.removeLast() }
        if indents.last.map({ indent > $0 }) ?? true { indents.append(indent) }
        var content = String(match.output.3)
        var marker = Int(match.output.2.dropLast()).map(SempMarkdown.Marker.number) ?? .bullet
        if let toDo = content.firstMatch(of: /^\[([ xX])\]\s+(.*)$/) {
            marker = .toDo(isDone: toDo.output.1 != " ")
            content = String(toDo.output.2)
        }
        blocks.append(.item(marker, level: indents.count - 1, content))
        continues = true
        index += 1
        return true
    }

    private mutating func takeText(_ line: String, _ trimmed: String) {
        index += 1
        if let match = trimmed.firstMatch(of: /^(#{1,6})\s+(.*?)(?:\s+#+)?$/) {
            return add(.heading(level: match.output.1.count, String(match.output.2)))
        }
        if continues, let last = blocks.last {
            switch last {
            case .paragraph(let text):
                blocks[blocks.count - 1] = .paragraph(text + "\n" + trimmed)
                return
            case .item(let marker, let level, let text) where line.first?.isWhitespace == true:
                blocks[blocks.count - 1] = .item(marker, level: level, text + "\n" + trimmed)
                return
            case .heading, .item, .quote, .code, .table, .rule: break
            }
        }
        add(.paragraph(trimmed))
        continues = true
    }

    /// Adds a block that ends the lists above it.
    private mutating func add(_ block: SempMarkdown) {
        blocks.append(block)
        indents = []
        continues = false
    }

    // MARK: - Table cells
    /// The cells of a table line; a `|` in code or after a backslash is text.
    private static func cells(_ line: String) -> [String] {
        var cells: [String] = []
        var cell = ""
        var isCode = false
        var isEscaped = false
        for character in line {
            if isEscaped {
                cell += character == "|" ? "|" : "\\\(character)"
                isEscaped = false
            } else if character == "\\" {
                isEscaped = true
            } else if character == "|" && !isCode {
                cells.append(cell)
                cell = ""
            } else {
                if character == "`" { isCode.toggle() }
                cell.append(character)
            }
        }
        cells.append(cell)
        var trimmed = cells.map { $0.trimmingCharacters(in: .whitespaces) }
        if line.hasPrefix("|") { trimmed.removeFirst() }
        if line.hasSuffix("|"), !trimmed.isEmpty { trimmed.removeLast() }
        return trimmed
    }

    private static func alignment(_ mark: String) -> SempMarkdown.Alignment {
        guard mark.hasSuffix(":") else { return .leading }
        return mark.hasPrefix(":") ? .center : .trailing
    }
}
