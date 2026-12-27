import AppKit
import CoreKit

/// The text of a whole note in one system text view, so that the caret, selections across blocks, dead keys, input
/// methods, spelling and dictation are the system's own. Every block is one paragraph; `NoteEditor` decides what a
/// change of the text means and keeps the text equal to the shared model's blocks. The view is as tall as its content
/// and never scrolls itself. It lays out with `NSLayoutManager`: the page around it needs the exact height of the whole
/// note and the exact place of every block, which TextKit 2 only estimates outside the visible part.
final class NoteTextView: NSTextView {

    // MARK: - Dependencies
    weak var editor: NoteEditor?

    // MARK: - State
    /// The width left of the text for the handle of a block.
    var gutter: CGFloat = 0 {
        didSet { if gutter != oldValue { fitContainer() } }
    }
    /// The row the pointer is over, whose handle shows.
    var hoveredRow: Int?
    private var hoverArea: NSTrackingArea?
    /// Whether what is typed is corrected as the system is set to: not in code, and not in the name typed for the menu.
    var corrects = false {
        didSet {
            guard corrects != oldValue else { return }
            isAutomaticSpellingCorrectionEnabled = corrects && NSSpellChecker.isAutomaticSpellingCorrectionEnabled
            isAutomaticTextReplacementEnabled = corrects && NSSpellChecker.isAutomaticTextReplacementEnabled
            isAutomaticQuoteSubstitutionEnabled = corrects && NSSpellChecker.isAutomaticQuoteSubstitutionEnabled
            isAutomaticDashSubstitutionEnabled = corrects && NSSpellChecker.isAutomaticDashSubstitutionEnabled
        }
    }

    // MARK: - Init
    /// A text view over text storage, layout manager and container of its own.
    static func make() -> NoteTextView {
        let storage = NSTextStorage()
        let layout = NoteLayoutManager()
        let container = NSTextContainer(size: NSSize(width: 100, height: CGFloat.greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        container.widthTracksTextView = false
        layout.addTextContainer(container)
        storage.addLayoutManager(layout)
        let view = NoteTextView(frame: .zero, textContainer: container)
        view.configure()
        return view
    }

    private func configure() {
        isRichText = true
        importsGraphics = false
        allowsUndo = false
        usesFontPanel = false
        usesRuler = false
        usesFindBar = false
        drawsBackground = false
        isVerticallyResizable = false
        isHorizontallyResizable = false
        textContainerInset = .zero
        isAutomaticLinkDetectionEnabled = false
        isAutomaticDataDetectionEnabled = false
        isContinuousSpellCheckingEnabled = true
        writingToolsBehavior = .none
        corrects = true
        linkTextAttributes = [.cursor: NSCursor.pointingHand]
        setAccessibilityIdentifier(MacNotesIdentifiers.editor)
        setAccessibilityLabel(String(localized: "notes.editor.label", bundle: .module))
        registerForDraggedTypes([.noteBlocks, .html, .string])
    }

    // MARK: - Geometry
    override var isFlipped: Bool { true }

    override var textContainerOrigin: NSPoint { NSPoint(x: gutter, y: 0) }

    /// The part of the note a person can read: `visibleRect` goes on under the bars of the page.
    var clearRect: NSRect { visibleRect.intersection(clearBand) }

    /// The page between its bars.
    private var clearBand: NSRect {
        guard let scroll = enclosingScrollView else { return visibleRect }
        var band = scroll.convert(scroll.bounds, to: nil)
        band.origin.y += scroll.contentInsets.bottom
        band.size.height -= scroll.contentInsets.top + scroll.contentInsets.bottom
        return convert(band, from: nil)
    }

    /// The system scrolls once the pointer leaves the scroll view, which goes on under the bars; here it scrolls once
    /// the pointer is over a bar.
    override func autoscroll(with event: NSEvent) -> Bool {
        guard let insets = enclosingScrollView?.contentInsets else { return super.autoscroll(with: event) }
        let place = convert(event.locationInWindow, from: nil).y
        let band = clearBand
        let shift = place < band.minY ? insets.top : place > band.maxY ? -insets.bottom : 0
        let moved = shift == 0 ? nil : NSEvent.mouseEvent(
            with: event.type,
            location: NSPoint(x: event.locationInWindow.x, y: event.locationInWindow.y + shift),
            modifierFlags: event.modifierFlags,
            timestamp: event.timestamp,
            windowNumber: event.windowNumber,
            context: nil,
            eventNumber: event.eventNumber,
            clickCount: event.clickCount,
            pressure: event.pressure
        )
        return super.autoscroll(with: moved ?? event)
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        fitContainer()
        editor?.frameChanged()
    }

    private func fitContainer() {
        let width = max(bounds.width - gutter, 1)
        guard let textContainer, textContainer.size.width != width else { return }
        textContainer.size = NSSize(width: width, height: .greatestFiniteMagnitude)
    }

    /// The height of the whole note when the view is `width` wide.
    func height(forWidth width: CGFloat) -> CGFloat {
        guard let textContainer, let layoutManager, width > gutter else { return 0 }
        if textContainer.size.width != width - gutter {
            textContainer.size = NSSize(width: width - gutter, height: .greatestFiniteMagnitude)
        }
        layoutManager.ensureLayout(for: textContainer)
        guard let editor, !editor.rows.isEmpty else { return 0 }
        return rowRect(editor.rows.count - 1).maxY.rounded(.up)
    }

    // MARK: - Responder
    override func becomeFirstResponder() -> Bool {
        let accepted = super.becomeFirstResponder()
        if accepted { editor?.focusChanged(true) }
        return accepted
    }

    override func resignFirstResponder() -> Bool {
        let accepted = super.resignFirstResponder()
        if accepted { editor?.focusChanged(false) }
        return accepted
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window == nil { editor?.closePanels() }
    }

    // MARK: - Hover
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        hoverArea.map(removeTrackingArea)
        let area = NSTrackingArea(
            rect: .zero,
            options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
            owner: self
        )
        addTrackingArea(area)
        hoverArea = area
    }

    override func mouseMoved(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        editor?.pointerMoved(to: point)
        if editor?.target(at: point).isButton == true {
            NSCursor.pointingHand.set()
        } else {
            super.mouseMoved(with: event)
        }
    }

    override func mouseExited(with event: NSEvent) {
        super.mouseExited(with: event)
        editor?.pointerMoved(to: nil)
    }

    override func cursorUpdate(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        if editor?.target(at: point).isButton == true {
            NSCursor.pointingHand.set()
        } else {
            super.cursorUpdate(with: event)
        }
    }

    // MARK: - Mouse
    override func mouseDown(with event: NSEvent) {
        if editor?.mouseDown(event) == true { return }
        super.mouseDown(with: event)
        editor?.selectionSettled()
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        editor?.contextMenu(super.menu(for: event), for: event)
    }

    override func clicked(onLink link: Any, at charIndex: Int) {
        editor?.openLink(link as? String ?? (link as? URL)?.absoluteString)
    }

    // MARK: - Dragging
    /// Selected text that is dragged is written as copied text is.
    override var writablePasteboardTypes: [NSPasteboard.PasteboardType] { NoteEditor.writtenTypes }

    override func writeSelection(to pboard: NSPasteboard, type: NSPasteboard.PasteboardType) -> Bool {
        editor?.writeSelection(to: pboard, as: type) ?? false
    }

    // MARK: - Changes
    override func shouldChangeText(inRanges ranges: [NSValue], replacementStrings: [String]?) -> Bool {
        editor?.shouldChange(ranges.map(\.rangeValue), to: replacementStrings) != false
            && super.shouldChangeText(inRanges: ranges, replacementStrings: replacementStrings)
    }

    override func didChangeText() {
        super.didChangeText()
        editor?.textChanged()
    }

    /// An input method composes in one block: a selection across blocks is deleted first.
    override func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        if !hasMarkedText(), editor?.prepareInput() == false { return }
        super.setMarkedText(string, selectedRange: selectedRange, replacementRange: replacementRange)
        editor?.compositionChanged()
    }

    override func unmarkText() {
        super.unmarkText()
        editor?.textChanged()
    }

    /// The titles of subpages and code are not spelled.
    override func setSpellingState(_ value: Int, range charRange: NSRange) {
        super.setSpellingState(editor?.isSpelled(charRange) == false ? 0 : value, range: charRange)
    }

    override func setSelectedRanges(
        _ ranges: [NSValue],
        affinity: NSSelectionAffinity,
        stillSelecting stillSelectingFlag: Bool
    ) {
        // The line feed that ends the last block is not a place for the caret.
        let end = max((string as NSString).length - 1, 0)
        let clamped = ranges.map { value -> NSValue in
            var range = value.rangeValue
            // A triple click takes the text of a block and not its end, so that typing over it joins no other block.
            if selectionGranularity == .selectByParagraph, range.length > 0,
               (string as NSString).character(at: min(range.upperBound, end + 1) - 1) == 10 { range.length -= 1 }
            let start = min(range.location, end)
            return NSValue(range: NSRange(location: start, length: min(range.upperBound, end) - start))
        }
        super.setSelectedRanges(clamped, affinity: affinity, stillSelecting: stillSelectingFlag)
        editor?.selectionChanged(isTracking: stillSelectingFlag)
    }

    // MARK: - Keys
    override func keyDown(with event: NSEvent) {
        if !hasMarkedText(), editor?.keyDown(event) == true { return }
        super.keyDown(with: event)
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if window?.firstResponder === self, !hasMarkedText(), editor?.shortcut(event) == true { return true }
        return super.performKeyEquivalent(with: event)
    }

    override func doCommand(by selector: Selector) {
        if editor?.command(selector) == true { return }
        super.doCommand(by: selector)
        editor?.commandDone(selector)
    }

    // MARK: - Drawing
    override func draw(_ dirtyRect: NSRect) {
        editor?.drawDecorations(in: dirtyRect)
        super.draw(dirtyRect)
    }

    // MARK: - Accessibility
    override func accessibilityChildren() -> [Any]? {
        (super.accessibilityChildren() ?? []) + (editor?.accessibilityMarkers() ?? [])
    }
}

// MARK: - Edit menu
extension NoteTextView {

    @objc
    func undo(_ sender: Any?) { editor?.undo() }

    @objc
    func redo(_ sender: Any?) { editor?.redo() }

    override func copy(_ sender: Any?) { editor?.copySelection() }

    override func cut(_ sender: Any?) { editor?.cutSelection() }

    override func paste(_ sender: Any?) { editor?.paste(from: .general) }

    override func pasteAsPlainText(_ sender: Any?) { editor?.paste(from: .general, isPlain: true) }

    override func pasteAsRichText(_ sender: Any?) { editor?.paste(from: .general) }

    override func selectAll(_ sender: Any?) { editor?.selectMore() }

    override func validateUserInterfaceItem(_ item: any NSValidatedUserInterfaceItem) -> Bool {
        guard let editor else { return super.validateUserInterfaceItem(item) }
        switch item.action {
        case #selector(undo(_:)): return editor.canUndo
        case #selector(redo(_:)): return editor.canRedo
        case #selector(copy(_:)): return editor.hasSelection
        case #selector(cut(_:)): return isEditable && editor.hasSelection
        case #selector(paste(_:)), #selector(pasteAsPlainText(_:)), #selector(pasteAsRichText(_:)):
            return isEditable && NSPasteboard.general.availableType(from: [.noteBlocks, .html, .string]) != nil
        case #selector(selectAll(_:)): return true
        default: return super.validateUserInterfaceItem(item)
        }
    }

    override func validateMenuItem(_ item: NSMenuItem) -> Bool { validateUserInterfaceItem(item) }

    /// Dropped text goes through the same reading as pasted text.
    override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
        editor?.drop(sender) ?? false
    }
}

// MARK: - Rows
extension NoteTextView {

    /// The whole width of the row at `index` with the spaces above and below its text.
    func rowRect(_ index: Int) -> NSRect {
        guard let editor, let layoutManager, index < editor.rows.count else { return .zero }
        let range = editor.rows.fullRange(index)
        let first = lineRect(at: range.location, in: layoutManager)
        let last = lineRect(at: range.upperBound - 1, in: layoutManager)
        return NSRect(x: 0, y: first.minY, width: bounds.width, height: last.maxY - first.minY)
    }

    /// The row whose height `y` is in, the nearest one above or below the text.
    func rowIndex(atY height: CGFloat) -> Int? {
        guard let editor, let layoutManager, let textContainer, !editor.rows.isEmpty else { return nil }
        let glyph = layoutManager.glyphIndex(for: NSPoint(x: 0, y: max(height, 0)), in: textContainer)
        return editor.rows.index(at: layoutManager.characterIndexForGlyph(at: glyph))
    }

    /// The rows drawn in `rect`.
    func rowIndices(in rect: NSRect) -> ClosedRange<Int>? {
        guard let first = rowIndex(atY: rect.minY), let last = rowIndex(atY: rect.maxY) else { return nil }
        return first...max(first, last)
    }

    /// The baseline of the first line of the row at `index`.
    func baseline(_ index: Int) -> CGFloat {
        guard let editor, let layoutManager else { return 0 }
        let glyph = layoutManager.glyphIndexForCharacter(at: editor.rows.starts[index])
        let line = layoutManager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
        let row = editor.rows.rows[index]
        if row.length == 0 {
            // A line feed alone is placed at the bottom of its line, not on the baseline of its font.
            let font = editor.style.font(row.block.type)
            return line.minY + editor.style.paragraph(row).paragraphSpacingBefore
                + layoutManager.defaultBaselineOffset(for: font)
        }
        return line.minY + layoutManager.location(forGlyphAt: glyph).y
    }

    /// Where the caret at the text position `location` is, in the view's coordinates.
    func caretRect(at location: Int) -> NSRect {
        guard let editor, let layoutManager, let textContainer else { return .zero }
        let safe = min(location, max(editor.rows.length - 1, 0))
        let glyphs = layoutManager.glyphRange(
            forCharacterRange: NSRange(location: safe, length: 0), actualCharacterRange: nil
        )
        let rect = layoutManager.boundingRect(forGlyphRange: glyphs, in: textContainer)
        return rect.offsetBy(dx: textContainerOrigin.x, dy: textContainerOrigin.y)
    }

    /// The text position nearest to `point`.
    func location(at point: NSPoint) -> Int {
        characterIndexForInsertion(at: point)
    }

    private func lineRect(at location: Int, in layoutManager: NSLayoutManager) -> NSRect {
        layoutManager.lineFragmentRect(
            forGlyphAt: layoutManager.glyphIndexForCharacter(at: location), effectiveRange: nil
        )
    }
}
