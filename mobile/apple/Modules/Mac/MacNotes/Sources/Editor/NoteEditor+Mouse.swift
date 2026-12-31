import AppKit
import CoreKit
import MacKit

/// What is under the pointer in a note.
enum NoteTarget: Equatable {

    case text
    /// The box of a to-do, the arrow of a toggle, a subpage or the line of an empty toggle, by the row.
    case box(Int)
    case arrow(Int)
    case page(Int)
    case hint(Int)
    /// The space left of the text, where a drag selects blocks.
    case margin(Int)
    case below

    var isButton: Bool {
        switch self {
        case .box, .arrow, .page, .hint: true
        case .text, .margin, .below: false
        }
    }
}

// MARK: - Pointer
extension NoteEditor {

    func target(at point: NSPoint) -> NoteTarget {
        guard let index = textView.rowIndex(atY: point.y) else { return .below }
        let row = rows.rows[index]
        let rect = textView.rowRect(index)
        if point.y > rect.maxY { return .below }
        let left = point.x - textView.gutter
        if row.showsEmptyHint, point.y > rect.maxY - style.hintHeight, left > style.textIndent(row.block) {
            return .hint(index)
        }
        if row.block.type == .page, left > CGFloat(row.block.indent) * style.step { return .page(index) }
        let marker = (CGFloat(row.block.indent) * style.step - 2)..<style.textIndent(row.block)
        let isOnFirstLine = point.y < textView.baseline(index) + 8 * style.scale
        if marker.contains(left), isOnFirstLine {
            if row.folds { return .arrow(index) }
            if row.block.type == .todo { return .box(index) }
        }
        return left < CGFloat(row.block.indent) * style.step ? .margin(index) : .text
    }

    func pointerMoved(to point: NSPoint?) {
        let row = point.flatMap { textView.rowIndex(atY: $0.y) }
        if row != textView.hoveredRow {
            textView.hoveredRow = row
            handle.update()
        }
    }

    /// `true` when the click was not one into text.
    func mouseDown(_ event: NSEvent) -> Bool {
        slashMenu.close()
        column = nil
        let point = textView.convert(event.locationInWindow, from: nil)
        let target = target(at: point)
        // A tick or a fold in a note that is only read puts no caret into it.
        if !target.isButton || isFocused { textView.window?.makeFirstResponder(textView) }
        if event.modifierFlags.contains(.shift), blockSelection != nil, let index = textView.rowIndex(atY: point.y) {
            blockSelection?.head = rows.rows[index].block.id
            return true
        }
        switch target {
        case .box, .hint, .below:
            // Each of these changes the note.
            if state.readOnly { return true }
        case .text, .arrow, .page, .margin: break
        }
        switch target {
        case .text:
            blockSelection = nil
            return false
        case .box(let index): send(.blocks(.toggleDone(blockId: rows.rows[index].block.id)))
        case .arrow(let index): toggleFold(rows.rows[index].block.id)
        case .page(let index): follow(event, page: index)
        case .hint(let index): send(.typing(.addChild(blockId: rows.rows[index].block.id)))
        case .margin(let index): selectBlocks(from: rows.rows[index].block.id)
        case .below:
            blockSelection = nil
            send(.tapBelow)
        }
        return true
    }

    /// A click opens the subpage where its modifier keys say; a drag from it selects blocks.
    private func follow(_ event: NSEvent, page index: Int) {
        let block = rows.rows[index].block
        let start = event.locationInWindow
        while let next = textView.window?.nextEvent(matching: [.leftMouseDragged, .leftMouseUp]) {
            let distance = hypot(next.locationInWindow.x - start.x, next.locationInWindow.y - start.y)
            if next.type == .leftMouseUp { return openPage(block) }
            if distance > 4 { return selectBlocks(from: block.id) }
        }
    }

    /// Follows the pointer until the button is let go and selects the rows between where it started and where it is.
    private func selectBlocks(from anchor: String) {
        blockSelection = nil
        var moved = false
        trackDrag { [self] point in
            guard let row = textView.rowIndex(atY: point.y) else { return }
            moved = true
            blockSelection = NoteBlockSelection(anchor, to: rows.rows[row].block.id)
        }
        // A click beside the text goes into the block next to it.
        if !moved, let index = rows.index(of: anchor), rows.rows[index].block.type != .page {
            select(NSRange(location: rows.starts[index], length: 0))
        }
    }

    /// Calls `move` with the place of the pointer, in the view, until the button is let go; the page scrolls under a
    /// pointer that leaves it.
    func trackDrag(_ move: @escaping (NSPoint) -> Void) {
        guard let window = textView.window else { return }
        NSEvent.startPeriodicEvents(afterDelay: 0.1, withPeriod: 0.04)
        defer { NSEvent.stopPeriodicEvents() }
        var last: NSEvent?
        let events: NSEvent.EventTypeMask = [.leftMouseDragged, .leftMouseUp, .periodic, .keyDown]
        while let event = window.nextEvent(matching: events) {
            switch event.type {
            case .leftMouseUp: return
            case .leftMouseDragged:
                last = event
                move(textView.convert(event.locationInWindow, from: nil))
            case .periodic:
                guard let last, textView.autoscroll(with: last) else { continue }
                move(textView.convert(last.locationInWindow, from: nil))
            case .keyDown where event.keyCode == Key.escape:
                drop = nil
                return
            default: break
            }
        }
    }

    /// The pointer let go of a selection of text, or the click placed the caret.
    func selectionSettled() {
        updateTypingAttributes()
        formatBar.update()
    }

    func selectionChanged(isTracking: Bool) {
        guard !isRendering else { return }
        if !isTracking { updateTypingAttributes() }
        slashMenu.selectionChanged()
        formatBar.update(isTracking: isTracking)
        if rows.rows.contains(where: { $0.length == 0 }) { textView.needsDisplay = true }
    }
}

// MARK: - Links
extension NoteEditor {

    /// Opens a link of the note: an item or a page of Alldots in the app, a web or a mail address with the system.
    func openLink(_ address: String?) {
        guard let address, let url = URL(string: address) else { return }
        if let destination = NoteLink.destination(url, in: options.spaceId) {
            navigator.visit(destination)
        } else if url.isOpenable {
            openURL(url)
        }
    }
}

// MARK: - Context menu
extension NoteEditor {

    /// The system's menu of the text without what a note has no use for, and the edits of the block under the pointer.
    func contextMenu(_ system: NSMenu?, for event: NSEvent) -> NSMenu? {
        let point = textView.convert(event.locationInWindow, from: nil)
        guard let index = textView.rowIndex(atY: point.y) else { return system }
        let block = rows.rows[index].block
        let menu = NSMenu()
        if state.readOnly { return readingMenu(system, at: textView.selectedRange().location) }
        if blockSelection != nil || block.type == .page {
            let isChosen = blockSelection.flatMap { $0.indices(in: rows) }?.contains(index) == true
            if !isChosen { blockSelection = NoteBlockSelection(block.id) }
            return blockMenu(touchedBlockIds)
        }
        var selection = textView.selectedRange()
        if selection.length == 1, rows.starts.contains(selection.upperBound) {
            // The system takes the end of a block for a word when the click is beside its text.
            selection = NSRange(location: min(selection.location, rows.textRange(index).upperBound), length: 0)
            select(selection)
        }
        if let link = selection.length > 0 ? selectedFormat.link : format(at: selection.location).run.link {
            menu.addItem(NoteMenuItem("notes.link.open", symbol: "arrow.up.right") { [weak self] in
                self?.openLink(link)
            })
            menu.addItem(NoteMenuItem("notes.link.edit", symbol: "pencil") { [weak self] in self?.linkEditor.open() })
            menu.addItem(NoteMenuItem("notes.link.copy", symbol: "link") {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(link, forType: .string)
            })
            menu.addItem(.separator())
        }
        // The system's items for a link come first; a note has its own.
        let links = system?.items.lastIndex { $0.action.map(NSStringFromSelector)?.contains("Link") == true }
        for item in (system?.items ?? []).dropFirst(links.map { $0 + 1 } ?? 0) where Self.isUseful(item) {
            system?.removeItem(item)
            if item.isSeparatorItem, menu.items.last?.isSeparatorItem != false { continue }
            menu.addItem(item)
        }
        if menu.items.last?.isSeparatorItem == false { menu.addItem(.separator()) }
        if selection.length > 0 {
            menu.addItem(submenu("notes.format.color", symbol: "paintpalette", colorMenu()))
            menu.addItem(submenu("notes.format.highlight", symbol: "highlighter", highlightMenu()))
            menu.addItem(NoteMenuItem("notes.format.clear", symbol: "eraser") { [weak self] in self?.clearFormat() })
        }
        menu.addItem(submenu("notes.menu.block", symbol: "paragraphsign", blockMenu(touchedBlockIds)))
        return menu
    }

    /// The menu of a note that is only read: opening and copying a link, and the system's copy and look up.
    private func readingMenu(_ system: NSMenu?, at location: Int) -> NSMenu? {
        let menu = NSMenu()
        if let link = textView.selectedRange().length > 0 ? selectedFormat.link : format(at: location).run.link {
            menu.addItem(NoteMenuItem("notes.link.open", symbol: "arrow.up.right") { [weak self] in
                self?.openLink(link)
            })
            menu.addItem(NoteMenuItem("notes.link.copy", symbol: "link") {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(link, forType: .string)
            })
            menu.addItem(.separator())
        }
        for item in (system?.items ?? []) where Self.isUseful(item) {
            system?.removeItem(item)
            menu.addItem(item)
        }
        return menu
    }

    /// Fonts, text layout and the substitutions belong to documents of their own, and a note has no attachments.
    private static func isUseful(_ item: NSMenuItem) -> Bool {
        if item.action.map(NSStringFromSelector)?.contains("QuickLook") == true { return false }
        guard let submenu = item.submenu else { return true }
        let foreign: [Selector] = [
            #selector(NSFontManager.orderFrontFontPanel(_:)), #selector(NSText.underline(_:)),
            #selector(NSTextView.toggleAutomaticQuoteSubstitution(_:)),
            #selector(NSTextView.changeLayoutOrientation(_:))
        ]
        return !submenu.items.contains { item in item.action.map(foreign.contains) ?? false }
    }
}
