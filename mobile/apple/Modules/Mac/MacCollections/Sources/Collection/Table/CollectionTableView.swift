import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The items of a collection as a table in the manner of Notion: a title and a column for each property, under the
/// headings of their sections, edited in place. It scrolls both ways, the names of the columns staying on top.
///
/// The arrows move a cell cursor, Return opens the title or edits the value, Tab goes to the next cell while editing,
/// ⇧ and ⌘ select rows, Space looks at an item beside the page, ⌫ clears a value and ⌘⌫ deletes.
struct CollectionTableView: View {

    // MARK: - Dependencies
    let state: CollectionState
    let table: CollectionTable
    @ObservedObject var sessions: ItemSessions
    @ObservedObject var dragState: CollectionDragState
    @Binding var cursor: TableCursor
    @Binding var collapsed: Set<String>
    @Binding var preferences: TableColumnPreferences
    @Binding var panels: CollectionPanels
    let page: CollectionPageActions
    @Environment(\.screenModels)
    private var models

    // MARK: - State
    /// The cell being edited. It differs from the cursor's only while the cursor has moved on.
    @State private var editing: TableCursor.Cell?
    @State private var targeted: String?
    @State private var scrolledX: CGFloat = 0
    @State private var width: CGFloat = 0
    @State private var position = ScrollPosition()
    @State private var viewport = TableViewport()

    // MARK: - Body
    var body: some View {
        let lines = state.sections.lines(collapsed: collapsed)
        let rows = lines.compactMap(\.row)
        let columns = preferences.visible(of: table.columns, databaseKey: databaseKey)
        VStack(spacing: 0) {
            header(columns)
            scroll(lines, rows: rows, columns: columns)
                .onChange(of: cursor.cell) { _, cell in reveal(cell, lines: lines, columns: columns) }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .onMacKeyDown(isEnabled: editing == nil) { press in key(press, rows: rows, columns: columns) }
        .onChange(of: rows.map(\.ref)) { old, new in
            cursor.follow(from: old, to: new)
            if let cell = editing, !new.contains(cell.row) { editing = nil }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.table)
    }
}

// MARK: - Subviews
private extension CollectionTableView {

    var databaseKey: String? { state.header?.key }

    var appearance: CollectionAppearance {
        CollectionAppearance(databaseKey: databaseKey, color: state.header?.color)
    }

    func header(_ columns: [TableColumn]) -> some View {
        // In an overlay, so that the width of the columns is not the least width of the page.
        Color.clear
            .frame(height: TableMetrics.headerHeight)
            .overlay(alignment: .leading) {
                TableHeaderView(
                    table: table,
                    columns: columns,
                    titleWidth: preferences.titleWidth,
                    preferences: $preferences,
                    databaseKey: databaseKey,
                    sort: { page.send(.table(.sort($0))) }
                )
                .fixedSize(horizontal: true, vertical: false)
                .padding(.leading, CollectionMetrics.margin)
                .offset(x: -scrolledX)
            }
            .clipped()
        .overlay(alignment: .bottom) { Rectangle().fill(TableMetrics.line).frame(height: 1) }
        .overlay(alignment: .top) { Rectangle().fill(TableMetrics.line).frame(height: 1) }
    }

    func scroll(_ lines: [TableLine], rows: [TableRow], columns: [TableColumn]) -> some View {
        ScrollView([.horizontal, .vertical]) {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(lines) { line in
                    switch line {
                    case .section(let section): heading(section)
                    case .row(let row): self.row(row, rows: rows, columns: columns)
                    }
                }
                footer
            }
            .padding(.leading, CollectionMetrics.margin)
            .padding(.bottom, 60)
            .frame(width: max(contentWidth(columns), width), alignment: .leading)
        }
        .scrollPosition($position)
        .onScrollGeometryChange(for: CGRect.self) { $0.visibleRect } action: { _, rect in viewport.visible = rect }
        .onScrollGeometryChange(for: CGFloat.self) { max($0.contentOffset.x + $0.contentInsets.leading, 0) }
            action: { _, offset in scrolledX = offset }
        .onTapGesture {
            cursor.place(at: nil)
            cursor.clearSelection()
        }
    }

    func contentWidth(_ columns: [TableColumn]) -> CGFloat {
        CollectionMetrics.margin * 2 + TableMetrics.gutter + preferences.titleWidth
            + columns.reduce(0) { $0 + $1.width }
    }

    func heading(_ section: CollectionSection) -> some View {
        CollectionSectionHeading(
            section: section,
            isExpanded: !collapsed.contains(section.id),
            toggle: { withAnimation(MacMetrics.animation) { collapsed.formSymmetricDifference([section.id]) } },
            add: state.canCreate && section.isValue ? { panels.adding = section.id } : nil,
            edit: state.sectionsMovable && section.kind == .option ? { panels.editing = section.id } : nil
        )
        .sectionPanels(section, state: state, panels: $panels, page: page)
        .padding(.leading, TableMetrics.gutter - 22)
        .padding(.bottom, 2)
        .frame(height: TableMetrics.headingHeight, alignment: .bottom)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            if targeted == section.id {
                RoundedRectangle(cornerRadius: 6).fill(Theme.Colors.appAccent.opacity(0.14))
                    .padding(.leading, TableMetrics.gutter - 26)
                    .padding(.top, 10)
            }
        }
        .contentShape(.rect)
        .dropDestination(for: CollectionItemDrag.self) { items, _ in
            guard state.sectionsMovable else { return false }
            return drop(items.flatMap { $0.moves(toSection: section.key) })
        } isTargeted: { target(section.id, state.sectionsMovable && $0) }
    }

    func row(_ row: TableRow, rows: [TableRow], columns: [TableColumn]) -> some View {
        TableRowView(
            row: row,
            cells: table.cells[row.ref.id] ?? [:],
            columns: columns,
            titleWidth: preferences.titleWidth,
            appearance: appearance,
            isSelected: cursor.selected.contains(row.ref),
            isSelecting: !cursor.selected.isEmpty,
            cursor: cursor.cell?.row == row.ref ? cursor.cell?.column : nil,
            editing: editing?.row == row.ref ? editing?.column : nil,
            isTargeted: targeted == TableLine.row(row).id,
            actions: actions(rows: rows, columns: columns),
            editor: { column in editor(of: row, column, rows: rows) }
        )
        .equatable()
        .background {
            if let picker = state.tree?.picker, pickerRow(picker, rows) == row.ref {
                Color.clear.popover(isPresented: isPicking, arrowEdge: .bottom) {
                    MoveUnderPicker(picker: picker, send: page.send)
                }
            }
        }
        .contextMenu { menu(for: row, rows: rows) }
        .modifier(RowDrop(isEnabled: state.sectionsMovable) { drags in
            let moves = state.tree == nil
                ? drags.flatMap { $0.moves(toSection: row.sectionKey) }
                : drags.flatMap { $0.moves(under: row.ref.id) }
            return canDrop(on: row, rows: rows) && drop(moves)
        } isTargeted: { target(TableLine.row(row).id, $0 && canDrop(on: row, rows: rows)) })
    }

    @ViewBuilder var footer: some View {
        if state.hasMore {
            HStack(spacing: 8) {
                if state.loadingMore { ProgressView().controlSize(.small) }
            }
            .frame(height: TableMetrics.rowHeight)
            .padding(.leading, TableMetrics.gutter)
            .id(state.sections.reduce(0) { $0 + $1.rows.count })
            .onAppear { page.send(.loadMore) }
        } else if state.canCreate {
            NewRowField(isCreating: state.creating) { page.create($0, nil) }
                .padding(.leading, TableMetrics.gutter)
        }
        if state.tree != nil, dragState.drag?.items.contains(where: \.hasParent) == true { topLevelZone }
    }

    /// Where a project is dropped to leave its parent, shown while one that has a parent is dragged.
    var topLevelZone: some View {
        Label { Text("collection.tree.topLevel.zone", bundle: .module) } icon: { Image(systemName: "arrow.up.to.line") }
            .font(MacTypography.body)
            .foregroundStyle(targeted == "top" ? Theme.Colors.appAccent : .secondary)
            .frame(width: 380, height: 40)
            .background(
                RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                    .fill(Theme.Colors.appAccent.opacity(targeted == "top" ? 0.12 : 0.03))
            )
            .overlay {
                RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                    .strokeBorder(.tertiary, style: StrokeStyle(lineWidth: 1, dash: [5, 4]))
            }
            .padding(.leading, TableMetrics.gutter)
            .padding(.top, 12)
            .dropDestination(for: CollectionItemDrag.self) { items, _ in drop(items.flatMap(\.movesToTopLevel)) }
                isTargeted: { target("top", $0) }
            .accessibilityIdentifier(MacCollectionsIdentifiers.topLevelZone)
    }

    /// The row the choice of a new parent hangs on: the first one that shows the project.
    func pickerRow(_ picker: MovePicker, _ rows: [TableRow]) -> RowRef? {
        cursor.cell.flatMap { $0.row.id == picker.projectId ? $0.row : nil }
            ?? rows.first { $0.ref.id == picker.projectId }?.ref
    }

    var isPicking: Binding<Bool> {
        Binding(get: { state.tree?.picker != nil }, set: { if !$0 { page.send(.tree(.closeMovePicker)) } })
    }

    @ViewBuilder
    func menu(for row: TableRow, rows: [TableRow]) -> some View {
        CollectionRowMenu(
            row: row,
            ids: cursor.targets(of: row.ref, in: rows.map(\.ref)),
            state: state,
            page: page,
            rename: { startEditing(TableCursor.Cell(row: row.ref, column: TableCursor.title)) }
        )
    }
}

// MARK: - Scrolling
private extension CollectionTableView {

    /// Scrolls no further than it takes to show the whole cell the cursor moved to, in either direction. Every line
    /// has a fixed height, so its place is known before a lazy stack has laid it out.
    func reveal(_ cell: TableCursor.Cell?, lines: [TableLine], columns: [TableColumn]) {
        guard let cell, let index = lines.firstIndex(where: { $0.row?.ref == cell.row }) else { return }
        let top = lines[..<index].reduce(0) { $0 + ($1.row == nil ? TableMetrics.headingHeight : TableMetrics.rowHeight) }
        var left: CGFloat = 0
        var width: CGFloat = 0
        if cell.column != TableCursor.title, let place = columns.firstIndex(where: { $0.id == cell.column }) {
            left = CollectionMetrics.margin + TableMetrics.gutter + preferences.titleWidth
                + columns[..<place].reduce(0) { $0 + $1.width }
            width = columns[place].width
        }
        let visible = viewport.visible
        let target = CGPoint(
            x: TableViewport.offset(visible.minX, length: visible.width, toShow: left, left + width),
            y: TableViewport.offset(visible.minY, length: visible.height, toShow: top, top + TableMetrics.rowHeight)
        )
        if target != visible.origin { position.scrollTo(point: target) }
    }
}

/// What the table shows of its content. An object, because nothing is drawn from it while the table scrolls.
final class TableViewport {

    var visible = CGRect.zero

    /// The offset nearest to `offset` at which a viewport of `length` shows all from `start` to `end`.
    static func offset(_ offset: CGFloat, length: CGFloat, toShow start: CGFloat, _ end: CGFloat) -> CGFloat {
        if start < offset || end - start > length { return start }
        return end > offset + length ? end - length : offset
    }
}

// MARK: - Editing
private extension CollectionTableView {

    func actions(rows: [TableRow], columns: [TableColumn]) -> TableRowActions {
        TableRowActions(
            open: { row, disposition in open(row, disposition, rows: rows) },
            click: { row, column in click(row, column, rows: rows) },
            toggleSelection: { row in
                if NSEvent.modifierFlags.contains(.shift) {
                    cursor.select(to: row.ref, in: rows.map(\.ref))
                } else {
                    cursor.toggle(row.ref)
                }
            },
            toggleExpanded: { page.send(.tree(.toggleExpanded(projectId: $0.ref.id))) },
            commit: { row, edit in commit(edit, row: row, rows: rows) },
            endEditing: { goesOn in endEditing(goingOn: goesOn, rows: rows, columns: columns) },
            drag: { row in dragState.lift(drag(of: row, rows: rows)) }
        )
    }

    func open(_ row: TableRow, _ disposition: MacDisposition?, rows: [TableRow]) {
        if NSEvent.modifierFlags.contains(.shift), !NSEvent.modifierFlags.contains(.command) {
            return cursor.select(to: row.ref, in: rows.map(\.ref))
        }
        cursor.place(at: TableCursor.Cell(row: row.ref, column: TableCursor.title))
        page.open(row.row, disposition)
    }

    func click(_ row: TableRow, _ column: String, rows: [TableRow]) {
        let flags = NSEvent.modifierFlags
        if flags.contains(.command) { return cursor.toggle(row.ref) }
        if flags.contains(.shift) { return cursor.select(to: row.ref, in: rows.map(\.ref)) }
        edit(TableCursor.Cell(row: row.ref, column: column), row: row, rows: rows)
    }

    /// Changes a checkbox, opens a file, starts typing into a text or opens the popover of anything else.
    func edit(_ target: TableCursor.Cell, row: TableRow, rows: [TableRow]) {
        cursor.place(at: target)
        guard
            let column = table.columns.first(where: { $0.propertyKey == target.column }),
            let cell = table.cells[row.ref.id]?[target.column]
        else { return }
        switch column.kind {
        case .file:
            if case .blob = cell.content { page.preview(row.ref.id, column.propertyKey) }
        case .checkbox where cell.isEditable:
            var isOn = false
            if case .flag(let held) = cell.content { isOn = held }
            commit(.setFlag(propertyKey: column.propertyKey, isOn: !isOn), row: row, rows: rows)
        case .number where column.propertyKey == RatingStars.propertyKey: break
        default:
            if cell.isEditable || (cell.origin != nil && !column.kind.isTextual) { startEditing(target) }
        }
    }

    func startEditing(_ cell: TableCursor.Cell) {
        if editing?.row != cell.row {
            // The relation, the tags and the origin of a value are changed through the item itself.
            _ = sessions.session(cell.row.id, databaseKey: databaseKey, models: models)
        }
        cursor.place(at: cell)
        editing = cell
    }

    func endEditing(goingOn: Bool, rows: [TableRow], columns: [TableColumn]) {
        editing = nil
        guard goingOn, let cell = cursor.cell, let row = rows.first(where: { $0.ref == cell.row }) else { return }
        let keys = [TableCursor.title] + columns.map(\.id)
        guard let index = keys.firstIndex(of: cell.column) else { return }
        let next = keys[(index + 1)...].first { key in
            table.columns.contains { $0.propertyKey == key && $0.isEditable && $0.kind != .checkbox }
        }
        guard let next else { return }
        edit(TableCursor.Cell(row: cell.row, column: next), row: row, rows: rows)
    }

    func commit(_ edit: ItemAction.Edit, row: TableRow, rows: [TableRow]) {
        let ids = cursor.targets(of: row.ref, in: rows.map(\.ref))
        if case .rename(let title) = edit {
            page.send(.table(.setText(itemIds: [row.ref.id], propertyKey: table.titleKey, text: title)))
        } else {
            page.edit(edit, of: ids)
        }
    }

    @ViewBuilder
    func editor(of row: TableRow, _ column: TableColumn, rows: [TableRow]) -> some View {
        if
            let cell = table.cells[row.ref.id]?[column.id],
            let session = sessions.session(row.ref.id, databaseKey: databaseKey, models: models) {
            FieldEditor(
                field: FieldView(cell, of: column.column),
                fields: table.columns.compactMap { other in
                    table.cells[row.ref.id]?[other.propertyKey].map { FieldView($0, of: other) }
                },
                store: session.store,
                commit: { commit($0, row: row, rows: rows) },
                close: { editing = nil }
            )
        }
    }
}

// MARK: - Dragging
private extension CollectionTableView {

    func drag(of row: TableRow, rows: [TableRow]) -> CollectionItemDrag {
        let isSelected = cursor.selected.contains(row.ref)
        let lifted = isSelected ? rows.filter { cursor.selected.contains($0.ref) } : [row]
        return CollectionItemDrag(
            items: lifted.map { .init(id: $0.ref.id, section: $0.sectionKey, hasParent: $0.hasParent) },
            target: appearance.sempTarget(of: row.row)
        )
    }

    func canDrop(on row: TableRow, rows: [TableRow]) -> Bool {
        guard state.sectionsMovable else { return false }
        return state.tree == nil || dragState.canNest(under: row.ref.id, in: rows.filter { $0.ref.section == row.ref.section })
    }

    func target(_ id: String, _ isTargeted: Bool) {
        if isTargeted { targeted = id } else if targeted == id { targeted = nil }
    }

    func drop(_ moves: [CollectionAction]) -> Bool {
        targeted = nil
        dragState.end()
        moves.forEach(page.send)
        return !moves.isEmpty
    }
}

/// Takes rows dropped on a row, where the collection has anything to move.
private struct RowDrop: ViewModifier {

    let isEnabled: Bool
    let perform: ([CollectionItemDrag]) -> Bool
    let isTargeted: (Bool) -> Void

    @ViewBuilder
    func body(content: Content) -> some View {
        if isEnabled {
            content.dropDestination(for: CollectionItemDrag.self) { drags, _ in perform(drags) } isTargeted: { isTargeted($0) }
        } else {
            content
        }
    }
}

// MARK: - Keyboard
private extension CollectionTableView {

    func key(_ press: MacKeyPress, rows: [TableRow], columns: [TableColumn]) -> Bool {
        let refs = rows.map(\.ref)
        let keys = [TableCursor.title] + columns.map(\.id)
        let row = cursor.cell.flatMap { cell in rows.first { $0.ref == cell.row } }
        switch press.key {
        case .upArrow, .downArrow:
            guard !press.isCommand, !press.isControl else { return false }
            let step = press.key == .upArrow ? -1 : 1
            if press.isShift { cursor.extend(by: step, in: refs) } else {
                cursor.move(rows: step, columns: 0, in: refs, columns: keys)
            }
        case .leftArrow, .rightArrow:
            guard press.isPlain, cursor.cell != nil else { return false }
            let step = press.key == .leftArrow ? -1 : 1
            if fold(row, step) { return true }
            cursor.move(rows: 0, columns: step, in: refs, columns: keys)
        case .home: cursor.move(rows: -refs.count, columns: 0, in: refs, columns: keys)
        case .end: cursor.move(rows: refs.count, columns: 0, in: refs, columns: keys)
        case .pageUp: cursor.move(rows: -15, columns: 0, in: refs, columns: keys)
        case .pageDown: cursor.move(rows: 15, columns: 0, in: refs, columns: keys)
        case .character("a") where press.isCommand: cursor.selectAll(in: refs)
        case .escape:
            if !cursor.selected.isEmpty { cursor.clearSelection() } else if cursor.cell != nil {
                cursor.place(at: nil)
            } else { return false }
        default:
            guard let cell = cursor.cell, let row else { return false }
            return act(press, on: cell, row: row, rows: rows)
        }
        return true
    }

    /// → opens and ← closes a project with projects under it while the cursor is on its title.
    func fold(_ row: TableRow?, _ step: Int) -> Bool {
        guard let row, cursor.cell?.column == TableCursor.title, row.childCount > 0, !row.isDimmed,
            row.isExpanded == (step < 0)
        else { return false }
        page.send(.tree(.toggleExpanded(projectId: row.ref.id)))
        return true
    }

    func act(_ press: MacKeyPress, on cell: TableCursor.Cell, row: TableRow, rows: [TableRow]) -> Bool {
        let ids = cursor.targets(of: row.ref, in: rows.map(\.ref))
        switch press.key {
        case .return where press.isCommand: page.open(row.row, press.isShift ? .newTab : .backgroundTab)
        case .return where press.isOption: page.open(row.row, .peek)
        case .return where cell.column == TableCursor.title: page.open(row.row, nil)
        case .return: edit(cell, row: row, rows: rows)
        case .space where press.isPlain: page.look(row.row)
        case .character("x") where press.isPlain: cursor.toggle(row.ref)
        case .character("r") where press.isPlain:
            startEditing(TableCursor.Cell(row: row.ref, column: TableCursor.title))
        case .character("c") where press.isCommand: copy(cell, row: row)
        case .delete where press.isCommand || cursor.selected.count > 1: page.delete(ids, row.row.title)
        case .delete: clear(cell, row: row, rows: rows)
        default: return false
        }
        return true
    }

    func copy(_ cell: TableCursor.Cell, row: TableRow) {
        let text = cell.column == TableCursor.title
            ? row.row.title
            : (table.cells[row.ref.id]?[cell.column]).flatMap { FieldFormat().text(for: $0.content) }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text ?? "", forType: .string)
    }

    /// Empties the value under the cursor, where its kind can be empty and the person may change it.
    func clear(_ cell: TableCursor.Cell, row: TableRow, rows: [TableRow]) {
        guard
            let column = table.columns.first(where: { $0.propertyKey == cell.column }),
            let held = table.cells[row.ref.id]?[cell.column], held.isEditable, held.content != .empty
        else { return }
        let key = column.propertyKey
        switch column.kind {
        case .text, .longText, .url, .date, .time: commit(.setText(propertyKey: key, text: ""), row: row, rows: rows)
        case .number: commit(.setNumber(propertyKey: key, number: nil), row: row, rows: rows)
        case .select, .multiSelect: commit(.setChoices(propertyKey: key, keys: []), row: row, rows: rows)
        case .checkbox: commit(.setFlag(propertyKey: key, isOn: false), row: row, rows: rows)
        case .relation, .file: break
        }
    }
}

// MARK: - Lines
private extension TableLine {

    var row: TableRow? { if case .row(let row) = self { row } else { nil } }
}

// MARK: - Sections
extension CollectionSection {

    /// Whether the section stands for a value an item added to it can be given.
    var isValue: Bool { kind == .option || kind == .unsorted }
}

// MARK: - Fields
extension FieldView {

    /// The property `column` of an item with what its `cell` holds.
    init(_ cell: CollectionCell, of column: CollectionColumn) {
        self.init(
            propertyKey: column.propertyKey,
            name: column.name,
            kind: column.kind,
            content: cell.content,
            options: column.options,
            editable: cell.isEditable,
            origin: cell.origin
        )
    }
}

/// The last row of the table: a click or typing into it adds an item by its name, and Return leaves the field ready
/// for the next one.
struct NewRowField: View {

    // MARK: - Dependencies
    let isCreating: Bool
    let create: (String) -> Void
    @State private var name = ""
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "plus").font(.system(size: 11, weight: .semibold)).foregroundStyle(.tertiary)
            TextField(text: $name, prompt: Text("collection.new", bundle: .module)) {
                Text("collection.new", bundle: .module)
            }
            .textFieldStyle(.plain)
            .font(MacTypography.body)
            .focused($isFocused)
            .onSubmit(submit)
            .onEscape(isEnabled: isFocused) {
                name = ""
                isFocused = false
            }
            .accessibilityIdentifier(MacCollectionsIdentifiers.newRow)
            if isCreating { ProgressView().controlSize(.mini) }
        }
        .padding(.horizontal, TableMetrics.cellPadding + 4)
        .frame(width: 420, height: TableMetrics.rowHeight)
        .background(
            Color.primary.opacity(isHovering && !isFocused ? 0.04 : 0),
            in: .rect(cornerRadius: MacMetrics.Radius.small)
        )
        .contentShape(.rect)
        .onTapGesture { isFocused = true }
        .onHover { isHovering = $0 }
    }

    private func submit() {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isCreating else { return }
        create(trimmed)
        name = ""
        isFocused = true
    }
}
