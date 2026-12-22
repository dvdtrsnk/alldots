import AppKit

/// Draws the selection behind the selected letters only, so that the markers beside the text and the spaces between
/// blocks stay clear, with a narrow end where the selection takes the end of a block in.
final class NoteLayoutManager: NSLayoutManager {

    /// The width of a selected end of a block.
    private static let lineEnd: CGFloat = 5

    override func fillBackgroundRectArray(
        _ rectArray: UnsafePointer<NSRect>, count rectCount: Int, forCharacterRange charRange: NSRange, color: NSColor
    ) {
        guard let container = textContainers.first, let text = textStorage?.string as NSString? else { return }
        // The rectangles come with the origin the view draws the text at; the glyphs are measured without it.
        let origin = firstTextView?.textContainerOrigin ?? .zero
        color.setFill()
        let glyphs = glyphRange(forCharacterRange: charRange, actualCharacterRange: nil)
        enumerateLineFragments(forGlyphRange: glyphs) { [self] line, _, _, lineGlyphs, _ in
            guard let part = lineGlyphs.intersection(glyphs) else { return }
            let last = characterIndexForGlyph(at: part.upperBound - 1)
            let takesEnd = text.character(at: last) == 10
            let letters = takesEnd ? NSRange(location: part.location, length: part.length - 1) : part
            var rect = NSRect.zero
            if letters.length > 0 {
                rect = boundingRect(forGlyphRange: letters, in: container)
            } else {
                rect.origin.x = line.minX + location(forGlyphAt: part.location).x
            }
            if takesEnd { rect.size.width += Self.lineEnd }
            let stored = textStorage?.attribute(.font, at: last, effectiveRange: nil) as? NSFont
            let font = stored ?? .systemFont(ofSize: 15)
            let baseline = line.minY + location(forGlyphAt: part.location).y
            NSRect(
                x: rect.minX + origin.x,
                y: baseline - font.ascender - 1 + origin.y,
                width: rect.width,
                height: font.ascender - font.descender + 3
            )
            .fill()
        }
    }
}
