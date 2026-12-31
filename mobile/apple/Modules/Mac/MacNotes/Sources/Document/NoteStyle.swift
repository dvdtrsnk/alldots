import AppKit
import CoreKit
import DesignSystem
import MacKit

/// How the blocks of a note look: fonts, indents and spaces, all of them scaled by the zoom of the text.
struct NoteStyle: Equatable {

    // MARK: - Properties
    let scale: CGFloat
    let bodySize: CGFloat

    /// The width of a level and of the place in front of a text that holds its bullet, number, box or arrow.
    var step: CGFloat { (26 * scale).rounded() }

    // MARK: - Init
    init(bodySize: CGFloat, scale: CGFloat) {
        self.scale = scale
        self.bodySize = bodySize
    }

    // MARK: - Fonts
    func size(_ type: NoteEditorBlockType) -> CGFloat {
        let ratio: CGFloat = switch type {
        case .heading1: 1.72
        case .heading2: 1.4
        case .heading3: 1.18
        case .text, .bullet, .number, .todo, .quote, .page, .toggle: 1
        }
        return (bodySize * scale * ratio).rounded(.toNearestOrEven)
    }

    func font(_ type: NoteEditorBlockType, _ format: NoteEditorRun = NoteEditorRun("")) -> NSFont {
        let base = weight(type)
        let weight: NSFont.Weight = format.bold && base < .bold ? .bold : base
        let size = size(type)
        let font = format.code
            ? NSFont.monospacedSystemFont(ofSize: size * 0.9, weight: weight)
            : NSFont.systemFont(ofSize: size, weight: weight)
        guard format.italic || type == .quote else { return font }
        return NSFontManager.shared.convert(font, toHaveTrait: .italicFontMask)
    }

    private func weight(_ type: NoteEditorBlockType) -> NSFont.Weight {
        switch type {
        case .heading1, .heading2: .bold
        case .heading3: .semibold
        case .text, .bullet, .number, .todo, .quote, .page, .toggle: .regular
        }
    }

    // MARK: - Layout
    /// The space around the lines of code on their panel.
    var panelInset: CGFloat { (12 * scale).rounded() }

    /// Where the text of `block` starts.
    func textIndent(_ block: NoteEditorBlock) -> CGFloat {
        CGFloat(block.indent) * step + markerWidth(block) + (block.isCode ? panelInset : 0)
    }

    /// The width in front of the text of `block`, 0 for one without a marker. A long number takes more.
    func markerWidth(_ block: NoteEditorBlock) -> CGFloat {
        switch block.type {
        case .todo, .toggle, .bullet, .page: return step
        case .quote: return (16 * scale).rounded()
        case .number:
            guard case .number(let label) = block.marker else { return step }
            let width = (label as NSString).size(withAttributes: [.font: markerFont]).width
            return max(step, (width + 9 * scale).rounded(.up))
        case .text, .heading1, .heading2, .heading3: return block.toggle ? step : 0
        }
    }

    var markerFont: NSFont { .monospacedDigitSystemFont(ofSize: size(.text), weight: .regular) }

    var hintFont: NSFont { .systemFont(ofSize: (13 * scale).rounded()) }

    /// The height of the line under an open toggle that says it is empty.
    var hintHeight: CGFloat { (26 * scale).rounded() }

    /// The space above and below a block.
    private func space(_ type: NoteEditorBlockType) -> (above: CGFloat, below: CGFloat) {
        switch type {
        case .heading1: (20, 4)
        case .heading2: (16, 3)
        case .heading3: (12, 2)
        case .text, .quote, .page: (4, 4)
        case .bullet, .number, .todo, .toggle: (2.5, 2.5)
        }
    }

    func paragraph(_ row: NoteRow) -> NSParagraphStyle {
        let block = row.block
        let style = NSMutableParagraphStyle()
        let indent = textIndent(block)
        style.firstLineHeadIndent = indent
        style.headIndent = indent
        style.lineSpacing = (size(block.type) * (isHeading(block.type) ? 0.12 : 0.27)).rounded()
        let space = block.isCode ? (above: 12, below: 10) : space(block.type)
        style.paragraphSpacingBefore = (row.isFirst ? 0 : space.above * scale) + row.roomAbove
        style.paragraphSpacing = space.below * scale + (row.showsEmptyHint ? hintHeight : 0) + row.roomBelow
        // A tab character moves by one level; the next stops are found from this width.
        style.tabStops = []
        style.defaultTabInterval = step
        return style
    }

    func isHeading(_ type: NoteEditorBlockType) -> Bool {
        [.heading1, .heading2, .heading3].contains(type)
    }
}

// MARK: - Attributes
extension NoteStyle {

    /// The attributes of text of `format` in `row`.
    func attributes(_ row: NoteRow, _ format: NoteFormat = .plain) -> [NSAttributedString.Key: Any] {
        let block = row.block
        let run = format.run
        var attributes: [NSAttributedString.Key: Any] = [
            .noteFormat: format,
            .font: font(block.type, run),
            .foregroundColor: color(block, run),
            .paragraphStyle: paragraph(row)
        ]
        if run.strike || (block.type == .todo && block.done) {
            attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
        }
        if run.underline || run.link != nil {
            attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
        }
        if let link = run.link {
            attributes[.link] = link
            attributes[.underlineColor] = NSColor(Theme.Colors.appAccent).withAlphaComponent(0.4)
        }
        if block.type == .page {
            attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
            attributes[.underlineColor] = NSColor.tertiaryLabelColor
        }
        return attributes
    }

    /// The text of `row` with the line feed that ends it.
    func text(_ row: NoteRow) -> NSAttributedString {
        let paragraph = paragraph(row)
        let text = NSMutableAttributedString()
        for run in row.block.runs {
            var attributes = attributes(row, NoteFormat(run))
            attributes[.paragraphStyle] = paragraph
            text.append(NSAttributedString(string: NoteText.stored(run.text), attributes: attributes))
        }
        text.append(NSAttributedString(string: "\n", attributes: attributes(row)))
        return text
    }

    private func color(_ block: NoteEditorBlock, _ run: NoteEditorRun) -> NSColor {
        if let color = run.color { return color.text }
        if run.link != nil { return NSColor(Theme.Colors.appAccent) }
        let isMuted = block.type == .quote || (block.type == .todo && block.done)
        return isMuted ? MacColors.secondaryText : MacColors.text
    }
}
