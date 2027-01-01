import AppKit
import CoreKit

/// The plus and the grip beside the block under the pointer. The plus adds a block under it, above it with Option; the
/// grip selects the block and opens its menu, and a drag from it moves the block with what is under it, or all
/// selected blocks.
@MainActor
final class NoteBlockHandle {

    /// The width the two buttons take left of a block.
    static let width: CGFloat = 40

    // MARK: - State
    private unowned let editor: NoteEditor
    private lazy var add = NoteHandleButton(
        symbol: "plus",
        identifier: MacNotesIdentifiers.add,
        title: "notes.handle.add",
        pressed: { [weak self] event in self?.addBlock(above: event.modifierFlags.contains(.option)) },
        performed: { [weak self] in self?.addBlock(above: false) }
    )
    private lazy var grip = NoteHandleButton(
        symbol: nil,
        identifier: MacNotesIdentifiers.handle,
        title: "notes.handle.grip",
        pressed: { [weak self] event in self?.gripped(event) },
        performed: { [weak self] in
            guard let self, let block else { return }
            select(block)
            // The menu runs until it closes, for which the one who presses does not wait.
            DispatchQueue.main.async { self.showMenu() }
        }
    )
    /// Whether the menu of the grip is open or a block is being dragged: the handle then stays where it is.
    private var isHeld = false

    // MARK: - Init
    init(editor: NoteEditor) {
        self.editor = editor
    }

    // MARK: - Methods
    /// Puts the buttons beside the row under the pointer.
    func update() {
        guard !isHeld else { return }
        let view = editor.textView
        guard editor.options.gutter > 0, !editor.face.readOnly, let index = view.hoveredRow, index < editor.rows.count
        else {
            add.isHidden = true
            grip.isHidden = true
            return
        }
        if add.superview == nil {
            view.addSubview(add)
            view.addSubview(grip)
        }
        let block = editor.rows.rows[index].block
        let left = view.gutter + CGFloat(block.indent) * editor.style.step - Self.width
        let middle = view.baseline(index) - editor.style.font(block.type).xHeight / 2
        add.frame = NSRect(x: left, y: middle - 11, width: 20, height: 22)
        grip.frame = NSRect(x: left + 20, y: middle - 11, width: 16, height: 22)
        add.isHidden = false
        grip.isHidden = false
    }

    /// Hides the buttons while the person types, until the pointer moves again.
    func rest() {
        guard !isHeld, editor.textView.hoveredRow != nil else { return }
        editor.textView.hoveredRow = nil
        update()
    }

    private var block: NoteEditorBlock? {
        guard let index = editor.textView.hoveredRow, index < editor.rows.count else { return nil }
        return editor.rows.rows[index].block
    }

    private func addBlock(above: Bool) {
        guard let block else { return }
        editor.textView.window?.makeFirstResponder(editor.textView)
        let start = editor.rows.location(of: NoteEditorCaret(blockId: block.id, offset: 0))
        if block.type == .text, block.length == 0, let start {
            editor.blockSelection = nil
            editor.select(NSRange(location: start, length: 0))
        } else {
            editor.insertBlock(besides: block.id, above: above)
        }
        editor.slashMenu.openAtCaret()
    }

    private func gripped(_ event: NSEvent) {
        guard let block, let window = editor.textView.window else { return }
        if event.modifierFlags.contains(.shift), editor.blockSelection != nil {
            window.makeFirstResponder(editor.textView)
            editor.blockSelection?.head = block.id
            return
        }
        select(block)
        isHeld = true
        defer {
            isHeld = false
            update()
        }
        let start = event.locationInWindow
        while let next = window.nextEvent(matching: [.leftMouseDragged, .leftMouseUp]) {
            if next.type == .leftMouseUp { return showMenu() }
            let distance = hypot(next.locationInWindow.x - start.x, next.locationInWindow.y - start.y)
            if distance > 3 { return drag(from: start) }
        }
    }

    /// Selects `block`, unless it is one of several selected ones.
    private func select(_ block: NoteEditorBlock) {
        editor.textView.window?.makeFirstResponder(editor.textView)
        let selected = editor.blockSelection?.indices(in: editor.rows)
        guard let index = editor.rows.index(of: block.id), selected?.contains(index) != true else { return }
        editor.blockSelection = NoteBlockSelection(block.id)
    }

    private func showMenu() {
        let menu = editor.blockMenu(editor.touchedBlockIds)
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: grip.bounds.maxY + 4), in: grip)
    }

    // MARK: - Dragging
    /// Follows the pointer with the chosen blocks. The note can change from elsewhere meanwhile, so the rows are looked
    /// up again with every move and when the blocks are let go of.
    private func drag(from start: NSPoint) {
        let view = editor.textView
        let ids = editor.chosenBlockIds
        guard let (first, last) = rows(of: Set(ids)) else { return }
        let origin = view.convert(start, from: nil)
        let level = editor.rows.rows[first].block.indent
        let ghost = ghost(first...last)
        let offset = NSPoint(x: origin.x - view.gutter + 14, y: origin.y - view.rowRect(first).minY)
        view.addSubview(ghost)
        defer { ghost.removeFromSuperview() }
        NSCursor.closedHand.push()
        defer { NSCursor.pop() }
        var end = origin
        editor.trackDrag { [self] point in
            end = point
            ghost.setFrameOrigin(NSPoint(x: point.x - offset.x + view.gutter, y: point.y - offset.y))
            editor.drop = drop(ids, level: level, from: origin, to: point)
        }
        // Escape ends the drag without a drop. The note can have changed since the pointer moved last.
        let isDropped = editor.drop != nil
        editor.drop = nil
        guard isDropped, let drop = drop(ids, level: level, from: origin, to: end) else { return }
        editor.move(drop.blockIds, before: drop.target, indent: drop.indent)
    }

    /// Where the blocks `ids`, `level` levels deep and gripped at `origin`, go when they are let go of at `point`; nil
    /// when the note has none of them any more.
    func drop(_ ids: [String], level: Int, from origin: NSPoint, to point: NSPoint) -> NoteDrop? {
        let view = editor.textView
        let moving = Set(ids)
        guard let (first, last) = rows(of: moving) else { return nil }
        var target = editor.rows.rows.indices.first { view.rowRect($0).midY > point.y } ?? editor.rows.count
        if (first...(last + 1)).contains(target) { target = first }
        let levels = editor.outline.dropLevels(before: target, moving: moving, folded: editor.closed)
        let wanted = level + Int(((point.x - origin.x) / editor.style.step).rounded())
        return NoteDrop(blockIds: ids, target: target, indent: min(max(wanted, levels.lowerBound), levels.upperBound))
    }

    /// The first and the last row that shows one of `ids`.
    private func rows(of ids: Set<String>) -> (first: Int, last: Int)? {
        let shown = editor.rows.rows.indices.filter { ids.contains(editor.rows.rows[$0].block.id) }
        guard let first = shown.first, let last = shown.last else { return nil }
        return (first, last)
    }

    /// The dragged rows as they look, faded, under the pointer.
    private func ghost(_ indices: ClosedRange<Int>) -> NSView {
        let view = editor.textView
        let top = view.rowRect(indices.lowerBound)
        let area = NSRect(
            x: view.gutter, y: top.minY, width: min(view.bounds.width - view.gutter, 420),
            height: min(view.rowRect(indices.upperBound).maxY - top.minY, 160)
        )
        let image = NSImageView(frame: area)
        let selection = editor.blockSelection
        editor.blockSelection = nil
        if let picture = view.bitmapImageRepForCachingDisplay(in: area) {
            view.cacheDisplay(in: area, to: picture)
            let content = NSImage(size: area.size)
            content.addRepresentation(picture)
            image.image = content
        }
        editor.blockSelection = selection
        image.imageAlignment = .alignTopLeft
        image.alphaValue = 0.55
        return image
    }
}

/// One of the two buttons beside a block.
final class NoteHandleButton: NSView {

    // MARK: - Dependencies
    /// nil draws the six dots of a grip.
    private let symbol: String?
    private let pressed: @MainActor (NSEvent) -> Void
    /// The press of an assistive app, which has no event.
    private let performed: @MainActor () -> Void

    // MARK: - State
    private var isHovering = false {
        didSet { needsDisplay = true }
    }

    // MARK: - Init
    init(
        symbol: String?,
        identifier: String,
        title: String.LocalizationValue,
        pressed: @escaping @MainActor (NSEvent) -> Void,
        performed: @escaping @MainActor () -> Void
    ) {
        self.symbol = symbol
        self.pressed = pressed
        self.performed = performed
        super.init(frame: .zero)
        let title = String(localized: title, bundle: .module)
        toolTip = title
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(title)
        setAccessibilityIdentifier(identifier)
        addTrackingArea(NSTrackingArea(
            rect: .zero,
            options: [.mouseEnteredAndExited, .cursorUpdate, .activeInKeyWindow, .inVisibleRect],
            owner: self
        ))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - NSView
    override var isFlipped: Bool { true }

    override func accessibilityPerformPress() -> Bool {
        performed()
        return true
    }

    override func draw(_ dirtyRect: NSRect) {
        if isHovering {
            NSColor.labelColor.withAlphaComponent(0.08).setFill()
            NSBezierPath(roundedRect: bounds, xRadius: 4, yRadius: 4).fill()
        }
        let configuration = NSImage.SymbolConfiguration(pointSize: 11.5, weight: .medium)
            .applying(.init(hierarchicalColor: tint))
        guard let symbol else { return drawGrip() }
        guard let image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
            .withSymbolConfiguration(configuration) else { return }
        let origin = NSPoint(x: bounds.midX - image.size.width / 2, y: bounds.midY - image.size.height / 2)
        image.draw(
            in: NSRect(origin: origin, size: image.size), from: .zero, operation: .sourceOver, fraction: 1,
            respectFlipped: true, hints: nil
        )
    }

    private var tint: NSColor { isHovering ? .secondaryLabelColor : .tertiaryLabelColor }

    private func drawGrip() {
        tint.setFill()
        for column in [-1.0, 1.0] {
            for row in [-1.0, 0, 1.0] {
                let center = NSPoint(x: bounds.midX + column * 2.2, y: bounds.midY + row * 4.2)
                NSBezierPath(ovalIn: NSRect(x: center.x - 1.2, y: center.y - 1.2, width: 2.4, height: 2.4)).fill()
            }
        }
    }

    override func mouseEntered(with event: NSEvent) { isHovering = true }

    override func mouseExited(with event: NSEvent) { isHovering = false }

    override func cursorUpdate(with event: NSEvent) { NSCursor.pointingHand.set() }

    override func mouseDown(with event: NSEvent) { pressed(event) }
}
