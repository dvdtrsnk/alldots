import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// Writes the Markdown of a reply as one attributed text, so that the person can select across its blocks: headings,
/// lists, quotes, code and tables laid out by TextKit's text blocks.
struct SempMarkdownText {

    // MARK: - Properties
    let size: CGFloat
    private let result = NSMutableAttributedString()

    // MARK: - Init
    init(size: CGFloat) {
        self.size = size
    }

    // MARK: - Methods
    func render(_ text: String) -> NSAttributedString {
        write(SempMarkdown.parse(text), in: [])
        // The line break that ends the last paragraph would show as an empty line.
        if result.string.hasSuffix("\n") {
            result.deleteCharacters(in: NSRange(location: result.length - 1, length: 1))
        }
        return result
    }

    /// The text of a message of the person, as it was written.
    /// A message of the person as they wrote it, each mention as a link to its item.
    static func plain(_ text: String, size: CGFloat, mentions: [SempEntryMention] = []) -> NSAttributedString {
        let style = NSMutableParagraphStyle()
        style.lineSpacing = size * 0.2
        let result = NSMutableAttributedString(string: text, attributes: [
            .font: NSFont.systemFont(ofSize: size), .foregroundColor: MacColors.text, .paragraphStyle: style
        ])
        let accent = NSColor(Theme.Colors.appAccent)
        for mention in mentions {
            let range = NSRange(location: mention.start, length: mention.length)
            guard mention.start >= 0, NSMaxRange(range) <= result.length,
                  let url = URL(string: "alldots://items/\(mention.itemId)")
            else { continue }
            result.addAttributes(
                [.link: url, .foregroundColor: accent, .backgroundColor: accent.withAlphaComponent(0.14)],
                range: range
            )
        }
        return result
    }
}

// MARK: - Blocks
private extension SempMarkdownText {

    func write(_ blocks: [SempMarkdown], in textBlocks: [NSTextBlock]) {
        for (index, block) in blocks.enumerated() {
            let isLast = index == blocks.count - 1
            // TextKit gives the last row of a table no margin under it.
            let gap: CGFloat = index > 0 && blocks[index - 1].isTable ? size * 0.75 : 0
            switch block {
            case .paragraph(let text):
                let style = style(in: textBlocks, after: isLast ? 0 : 0.6)
                style.paragraphSpacingBefore = gap
                paragraph(inline(text), style)
            case .heading(let level, let text):
                let style = style(in: textBlocks, after: 0.35)
                style.paragraphSpacingBefore = index == 0 ? 0 : max(size * 0.7, gap)
                paragraph(inline(text, font: headingFont(level)), style)
            case .item(let marker, let level, let text):
                let next = isLast ? nil : blocks[index + 1]
                let after: CGFloat = if next == nil { 0 } else { next?.isItem == true ? 0.28 : 0.6 }
                item(marker, level: level, text, style(in: textBlocks, after: after), gap: gap)
            case .quote(let quoted):
                write(quoted, in: textBlocks + [quoteBlock(over: gap, under: isLast ? 0 : size * 0.75)])
            case .code(let code):
                write(code: code, in: textBlocks, over: max(gap, 2), under: isLast ? 2 : size * 0.75)
            case .table(let header, let rows, let alignments):
                write(header: header, rows: rows, alignments: alignments, in: textBlocks)
            case .rule:
                paragraph(NSMutableAttributedString(string: " "), style(in: textBlocks + [ruleBlock()], after: 0))
            }
        }
    }

    func item(
        _ marker: SempMarkdown.Marker,
        level: Int,
        _ text: String,
        _ style: NSMutableParagraphStyle,
        gap: CGFloat
    ) {
        let step = size * 1.5
        let start = CGFloat(level) * step
        style.paragraphSpacingBefore = gap
        style.firstLineHeadIndent = start
        style.headIndent = start + step
        style.tabStops = [NSTextTab(textAlignment: .left, location: start + step)]
        let line = NSMutableAttributedString(string: mark(marker, level: level) + "\t", attributes: [
            .font: NSFont.monospacedDigitSystemFont(ofSize: marker.isToDo ? size * 1.25 : size, weight: .regular),
            .foregroundColor: marker == .bullet ? MacColors.text : MacColors.secondaryText
        ])
        let content = inline(text.replacingOccurrences(of: "\n", with: "\u{2028}"))
        if marker == .toDo(isDone: true) {
            let all = NSRange(location: 0, length: content.length)
            content.addAttribute(.foregroundColor, value: MacColors.secondaryText, range: all)
        }
        line.append(content)
        paragraph(line, style)
    }

    func mark(_ marker: SempMarkdown.Marker, level: Int) -> String {
        switch marker {
        case .bullet: level.isMultiple(of: 2) ? "\u{2022}" : "\u{25E6}"
        case .number(let number): "\(number)."
        case .toDo(let isDone): isDone ? "\u{2611}\u{FE0E}" : "\u{2610}\u{FE0E}"
        }
    }

    func write(code: String, in textBlocks: [NSTextBlock], over: CGFloat, under: CGFloat) {
        let block = SempCodeBlock(code: code)
        block.setContentWidth(100, type: .percentageValueType)
        block.setWidth(SempCodeBlock.padding, type: .absoluteValueType, for: .padding)
        block.setWidth(over, type: .absoluteValueType, for: .margin, edge: .minY)
        block.setWidth(under, type: .absoluteValueType, for: .margin, edge: .maxY)
        let style = NSMutableParagraphStyle()
        style.lineSpacing = 3
        style.textBlocks = textBlocks + [block]
        let font = NSFont.monospacedSystemFont(ofSize: size * 0.88, weight: .regular)
        paragraph(NSMutableAttributedString(string: code, attributes: [
            .font: font, .foregroundColor: MacColors.text
        ]), style)
    }

    func write(
        header: [String],
        rows: [[String]],
        alignments: [SempMarkdown.Alignment],
        in textBlocks: [NSTextBlock]
    ) {
        let table = NSTextTable()
        table.numberOfColumns = header.count
        table.collapsesBorders = true
        table.setContentWidth(100, type: .percentageValueType)
        for (row, cells) in ([header] + rows).enumerated() {
            for (column, cell) in cells.enumerated() {
                let block = NSTextTableBlock(
                    table: table, startingRow: row, rowSpan: 1, startingColumn: column, columnSpan: 1
                )
                block.setWidth(6, type: .absoluteValueType, for: .padding, edge: .minY)
                block.setWidth(6, type: .absoluteValueType, for: .padding, edge: .maxY)
                block.setWidth(column == 0 ? 2 : 10, type: .absoluteValueType, for: .padding, edge: .minX)
                block.setWidth(10, type: .absoluteValueType, for: .padding, edge: .maxX)
                block.setWidth(1, type: .absoluteValueType, for: .border, edge: .maxY)
                block.setBorderColor(row == 0 ? .tertiaryLabelColor : .separatorColor)
                block.verticalAlignment = .topAlignment
                let style = style(in: textBlocks + [block], after: 0)
                style.alignment = alignments[column].text
                let text = cell.replacingOccurrences(of: "<br>", with: "\u{2028}")
                let font = NSFont.systemFont(ofSize: size * 0.94, weight: row == 0 ? .semibold : .regular)
                paragraph(inline(text, font: font), style)
            }
        }
    }

    func quoteBlock(over: CGFloat, under: CGFloat) -> NSTextBlock {
        let block = NSTextBlock()
        block.setContentWidth(100, type: .percentageValueType)
        block.setWidth(3, type: .absoluteValueType, for: .border, edge: .minX)
        block.setBorderColor(.tertiaryLabelColor)
        block.setWidth(12, type: .absoluteValueType, for: .padding, edge: .minX)
        block.setWidth(over, type: .absoluteValueType, for: .margin, edge: .minY)
        block.setWidth(under, type: .absoluteValueType, for: .margin, edge: .maxY)
        return block
    }

    func ruleBlock() -> NSTextBlock {
        let block = NSTextBlock()
        block.setContentWidth(100, type: .percentageValueType)
        block.setWidth(1, type: .absoluteValueType, for: .border, edge: .minY)
        block.setBorderColor(.separatorColor)
        block.setWidth(size * 0.7, type: .absoluteValueType, for: .margin, edge: .minY)
        return block
    }
}

// MARK: - Text
private extension SempMarkdownText {

    func paragraph(_ text: NSMutableAttributedString, _ style: NSParagraphStyle) {
        text.append(NSAttributedString(string: "\n", attributes: [.font: NSFont.systemFont(ofSize: size)]))
        text.addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: text.length))
        result.append(text)
    }

    func style(in textBlocks: [NSTextBlock], after: CGFloat) -> NSMutableParagraphStyle {
        let style = NSMutableParagraphStyle()
        style.lineSpacing = size * 0.24
        style.paragraphSpacing = size * after
        style.textBlocks = textBlocks
        return style
    }

    func headingFont(_ level: Int) -> NSFont {
        let scale: CGFloat = switch level {
        case 1: 1.35
        case 2: 1.2
        case 3: 1.08
        default: 1
        }
        return .systemFont(ofSize: size * scale, weight: .semibold)
    }

    /// A line with its inline marks: bold, italic, code, strikethrough and links.
    func inline(_ line: String, font: NSFont? = nil) -> NSMutableAttributedString {
        let base = font ?? .systemFont(ofSize: size)
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        guard let parsed = try? AttributedString(markdown: line, options: options) else {
            return NSMutableAttributedString(string: line, attributes: [
                .font: base, .foregroundColor: MacColors.text
            ])
        }
        let text = NSMutableAttributedString()
        for run in parsed.runs {
            let intent = run.inlinePresentationIntent ?? []
            var attributes: [NSAttributedString.Key: Any] = [
                .font: Self.font(base, for: intent), .foregroundColor: MacColors.text
            ]
            if intent.contains(.strikethrough) { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            if intent.contains(.code) { attributes[.backgroundColor] = NSColor.labelColor.withAlphaComponent(0.07) }
            if let link = run.link {
                attributes[.link] = link
                attributes[.foregroundColor] = NSColor(Theme.Colors.appAccent)
                if SempLink(link) == nil {
                    attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
                    attributes[.underlineColor] = NSColor(Theme.Colors.appAccent).withAlphaComponent(0.4)
                    attributes[.toolTip] = link.absoluteString
                }
            }
            text.append(NSAttributedString(string: String(parsed[run.range].characters), attributes: attributes))
        }
        return text
    }

    static func font(_ base: NSFont, for intent: InlinePresentationIntent) -> NSFont {
        if intent.contains(.code) { return .monospacedSystemFont(ofSize: base.pointSize * 0.9, weight: .regular) }
        var traits: NSFontDescriptor.SymbolicTraits = base.fontDescriptor.symbolicTraits
        if intent.contains(.stronglyEmphasized) { traits.insert(.bold) }
        if intent.contains(.emphasized) { traits.insert(.italic) }
        return NSFont(descriptor: base.fontDescriptor.withSymbolicTraits(traits), size: base.pointSize) ?? base
    }
}

// MARK: - Values
private extension SempMarkdown {

    var isItem: Bool {
        if case .item = self { true } else { false }
    }

    var isTable: Bool {
        if case .table = self { true } else { false }
    }
}

// MARK: - Marker
private extension SempMarkdown.Marker {

    var isToDo: Bool {
        if case .toDo = self { true } else { false }
    }
}

// MARK: - Alignment
private extension SempMarkdown.Alignment {

    var text: NSTextAlignment {
        switch self {
        case .leading: .natural
        case .center: .center
        case .trailing: .right
        }
    }
}

/// The box around a piece of code, which TextKit's own block would draw with square corners. It keeps the code for the
/// button that copies it.
final class SempCodeBlock: NSTextBlock {

    // MARK: - Properties
    static let padding: CGFloat = 12
    let code: String

    // MARK: - Init
    init(code: String) {
        self.code = code
        super.init()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - NSTextBlock
    override func drawBackground(
        withFrame frameRect: NSRect,
        in controlView: NSView?,
        characterRange charRange: NSRange,
        layoutManager: NSLayoutManager
    ) {
        let box = Self.box(of: frameRect, margins: (width(for: .margin, edge: .minY), width(for: .margin, edge: .maxY)))
        let path = NSBezierPath(roundedRect: box.insetBy(dx: 0.5, dy: 0.5), xRadius: 8, yRadius: 8)
        NSColor.labelColor.withAlphaComponent(0.04).setFill()
        path.fill()
        NSColor.labelColor.withAlphaComponent(0.09).setStroke()
        path.stroke()
    }

    /// The box inside the margins of the block's frame.
    static func box(of frame: NSRect, margins: (top: CGFloat, bottom: CGFloat)) -> NSRect {
        NSRect(
            x: frame.minX, y: frame.minY + margins.top, width: frame.width,
            height: frame.height - margins.top - margins.bottom
        )
    }
}
