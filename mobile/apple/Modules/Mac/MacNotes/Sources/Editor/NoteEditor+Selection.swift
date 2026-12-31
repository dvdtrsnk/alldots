import AppKit
import CoreKit

// MARK: - Selection
extension NoteEditor {

    /// The two ends of the selected text.
    var selectedCarets: (start: NoteEditorCaret, end: NoteEditorCaret)? {
        guard !rows.isEmpty else { return nil }
        let range = textView.selectedRange()
        return (rows.caret(at: range.location), rows.caret(at: range.upperBound))
    }

    /// Puts the selection back on the text it was on in the rows `old`.
    func restore(_ selection: (start: NoteEditorCaret, end: NoteEditorCaret)?, from old: [NoteRow]) {
        guard let selection else { return select(NSRange(location: 0, length: 0)) }
        let start = location(of: selection.start, from: old)
        let end = location(of: selection.end, from: old)
        select(NSRange(location: min(start, end), length: abs(end - start)))
    }

    private func location(of caret: NoteEditorCaret, from old: [NoteRow]) -> Int {
        guard let before = old.first(where: { $0.block.id == caret.blockId }),
              let index = rows.index(of: caret.blockId) else {
            let place = old.firstIndex { $0.block.id == caret.blockId } ?? 0
            return rows.starts[min(place, max(rows.count - 1, 0))]
        }
        let offset = NoteText.map(caret.offset, from: before.block.text, to: rows.rows[index].block.text)
        return rows.starts[index] + offset
    }

    func select(_ range: NSRange) {
        if textView.selectedRange() != range { textView.setSelectedRange(range) }
        updateTypingAttributes()
    }

    /// Puts the caret where the shared model asks for it.
    func place(_ caret: NoteEditorCaret) {
        guard let location = rows.location(of: caret) else { return }
        blockSelection = nil
        select(NSRange(location: location, length: 0))
        revealCaret()
    }

    /// Scrolls the page so that the caret shows, once the view has the height of its new content.
    func revealCaret() {
        revealsCaret = true
        DispatchQueue.main.async { [weak self] in self?.revealIfNeeded() }
    }

    func frameChanged() {
        if revealsCaret { revealIfNeeded() }
        handle.update()
        formatBar.update()
        slashMenu.reposition()
        // The room of a removed block depends on the width; the rows are not changed during a layout pass.
        if state.review != nil { DispatchQueue.main.async { [weak self] in self?.showAgain() } }
    }

    private func revealIfNeeded() {
        guard revealsCaret, isFocused else { return }
        let location = textView.selectedRange().upperBound
        let rect = textView.caretRect(at: location).insetBy(dx: 0, dy: -12)
        // The view grows in the next layout pass; until then the caret is outside of it.
        guard rect.maxY <= textView.bounds.maxY + 14 else { return }
        revealsCaret = false
        textView.scrollToVisible(NSRect(x: rect.minX, y: rect.minY, width: 2, height: rect.height))
    }

    /// The panels beside the text go when the person turns to another window, and the bar comes back with this one.
    func windowChanged(_ window: NSWindow?) {
        guard isFocused, let window, window === textView.window else { return }
        if !window.isKeyWindow { slashMenu.close() }
        formatBar.update()
    }

    /// Closes everything that floats beside the text, as the note leaves its window.
    func closePanels() {
        slashMenu.close()
        formatBar.hide()
        linkEditor.close()
        NSSpellChecker.shared.dismissCorrectionIndicator(for: textView)
    }

    func focusChanged(_ isFocused: Bool) {
        // Nothing is sent during a composition of an input method, so it ends with the caret.
        if !isFocused, textView.hasMarkedText() { textView.unmarkText() }
        self.isFocused = isFocused
        if !isFocused {
            blockSelection = nil
            slashMenu.close()
            NSSpellChecker.shared.dismissCorrectionIndicator(for: textView)
            send(.flush)
        } else {
            keepCaretOffSubpages()
        }
        formatBar.update()
        textView.needsDisplay = true
        options.onFocus(isFocused)
    }
}
