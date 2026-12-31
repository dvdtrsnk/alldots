import AppKit
import CoreKit
import MacKit

/// What a reply of Semp changed, shown in the page itself: its blocks stand on a faint colour, and the removed ones are
/// drawn struck through where they were, without being part of the text.
extension NoteEditor {

    private var removedGap: CGFloat { (4 * style.scale).rounded() }

    /// `shown` with the marks of `review` and the room its removed blocks take.
    func reviewed(_ shown: NoteRows, _ review: NoteEditorReview?) -> NoteRows {
        guard let review else { return shown }
        var result = shown
        let last = shown.rows.last?.block.id
        result.decorate { row in
            row.mark = review.mark(of: row.block.id)
            row.removedAbove = review.ghosts(before: row.block.id).map(\.block)
            row.removedBelow = row.block.id == last ? review.ghosts(before: nil).map(\.block) : []
            row.roomAbove = room(for: row.removedAbove)
            row.roomBelow = room(for: row.removedBelow)
        }
        return result
    }

    /// Scrolls to the first change once the marks of a review appear.
    func revealFirstChange(_ review: NoteEditorReview?) {
        guard let review else {
            hasRevealedChange = false
            return
        }
        guard !hasRevealedChange else { return }
        // Removed blocks with nothing marked before them stand at the end; marks of blocks not read yet are waited for.
        let isAtEnd = review.firstPlace(in: state.blocks) == nil
        guard !isAtEnd || !review.removed.isEmpty else { return }
        hasRevealedChange = true
        // The view takes its new height first.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            guard let self, let index = isAtEnd ? rows.count - 1 : review.firstPlace(in: state.blocks)
                .flatMap({ self.rows.index(of: $0) }), index >= 0 else { return }
            textView.scrollToVisible(textView.rowRect(index).insetBy(dx: 0, dy: -120))
        }
    }

    func drawReview(_ index: Int) {
        let row = rows.rows[index]
        let rect = textView.rowRect(index)
        if let mark = row.mark {
            let area = NSRect(
                x: textView.gutter - 4, y: rect.minY + row.roomAbove,
                width: textView.bounds.width - textView.gutter + 4, height: rect.height - row.roomAbove - row.roomBelow
            )
            fill(area, mark)
        }
        draw(removed: row.removedAbove, top: rect.minY)
        draw(removed: row.removedBelow, top: rect.maxY - row.roomBelow)
    }

    private func fill(_ area: NSRect, _ mark: NoteReviewMark) {
        let color = switch mark {
        case .added: NSColor.systemBlue.withAlphaComponent(0.2)
        case .changed: NSColor.systemGray.withAlphaComponent(0.22)
        case .removed: NSColor.systemRed.withAlphaComponent(0.16)
        }
        color.setFill()
        NSBezierPath(roundedRect: area.insetBy(dx: 0, dy: 1), xRadius: 5, yRadius: 5).fill()
    }

    private func draw(removed blocks: [NoteEditorBlock], top: CGFloat) {
        var lineTop = top
        for block in blocks {
            let height = self.height(ofRemoved: block)
            let left = textView.gutter + style.textIndent(block)
            fill(
                NSRect(
                    x: textView.gutter - 4, y: lineTop,
                    width: textView.bounds.width - textView.gutter + 4, height: height
                ),
                .removed
            )
            // The marker stands left of the text, where the markers of the other rows do.
            let markerLeft = left - marker(ofRemoved: block).size().width
            removedText(block).draw(
                with: NSRect(
                    x: markerLeft, y: lineTop + removedGap,
                    width: textView.bounds.width - markerLeft, height: height - removedGap
                ),
                options: [.usesLineFragmentOrigin]
            )
            lineTop += height
        }
    }

    private func room(for blocks: [NoteEditorBlock]) -> CGFloat {
        blocks.reduce(0) { $0 + height(ofRemoved: $1) }
    }

    private func height(ofRemoved block: NoteEditorBlock) -> CGFloat {
        let width = max(textView.bounds.width - textView.gutter - style.textIndent(block), 100)
        let bounds = removedText(block).boundingRect(
            with: NSSize(width: width, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin]
        )
        return (bounds.height + removedGap * 2).rounded(.up)
    }

    private func marker(ofRemoved block: NoteEditorBlock) -> NSAttributedString {
        let marker = switch block.type {
        case .bullet: "\u{2022}  "
        case .todo: block.done ? "\u{2611}  " : "\u{2610}  "
        case .text, .heading1, .heading2, .heading3, .number, .quote, .page, .toggle: ""
        }
        return NSAttributedString(string: marker, attributes: [
            .font: style.font(block.type), .foregroundColor: MacColors.secondaryText
        ])
    }

    private func removedText(_ block: NoteEditorBlock) -> NSAttributedString {
        let text = NSMutableAttributedString(attributedString: marker(ofRemoved: block))
        text.append(NSAttributedString(string: block.runs.map(\.text).joined(), attributes: [
            .font: style.font(block.type), .foregroundColor: MacColors.secondaryText,
            .strikethroughStyle: NSUnderlineStyle.single.rawValue
        ]))
        return text
    }
}
