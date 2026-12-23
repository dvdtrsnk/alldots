import AppKit
import CoreKit
import MacKit

/// A menu item that runs a closure.
final class NoteMenuItem: NSMenuItem {

    // MARK: - Properties
    private let run: @MainActor () -> Void

    // MARK: - Init
    init(
        _ title: String.LocalizationValue,
        symbol: String? = nil,
        image: NSImage? = nil,
        key: String = "",
        modifiers: NSEvent.ModifierFlags = [],
        isOn: Bool = false,
        run: @escaping @MainActor () -> Void
    ) {
        self.run = run
        super.init(title: String(localized: title, bundle: .module), action: #selector(chosen), keyEquivalent: key)
        keyEquivalentModifierMask = modifiers
        target = self
        self.image = image ?? symbol.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: nil) }
        state = isOn ? .on : .off
    }

    @available(*, unavailable)
    required init(coder: NSCoder) {
        run = {}
        super.init(coder: coder)
    }

    // MARK: - Private
    @objc
    @MainActor
    private func chosen() { run() }
}

// MARK: - Block menu
extension NoteEditor {

    /// What can be done with the blocks `ids`: their type, colours, neighbours, order, copies and deletion.
    func blockMenu(_ ids: [String]) -> NSMenu {
        let menu = NSMenu()
        let blocks = state.blocks.filter { ids.contains($0.id) }
        let texts = blocks.filter { $0.type != .page }.map(\.id)
        let all = outline.withChildren(ids)
        let add = { (item: NoteMenuItem) in menu.addItem(item) }
        let moves: NSEvent.ModifierFlags = [.command, .control]
        if !texts.isEmpty {
            menu.addItem(submenu("notes.menu.turnInto", symbol: "arrow.triangle.2.circlepath", typeMenu(texts, blocks)))
            menu.addItem(submenu("notes.format.color", symbol: "paintpalette", colorMenu(texts)))
            menu.addItem(submenu("notes.format.highlight", symbol: "highlighter", highlightMenu(texts)))
            menu.addItem(.separator())
        }
        if blocks.count == 1, let block = blocks.first, block.type == .page {
            add(NoteMenuItem("notes.menu.open", symbol: "arrow.right") { [weak self] in self?.openPage(block) })
            menu.addItem(.separator())
        }
        let (enter, option): (String, NSEvent.ModifierFlags) = (MacShortcut.return, [.command, .option])
        add(NoteMenuItem("notes.menu.addBelow", symbol: "plus", key: enter, modifiers: option) { [weak self] in
            self?.addBlock(above: false)
        })
        let above: NSEvent.ModifierFlags = [.command, .option, .shift]
        add(NoteMenuItem("notes.menu.addAbove", symbol: "plus", key: enter, modifiers: above) { [weak self] in
            self?.addBlock(above: true)
        })
        menu.addItem(.separator())
        let copies = "plus.square.on.square"
        add(NoteMenuItem("notes.menu.duplicate", symbol: copies, key: "d", modifiers: .command) { [weak self] in
            self?.duplicate(all)
        })
        add(NoteMenuItem("notes.menu.copy", symbol: "doc.on.doc") { [weak self] in self?.copyBlocks(all) })
        menu.addItem(.separator())
        let (upward, down) = (MacShortcut.upArrow, MacShortcut.downArrow)
        add(NoteMenuItem("notes.menu.moveUp", symbol: "arrow.up", key: upward, modifiers: moves) { [weak self] in
            self?.moveChosen(upward: true)
        })
        add(NoteMenuItem("notes.menu.moveDown", symbol: "arrow.down", key: down, modifiers: moves) { [weak self] in
            self?.moveChosen(upward: false)
        })
        add(NoteMenuItem("notes.menu.indent", symbol: "increase.indent") { [weak self] in self?.indent(by: 1) })
        add(NoteMenuItem("notes.menu.outdent", symbol: "decrease.indent") { [weak self] in self?.indent(by: -1) })
        menu.addItem(.separator())
        add(NoteMenuItem("notes.menu.delete", symbol: "trash") { [weak self] in self?.delete(all) })
        return menu
    }

    func submenu(_ title: String.LocalizationValue, symbol: String, _ content: NSMenu) -> NSMenuItem {
        let item = NSMenuItem(title: String(localized: title, bundle: .module), action: nil, keyEquivalent: "")
        item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
        item.submenu = content
        return item
    }

    private func typeMenu(_ ids: [String], _ blocks: [NoteEditorBlock]) -> NSMenu {
        let menu = NSMenu()
        let current = Set(blocks.map { NoteBlockKind(type: $0.type, toggle: $0.toggle) })
        let groups = NoteBlockKind.groups(offersSubpages: options.offersSubpages && ids.count == 1)
        for (index, group) in groups.enumerated() {
            if index > 0 { menu.addItem(.separator()) }
            for kind in group.kinds {
                menu.addItem(NoteMenuItem(kind.titleKey, symbol: kind.symbol, isOn: current == [kind]) { [weak self] in
                    self?.setType(kind.type, toggle: kind.toggle, of: ids)
                })
            }
        }
        return menu
    }

    /// Colours the blocks `ids`, or the selected text with nil.
    func colorMenu(_ ids: [String]? = nil) -> NSMenu {
        palette { $0.map(\.text) ?? .labelColor } pick: { [weak self] in self?.setColor($0, of: ids) }
    }

    func highlightMenu(_ ids: [String]? = nil) -> NSMenu {
        palette { $0.map(\.highlight) ?? .clear } pick: { [weak self] in self?.setHighlight($0, of: ids) }
    }

    private func palette(
        _ color: (NoteEditorColor?) -> NSColor,
        pick: @escaping @MainActor (NoteEditorColor?) -> Void
    ) -> NSMenu {
        let menu = NSMenu()
        for choice in [nil] + NoteEditorColor.allCases.map(Optional.some) {
            let swatch = color(choice)
            let image = NSImage(size: NSSize(width: 14, height: 14), flipped: false) { rect in
                let circle = NSBezierPath(ovalIn: rect.insetBy(dx: 1, dy: 1))
                swatch.setFill()
                circle.fill()
                NSColor.separatorColor.setStroke()
                circle.stroke()
                return true
            }
            menu.addItem(NoteMenuItem(choice?.titleKey ?? "notes.color.none", image: image) { pick(choice) })
        }
        return menu
    }
}

// MARK: - Types of the selection
extension NoteEditor {

    /// The menu of types at `place` of the screen, under the format bar.
    func popUpTypes(at place: NSPoint) {
        let ids = touchedBlockIds
        let blocks = state.blocks.filter { ids.contains($0.id) }
        typeMenu(blocks.filter { $0.type != .page }.map(\.id), blocks)
            .popUp(positioning: nil, at: place, in: nil)
    }
}
