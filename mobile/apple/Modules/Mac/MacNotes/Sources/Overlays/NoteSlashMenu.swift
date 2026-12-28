import AppKit
import Combine
import CoreKit
import MacKit
import SwiftUI

/// The menu that `/` opens in the text: every type a block can take and what can be done with it, narrowed by what is
/// typed on. The text keeps the keyboard; the menu takes only the arrows, Return, Tab and Escape.
@MainActor
final class NoteSlashMenu: ObservableObject {

    // MARK: - Entries
    enum Entry: Hashable {

        case kind(NoteBlockKind)
        /// A block that is all code.
        case code
        case duplicate
        case delete
    }

    struct Section: Identifiable {

        let title: String
        let entries: [Entry]
        var id: String { title }
    }

    // MARK: - Published Properties
    @Published private(set) var sections: [Section] = []
    @Published private(set) var selected = 0

    // MARK: - State
    /// Where the pointer was when a key last chose the row. The menu opens and scrolls under a pointer at rest, which
    /// chooses nothing until it moves.
    private var restingPointer = NSPoint.zero
    private unowned let editor: NoteEditor
    /// Made when it shows and let go when it hides: its view holds this object.
    private var panel: NoteFloatingPanel?
    /// Where the typed name starts, and how much in front of it opened the menu: 1 for the slash, 0 for the plus.
    private var opening: (start: NoteEditorCaret, lead: Int)? {
        // The bubble of a correction would cover the menu and take its Escape.
        didSet { editor.updateCorrecting() }
    }

    var isOpen: Bool { opening != nil }
    var entries: [Entry] { sections.flatMap(\.entries) }

    // MARK: - Init
    init(editor: NoteEditor) {
        self.editor = editor
    }

    // MARK: - Opening
    /// Opens the menu at the caret without a slash, for the plus button beside a block.
    func openAtCaret() {
        guard let caret = editor.selectedCarets?.start else { return }
        opening = (caret, 0)
        update()
    }

    /// `inserted` was typed: a slash at the start of a word opens the menu.
    func textChanged(inserted: String) {
        if !isOpen, inserted == "/", !editor.typingFormat.run.code,
           let caret = editor.selectedCarets?.start, caret.offset > 0,
           let block = editor.rows.rows.first(where: { $0.block.id == caret.blockId })?.block {
            let before = (block.text as NSString).substring(to: caret.offset - 1)
            guard before.last?.isWhitespace ?? true else { return }
            opening = (NoteEditorCaret(blockId: caret.blockId, offset: caret.offset - 1), 1)
        }
        if isOpen { update() }
    }

    func selectionChanged() {
        guard isOpen, query == nil else { return }
        close()
    }

    func close() {
        guard isOpen else { return }
        opening = nil
        panel?.hide()
        panel = nil
    }

    // MARK: - Query
    /// What is typed behind the slash; nil when the caret left it.
    private var query: String? {
        guard let opening, let carets = editor.selectedCarets, carets.start == carets.end,
              carets.start.blockId == opening.start.blockId,
              carets.start.offset >= opening.start.offset + opening.lead,
              let block = editor.rows.rows.first(where: { $0.block.id == opening.start.blockId })?.block
        else { return nil }
        let start = opening.start.offset + opening.lead
        return (block.text as NSString)
            .substring(with: NSRange(location: start, length: carets.start.offset - start))
    }

    private func update() {
        guard let query, query.count < 30, !query.hasPrefix(" ") else { return close() }
        sections = Self.sections(matching: query, offersSubpages: editor.options.offersSubpages)
        guard !sections.isEmpty else { return close() }
        choose(0)
        show()
    }

    func reposition() {
        if isOpen { show() }
    }

    private func show() {
        guard let opening, let location = editor.rows.location(of: opening.start) else { return }
        let panel = panel ?? NoteFloatingPanel(NoteSlashMenuView(menu: self))
        self.panel = panel
        panel.show(beside: editor.textView.caretRect(at: location), of: editor.textView, prefersAbove: false)
    }

    static func sections(matching query: String, offersSubpages: Bool) -> [Section] {
        let words = NoteSearch.folded(query)
        let kinds = NoteBlockKind.groups(offersSubpages: offersSubpages).map { group in
            Section(
                title: String(localized: group.titleKey, bundle: .module),
                entries: group.kinds
                    .filter { NoteSearch.matches(words, [$0.title, $0.hint ?? ""] + $0.aliases) }
                    .map(Entry.kind)
            )
        }
        let code = Section(
            title: String(localized: "notes.style.code", bundle: .module),
            entries: [Entry.code].filter { NoteSearch.matches(words, [$0.title, $0.hint ?? "", "code"]) }
        )
        let actions = Section(
            title: String(localized: "notes.slash.actions", bundle: .module),
            entries: [Entry.duplicate, .delete].filter { NoteSearch.matches(words, [$0.title]) }
        )
        return (kinds + [code, actions]).filter { !$0.entries.isEmpty }
    }

    // MARK: - Choosing
    private func choose(_ index: Int) {
        selected = index
        restingPointer = NSEvent.mouseLocation
    }

    /// The pointer at `location` on the screen is over the row at `index`.
    func hovered(_ index: Int, at location: NSPoint = NSEvent.mouseLocation) {
        guard location != restingPointer, selected != index else { return }
        selected = index
    }

    // MARK: - Keys
    /// Takes the keys that work the menu.
    func command(_ selector: Selector) -> Bool {
        switch selector {
        case #selector(NSResponder.moveUp(_:)): choose((selected - 1 + entries.count) % entries.count)
        case #selector(NSResponder.moveDown(_:)): choose((selected + 1) % entries.count)
        case #selector(NSResponder.insertNewline(_:)), #selector(NSResponder.insertTab(_:)): pick(entries[selected])
        case #selector(NSResponder.cancelOperation(_:)), #selector(NSResponder.complete(_:)): close()
        default: return false
        }
        return true
    }

    // MARK: - Picking
    /// Takes out what was typed for the menu and does `entry`. A type goes to the block when nothing else is in it,
    /// and to a new block under its text otherwise.
    func pick(_ entry: Entry) {
        guard let opening, let end = editor.selectedCarets?.end,
              let block = editor.rows.rows.first(where: { $0.block.id == opening.start.blockId })?.block else { return }
        close()
        let id = opening.start.blockId
        let removal = NoteEditorAction.typing(.replaceRange(start: opening.start, end: end))
        let typed = end.offset - opening.start.offset
        switch entry {
        case .kind(let kind) where block.length > typed && kind.type != block.type:
            let line = NoteEditorBlock(
                id: "", type: kind.type == .page ? .text : kind.type, toggle: kind.toggle
            )
            let joined = NoteEditorBlock(id: "", type: .text)
            editor.send(.typing(.replaceRange(start: opening.start, end: end, blocks: [joined, line])))
            if kind.type == .page, let made = editor.selectedCarets?.start.blockId {
                editor.makeSubpage(made)
            }
        case .kind(let kind) where kind.type == .page:
            if typed > 0 { editor.send(removal) }
            editor.makeSubpage(id)
        case .kind(let kind):
            let change = NoteEditorAction.blocks(.setType(blockIds: [id], type: kind.type, toggle: kind.toggle))
            editor.send(typed > 0 ? [removal, change] : [change])
        case .code: startCode(between: opening.start, and: end, in: block)
        case .duplicate:
            if typed > 0 { editor.send(removal) }
            editor.duplicate(editor.chosenBlockIds)
        case .delete: editor.delete(editor.chosenBlockIds)
        }
    }

    /// Makes the place of what was typed for the menu an empty line of code; the text before it and after it in the
    /// block stays in lines of its own.
    private func startCode(between start: NoteEditorCaret, and end: NoteEditorCaret, in block: NoteEditorBlock) {
        let isFollowed = end.offset < block.length
        let count = 1 + (start.offset > 0 ? 1 : 0) + (isFollowed ? 1 : 0)
        let lines = Array(repeating: NoteFragment.block(.text, []), count: count)
        editor.send(.typing(.replaceRange(start: start, end: end, blocks: count > 1 ? lines : [])))
        guard let caret = editor.selectedCarets?.start, let last = editor.rows.index(of: caret.blockId) else { return }
        // The caret is in front of the text that followed, one line under the new one.
        let index = isFollowed ? last - 1 : last
        guard index >= 0 else { return }
        editor.select(NSRange(location: editor.rows.textRange(index).upperBound, length: 0))
        editor.startCode(editor.rows.rows[index].block)
    }
}

// MARK: - Names
extension NoteSlashMenu.Entry {

    var title: String {
        switch self {
        case .kind(let kind): kind.title
        case .code: String(localized: "notes.format.code", bundle: .module)
        case .duplicate: String(localized: "notes.menu.duplicate", bundle: .module)
        case .delete: String(localized: "notes.menu.delete", bundle: .module)
        }
    }

    var symbol: String {
        switch self {
        case .kind(let kind): kind.symbol
        case .code: "chevron.left.forwardslash.chevron.right"
        case .duplicate: "plus.square.on.square"
        case .delete: "trash"
        }
    }

    var hint: String? {
        switch self {
        case .kind(let kind): return kind.hint
        case .code: return "```"
        case .duplicate, .delete: return nil
        }
    }
}

/// Finds names without regard to case and accents.
enum NoteSearch {

    static func folded(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespaces)
            .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current)
    }

    static func matches(_ query: String, _ names: [String]) -> Bool {
        query.isEmpty || names.contains { name in
            let name = folded(name)
            return name.hasPrefix(query) || name.contains(" " + query) || (query.count > 2 && name.contains(query))
        }
    }
}

/// The list of the slash menu.
struct NoteSlashMenuView: View {

    // MARK: - Dependencies
    @ObservedObject var menu: NoteSlashMenu

    // MARK: - Body
    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(menu.sections) { section in
                        Text(verbatim: section.title)
                            .font(MacTypography.groupHeader)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 10)
                            .padding(.top, 8)
                            .padding(.bottom, 3)
                        ForEach(section.entries, id: \.self) { row($0) }
                    }
                }
                .padding(5)
            }
            .scrollIndicators(.never)
            .onChange(of: menu.selected) { _, selected in
                guard menu.entries.indices.contains(selected) else { return }
                proxy.scrollTo(menu.entries[selected])
            }
        }
        .frame(width: 270, height: min(height, 330))
        .clipShape(.rect(cornerRadius: MacMetrics.Radius.large))
        .macPanelGlass(.panel, in: .rect(cornerRadius: MacMetrics.Radius.large))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacNotesIdentifiers.slashMenu)
    }
}

// MARK: - Subviews
private extension NoteSlashMenuView {

    var height: CGFloat {
        CGFloat(menu.entries.count) * MacMetrics.rowHeight + CGFloat(menu.sections.count) * 26 + 10
    }

    func row(_ entry: NoteSlashMenu.Entry) -> some View {
        let index = menu.entries.firstIndex(of: entry) ?? 0
        return HStack(spacing: 9) {
            Image(systemName: entry.symbol)
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
                .frame(width: 20)
            Text(verbatim: entry.title).font(MacTypography.body).lineLimit(1)
            Spacer(minLength: 8)
            if let hint = entry.hint {
                Text(verbatim: hint).font(MacTypography.caption.monospaced()).foregroundStyle(.tertiary)
            }
        }
        .padding(.horizontal, 8)
        .frame(height: MacMetrics.rowHeight)
        .background(
            Color.primary.opacity(index == menu.selected ? MacMetrics.Fill.selected : 0),
            in: .rect(cornerRadius: MacMetrics.Radius.row)
        )
        .contentShape(.rect)
        .onContinuousHover { phase in
            if case .active = phase { menu.hovered(index) }
        }
        .onTapGesture { menu.pick(entry) }
        .id(entry)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(index == menu.selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { menu.pick(entry) }
        .accessibilityIdentifier(MacNotesIdentifiers.slashItem(index))
    }
}
