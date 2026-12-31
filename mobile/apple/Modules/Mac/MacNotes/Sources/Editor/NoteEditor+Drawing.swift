import AppKit
import CoreKit
import DesignSystem
import MacKit

/// Where dragged blocks would go: before the row `target`, `indent` levels deep.
struct NoteDrop: Equatable {

    let blockIds: [String]
    let target: Int
    let indent: Int
}

// MARK: - Decorations
extension NoteEditor {

    private var accent: NSColor { NSColor(Theme.Colors.appAccent) }

    /// Draws everything of a note that is not text behind the text: the markers of the blocks, the colours behind
    /// stretches of text, selected blocks, placeholders and the line where dragged blocks would go.
    func drawDecorations(in rect: NSRect) {
        guard !rows.isEmpty, let visible = textView.rowIndices(in: rect) else { return }
        let selected = blockSelection?.indices(in: rows)
        if let selected { drawSelection(selected) }
        for index in visible {
            drawReview(index)
            drawBackgrounds(index)
            drawMarker(index)
            drawPlaceholder(index)
            if rows.rows[index].showsEmptyHint, !state.readOnly { drawEmptyHint(index) }
        }
        if let drop { drawDrop(drop) }
    }

    private func drawSelection(_ indices: ClosedRange<Int>) {
        let top = textView.rowRect(indices.lowerBound)
        let bottom = textView.rowRect(indices.upperBound)
        let left = textView.gutter - 4
        let rect = NSRect(x: left, y: top.minY, width: textView.bounds.width - left, height: bottom.maxY - top.minY)
        NSColor.selectedTextBackgroundColor.withAlphaComponent(0.55).setFill()
        NSBezierPath(roundedRect: rect, xRadius: 4, yRadius: 4).fill()
    }

    /// The left edge of the place in front of the text of a block.
    private func markerX(_ block: NoteEditorBlock) -> CGFloat {
        textView.gutter + CGFloat(block.indent) * style.step
    }

    private func drawMarker(_ index: Int) {
        let row = rows.rows[index]
        let block = row.block
        let baseline = textView.baseline(index)
        let width = style.markerWidth(block)
        let left = markerX(block)
        // The middle of the small letters of the first line.
        let middle = baseline - style.font(block.type).xHeight / 2
        if row.folds {
            let isOpen = !isFolded(block.id)
            draw(symbol: isOpen ? "chevron.down" : "chevron.right", size: 10.5, weight: .bold,
                 center: NSPoint(x: left + width / 2 - 3 * style.scale, y: middle))
            return
        }
        switch block.type {
        case .todo: drawBox(isDone: block.done, center: NSPoint(x: left + width / 2 - 3 * style.scale, y: middle))
        case .page:
            draw(symbol: "doc.text", size: 14, weight: .regular,
                 center: NSPoint(x: left + width / 2 - 3 * style.scale, y: baseline - style.font(.text).capHeight / 2))
        case .quote: drawQuoteBar(index, left: left)
        case .bullet, .number, .text, .heading1, .heading2, .heading3, .toggle:
            drawListMarker(block, left: left, width: width, baseline: baseline, middle: middle)
        }
    }

    private func drawListMarker(
        _ block: NoteEditorBlock, left: CGFloat, width: CGFloat, baseline: CGFloat, middle: CGFloat
    ) {
        switch block.marker {
        case .bullet(let level):
            let size = (level == 2 ? 5 : 5.5) * style.scale
            let center = left + width / 2 - 3 * style.scale
            let rect = NSRect(x: center - size / 2, y: middle - size / 2, width: size, height: size)
            MacColors.text.set()
            switch level {
            case 0: NSBezierPath(ovalIn: rect).fill()
            case 1:
                let ring = NSBezierPath(ovalIn: rect.insetBy(dx: 0.5, dy: 0.5))
                ring.lineWidth = 1.1 * style.scale
                ring.stroke()
            default: rect.fill()
            }
        case .number(let label):
            let text = NSAttributedString(
                string: label, attributes: [.font: style.markerFont, .foregroundColor: MacColors.text]
            )
            let size = text.size()
            text.draw(with: NSRect(x: left + width - size.width - 7 * style.scale, y: baseline, width: 0, height: 0))
        case nil: break
        }
    }

    private func drawBox(isDone: Bool, center: NSPoint) {
        let size = 14.5 * style.scale
        let rect = NSRect(x: center.x - size / 2, y: center.y - size / 2, width: size, height: size)
        let box = NSBezierPath(roundedRect: rect.insetBy(dx: 0.6, dy: 0.6), xRadius: 3.5, yRadius: 3.5)
        guard isDone else {
            NSColor.secondaryLabelColor.setStroke()
            box.lineWidth = 1.2 * style.scale
            box.stroke()
            return
        }
        accent.setFill()
        box.fill()
        let check = NSBezierPath()
        check.move(to: NSPoint(x: rect.minX + size * 0.26, y: rect.minY + size * 0.52))
        check.line(to: NSPoint(x: rect.minX + size * 0.43, y: rect.minY + size * 0.69))
        check.line(to: NSPoint(x: rect.minX + size * 0.75, y: rect.minY + size * 0.33))
        check.lineWidth = 1.7 * style.scale
        check.lineCapStyle = .round
        check.lineJoinStyle = .round
        NSColor.white.setStroke()
        check.stroke()
    }

    private func drawQuoteBar(_ index: Int, left: CGFloat) {
        let rect = textView.rowRect(index)
        let font = style.font(.quote)
        let top = textView.baseline(index) - font.ascender
        let bottom = rect.maxY - 4 * style.scale
        NSColor.secondaryLabelColor.withAlphaComponent(0.45).setFill()
        NSBezierPath(
            roundedRect: NSRect(x: left + 1, y: top, width: 3, height: max(bottom - top, 0)), xRadius: 1.5, yRadius: 1.5
        ).fill()
    }

    private func draw(symbol: String, size: CGFloat, weight: NSFont.Weight, center: NSPoint) {
        let configuration = NSImage.SymbolConfiguration(pointSize: size * style.scale, weight: weight)
            .applying(.init(hierarchicalColor: .secondaryLabelColor))
        guard let image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
            .withSymbolConfiguration(configuration) else { return }
        let rect = NSRect(
            x: center.x - image.size.width / 2, y: center.y - image.size.height / 2,
            width: image.size.width, height: image.size.height
        )
        image.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    }

    /// The colours behind highlighted text and code, as high as the letters and not as the line; a block that is all
    /// code stands on a panel.
    private func drawBackgrounds(_ index: Int) {
        guard let storage = textView.textStorage,
              let layout = textView.layoutManager as? NoteLayoutManager else { return }
        let block = rows.rows[index].block
        guard block.runs.contains(where: { $0.code || $0.highlight != nil }) else { return }
        let codeColor = NSColor.labelColor.withAlphaComponent(0.06)
        let isPanel = block.isCode
        if isPanel { drawPanel(index, codeColor) }
        storage.enumerateAttribute(.noteFormat, in: rows.textRange(index)) { value, range, _ in
            guard let run = (value as? NoteFormat)?.run, run.highlight != nil || (run.code && !isPanel) else { return }
            (run.highlight?.highlight ?? codeColor).setFill()
            let padding: CGFloat = run.code ? 2 : 1
            for part in layout.parts(of: range) where part.letters.width > 0 {
                let area = NSRect(
                    x: part.letters.minX + textView.gutter - padding,
                    y: part.baseline - part.font.ascender - 0.5,
                    width: part.letters.width + padding * 2,
                    height: part.font.ascender - part.font.descender + 1
                )
                NSBezierPath(roundedRect: area, xRadius: 3, yRadius: 3).fill()
            }
        }
    }

    private func drawPanel(_ index: Int, _ color: NSColor) {
        let block = rows.rows[index].block
        let rect = textView.rowRect(index)
        let left = textView.gutter + style.textIndent(block) - style.panelInset
        let top = textView.baseline(index) - style.font(.text).ascender - 6 * style.scale
        color.setFill()
        NSBezierPath(
            roundedRect: NSRect(x: left, y: top, width: textView.bounds.width - left, height: rect.maxY - top - 2),
            xRadius: 6, yRadius: 6
        )
        .fill()
    }

    // MARK: - Placeholders
    private func drawPlaceholder(_ index: Int) {
        let block = rows.rows[index].block
        // A subpage without a title is named so; the other words ask for typing.
        guard block.length == 0, !textView.hasMarkedText(), !state.readOnly || block.type == .page,
              let text = placeholder(index) else { return }
        let string = NSAttributedString(string: text, attributes: [
            .font: style.font(block.type), .foregroundColor: NSColor.placeholderTextColor
        ])
        string.draw(with: NSRect(
            x: textView.gutter + style.textIndent(block), y: textView.baseline(index), width: 0, height: 0
        ))
    }

    /// What an empty block shows: the note's own words when it is the only block, the hint of the menu where the caret
    /// is, and the name of its type otherwise.
    private func placeholder(_ index: Int) -> String? {
        let block = rows.rows[index].block
        let hasCaret = isFocused && blockSelection == nil && rows.index(at: textView.selectedRange().location) == index
        switch block.type {
        case .page: return String(localized: "notes.page.untitled", bundle: .module)
        case .text where state.blocks.count == 1 && !hasCaret:
            return options.placeholder ?? String(localized: "notes.placeholder.empty", bundle: .module)
        case .text where hasCaret && typingFormat.run.code:
            return String(localized: "notes.style.code", bundle: .module)
        case .text: return hasCaret ? String(localized: "notes.placeholder.text", bundle: .module) : nil
        case .heading1, .heading2, .heading3, .bullet, .number, .todo, .toggle, .quote:
            return NoteBlockKind(type: block.type, toggle: block.toggle).title
        }
    }

    private func drawEmptyHint(_ index: Int) {
        let rect = textView.rowRect(index)
        let string = NSAttributedString(string: String(localized: "notes.toggle.empty", bundle: .module), attributes: [
            .font: style.hintFont, .foregroundColor: NSColor.tertiaryLabelColor
        ])
        let size = string.size()
        string.draw(at: NSPoint(
            x: textView.gutter + style.textIndent(rows.rows[index].block),
            y: rect.maxY - style.hintHeight + (style.hintHeight - size.height) / 2 - 2
        ))
    }

    // MARK: - Drop
    private func drawDrop(_ drop: NoteDrop) {
        let top = drop.target < rows.count
            ? textView.rowRect(drop.target).minY
            : textView.rowRect(rows.count - 1).maxY
        let left = textView.gutter + CGFloat(drop.indent) * style.step
        accent.setFill()
        let line = NSRect(
            x: left, y: min(max(top - 1.5, 0), textView.bounds.maxY - 3), width: textView.bounds.width - left, height: 3
        )
        NSBezierPath(roundedRect: line, xRadius: 1.5, yRadius: 1.5).fill()
    }
}
