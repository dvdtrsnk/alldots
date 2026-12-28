import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The items of a collection as a table in the manner of Notion: a title and a column for each property, under the
/// headings of their sections, edited in place. It scrolls both ways, the names of the columns staying on top.
///
/// The arrows move a cell cursor, Return opens the title or edits the value, Tab goes to the next cell while editing,
/// ⇧ and ⌘ select rows, Space looks at an item beside the page, 1 to 5 rate, ⌫ clears a value and ⌘⌫ deletes.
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
    var models

    // MARK: - State
    @State var editing = TableEditing()
    @State private var targeted: String?
    @State private var scrolledX: CGFloat = 0
    @State private var width: CGFloat = 0
    @State var position = ScrollPosition()
    @State var viewport = TableViewport()
    @State var keyboard = TableKeyboard()
    @State var shown = TableShown()

    // MARK: - Body
    var body: some View {
        let lines = state.sections.lines(collapsed: collapsed)
        let columns = preferences.visible(of: table.columns, databaseKey: databaseKey)
        let rows = shown.remember(lines.compactMap(\.row), columns: columns)
        VStack(spacing: 0) {
            header(columns)
            scroll(lines, rows: rows, columns: columns)
                .onChange(of: cursor.cell) { _, cell in reveal(cell, lines: lines, columns: columns) }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .onMacKeyDown(isEnabled: editing.cell == nil) { press in
            keyboard.isInUse && key(press, rows: rows, columns: columns)
        }
        .background { TableKeyboardView(keyboard: keyboard) }
        .onChange(of: rows.map(\.ref)) { old, new in
            cursor.follow(from: old, to: new)
            editing.follow(cursor.cell, in: new)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.table)
    }
}

// MARK: - Subviews
extension CollectionTableView {

    var databaseKey: String? { state.header?.key }

    var appearance: CollectionAppearance {
        CollectionAppearance(
            databaseKey: databaseKey, color: state.header?.color, spaceId: page.spaceId,
            sharedRecords: state.table?.sharedRecords ?? [:]
        )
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
                    scrolledX: max(scrolledX, 0),
                    preferences: $preferences,
                    databaseKey: databaseKey,
                    sort: { page.send(.table(.sort($0))) }
                )
                .fixedSize(horizontal: true, vertical: false)
                .padding(.leading, CollectionMetrics.margin)
                .offset(x: -scrolledX)
            }
            .clipped()
            .overlay(alignment: .bottom) { TableMetrics.line.frame(height: 1) }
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
        // Also past the leading edge, where the names of the columns bounce with them.
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentOffset.x + $0.contentInsets.leading }
            action: { _, offset in scrolledX = offset }
        .onTapGesture {
            keyboard.take()
            cursor.place(at: nil)
            cursor.clearSelection()
        }
    }

    func contentWidth(_ columns: [TableColumn]) -> CGFloat {
        CollectionMetrics.margin * 2 + TableMetrics.gutter + preferences.titleWidth
            + columns.reduce(0) { $0 + $1.width }
    }

    func heading(_ section: CollectionSection) -> some View {
        let canAdd = state.offersNew && section.isValue && state.sectionPropertyKey != nil
        return CollectionSectionHeading(
            section: section,
            isExpanded: !collapsed.contains(section.id),
            toggle: { withAnimation(MacMetrics.animation) { collapsed.formSymmetricDifference([section.id]) } },
            add: canAdd ? { panels.adding = section.id } : nil,
            edit: state.sectionsMovable && section.kind == .option ? { panels.editing = section.id } : nil
        )
        .sectionPanels(section, state: state, panels: $panels, page: page)
        .visualEffect { content, geometry in
            let still = CollectionMetrics.margin + TableMetrics.gutter - 22
            return content.offset(x: max(still - geometry.frame(in: .scrollView).minX, 0))
        }
        .padding(.leading, TableMetrics.gutter - 22)
        .padding(.bottom, 2)
        .frame(height: TableMetrics.headingHeight, alignment: .bottom)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            if targeted == section.id {
                DropMark()
                    .padding(.leading, TableMetrics.gutter - 26)
                    .padding(.top, 10)
            }
        }
        .contentShape(.rect)
        .dropDestination(for: CollectionItemDrag.self) { items, _ in
            guard state.sectionsMovable else { return false }
            return drop(items.flatMap { $0.moves(toSection: section.key) })
        } isTargeted: {
            let moves = dragState.drag?.moves(toSection: section.key) ?? []
            target(section.id, $0 && !moves.isEmpty && state.sectionsMovable)
        }
    }

    func row(_ row: TableRow, rows: [TableRow], columns: [TableColumn]) -> some View {
        TableRowView(
            row: row,
            cells: table.cells[row.ref.id] ?? [:],
            columns: columns,
            titleName: table.titleName,
            titleWidth: preferences.titleWidth,
            appearance: appearance,
            isSelected: cursor.selected.contains(row.ref),
            isSelecting: !cursor.selected.isEmpty,
            cursor: cursor.cell?.row == row.ref ? cursor.cell?.column : nil,
            editing: editing.cell?.row == row.ref ? editing.cell?.column : nil,
            isTargeted: targeted == TableLine.row(row).id,
            lock: table.locks[row.ref.id],
            actions: actions,
            editor: { column in editor(of: row, column) }
        )
        .equatable()
        .background {
            if let picker = state.tree?.picker, pickerRow(picker, rows) == row.ref {
                Color.clear.macPopover(isPresented: isPicking, width: 330) {
                    MoveUnderPicker(picker: picker, send: page.send)
                }
            }
        }
        .contextMenu { menu(for: row, rows: rows) }
        .modifier(RowDrop(isEnabled: state.sectionsMovable) { drags in
            canDrop(on: row, rows: rows) && drop(drags.flatMap { moves(of: $0, on: row) })
        } isTargeted: {
            let takes = dragState.drag.map { !moves(of: $0, on: row).isEmpty } ?? false
            target(TableLine.row(row).id, $0 && takes && canDrop(on: row, rows: rows))
        })
    }

    @ViewBuilder var footer: some View {
        if state.hasMore {
            LoadMoreRow(count: state.loadedCount, isLoading: state.loadingMore) { page.send(.loadMore) }
                .frame(height: TableMetrics.rowHeight)
                .padding(.leading, TableMetrics.gutter)
        } else if state.offersNew {
            NewRowField(isCreating: state.creating, refused: page.refusedTitle(.row)) { page.create($0, .row) }
                .padding(.leading, TableMetrics.gutter)
        }
        if state.tree != nil, dragState.drag?.movesToTopLevel.isEmpty == false { topLevelZone }
    }

    /// Where a project is dropped to leave its parent, shown while one that has a parent is dragged.
    var topLevelZone: some View {
        Label { Text("collection.tree.topLevel.zone", bundle: .module) } icon: { Image(systemName: "arrow.up.to.line") }
            .font(MacTypography.body)
            .foregroundStyle(targeted == "top" ? Theme.Colors.appAccent : .secondary)
            .frame(width: 380, height: 40)
            .background {
                if targeted == "top" {
                    DropMark(radius: MacMetrics.Radius.medium)
                } else {
                    RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                        .strokeBorder(.tertiary, style: StrokeStyle(lineWidth: 1, dash: [5, 4]))
                }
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
            rename: row.row.mayRename(lock: table.locks[row.ref.id])
                ? { startEditing(TableCursor.Cell(row: row.ref, column: TableCursor.title)) } : nil
        )
    }
}

// MARK: - Dragging
extension CollectionTableView {

    func drag(of row: TableRow, rows: [TableRow]) -> CollectionItemDrag {
        let isSelected = cursor.selected.contains(row.ref)
        let lifted = isSelected ? rows.filter { cursor.selected.contains($0.ref) } : [row]
        return CollectionItemDrag(
            items: lifted.map {
                .init(
                    id: $0.ref.id, section: $0.sectionKey, hasParent: $0.hasParent,
                    takesNewSection: $0.row.takesNewSection, takesNewParent: $0.row.takesNewParent
                )
            },
            target: appearance.sempTarget(of: row.row)
        )
    }

    /// What a drop of `drag` on the row asks for: in the tree a move under it, else to its section.
    func moves(of drag: CollectionItemDrag, on row: TableRow) -> [CollectionAction] {
        state.tree == nil ? drag.moves(toSection: row.sectionKey) : drag.moves(under: row.ref.id)
    }

    func canDrop(on row: TableRow, rows: [TableRow]) -> Bool {
        guard state.sectionsMovable else { return false }
        let beside = rows.filter { $0.ref.section == row.ref.section }
        return state.tree == nil || dragState.canNest(under: row.ref.id, in: beside)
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
            content.dropDestination(for: CollectionItemDrag.self) { drags, _ in perform(drags) }
                isTargeted: { isTargeted($0) }
        } else {
            content
        }
    }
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

/// The rows and the columns as the table shows them now. A row that did not change is not drawn anew when others come,
/// go or change places, so its closures read them from here instead of keeping the ones it was drawn with. An object,
/// because nothing is drawn from it.
@MainActor
final class TableShown {

    private(set) var rows: [TableRow] = []
    private(set) var columns: [TableColumn] = []
    var refs: [RowRef] { rows.map(\.ref) }
    /// The rows above a found one, which a search shows only for the place of what it found.
    var context: Set<RowRef> { Set(rows.filter(\.isDimmed).map(\.ref)) }

    func remember(_ rows: [TableRow], columns: [TableColumn]) -> [TableRow] {
        self.rows = rows
        self.columns = columns
        return rows
    }
}
