import AppKit

/// Draws the selection behind the selected letters only, so that the markers beside the text and the spaces between
/// blocks stay clear, with a narrow end where the selection takes the end of a block in.
final class NoteLayoutManager: NSLayoutManager {

    /// The width of a selected end of a block.
    private static let lineEnd: CGFloat = 5

    /// The part of a line that is in some range of the text: its letters, whether the line feed that ends the block is
    /// in it too, and the baseline and the font it stands on.
    struct Part {

        let letters: NSRect
        let takesEnd: Bool
        let baseline: CGFloat
        let font: NSFont
    }

    override func fillBackgroundRectArray(
        _ rectArray: UnsafePointer<NSRect>, count rectCount: Int, forCharacterRange charRange: NSRange, color: NSColor
    ) {
        // The rectangles come with the origin the view draws the text at; the glyphs are measured without it.
        let origin = firstTextView?.textContainerOrigin ?? .zero
        color.setFill()
        for part in parts(of: charRange) {
            NSRect(
                x: part.letters.minX + origin.x,
                y: part.baseline - part.font.ascender - 1 + origin.y,
                width: part.letters.width + (part.takesEnd ? Self.lineEnd : 0),
                height: part.font.ascender - part.font.descender + 3
            )
            .fill()
        }
    }

    func parts(of range: NSRange) -> [Part] {
        guard let container = textContainers.first, let storage = textStorage, range.length > 0 else { return [] }
        let text = storage.string as NSString
        let glyphs = glyphRange(forCharacterRange: range, actualCharacterRange: nil)
        var parts: [Part] = []
        enumerateLineFragments(forGlyphRange: glyphs) { [self] line, _, _, lineGlyphs, _ in
            guard let part = lineGlyphs.intersection(glyphs) else { return }
            let last = characterIndexForGlyph(at: part.upperBound - 1)
            let end = text.substring(with: NSRange(location: last, length: 1))
            let isBreak = end == "\n" || end == NoteText.softBreak
            let letters = isBreak ? NSRange(location: part.location, length: part.length - 1) : part
            var rect = NSRect(x: line.minX + location(forGlyphAt: part.location).x, y: line.minY, width: 0, height: 0)
            if letters.length > 0 { rect = boundingRect(forGlyphRange: letters, in: container) }
            let font = storage.attribute(.font, at: last, effectiveRange: nil) as? NSFont
            parts.append(Part(
                letters: rect,
                takesEnd: isBreak,
                baseline: line.minY + location(forGlyphAt: part.location).y,
                font: font ?? .systemFont(ofSize: 15)
            ))
        }
        return parts
    }
}
