import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// What a row of the table hands to the page.
@MainActor
struct TableRowActions {

    let open: (TableRow, MacDisposition?) -> Void
    /// A click on the cell of a column: it takes the cursor and starts the editing.
    let click: (TableRow, String) -> Void
    let toggleSelection: (TableRow) -> Void
    let toggleExpanded: (TableRow) -> Void
    /// Saves an edit of the row.
    let commit: (TableRow, ItemAction.Edit) -> Void
    /// The editor of the cell of a column closed; true when the editing goes on in the next cell, for Tab.
    let endEditing: (TableRow, String, Bool) -> Void
    let drag: (TableRow) -> CollectionItemDrag
    let dragUpdated: (DragSession) -> Void
}

/// One item of the table: the box that selects it, its title and a cell for each column. It draws anew only when what
/// it shows changed, so a table of many rows stays quick while one of them is edited.
struct TableRowView<Editor: View>: View, Equatable {

    // MARK: - Dependencies
    let row: TableRow
    let cells: [String: CollectionCell]
    let columns: [TableColumn]
    let titleName: String
    let titleWidth: CGFloat
    let appearance: CollectionAppearance
    let isSelected: Bool
    /// Whether some row is selected, which keeps the boxes of all rows in sight.
    let isSelecting: Bool
    /// The column the cursor is in, when it is in this row.
    let cursor: String?
    /// The column being edited, when it is in this row.
    let editing: String?
    let isTargeted: Bool
    /// Why the event's calendar keeps the cells it holds, which they then say.
    var lock: EventLock?
    let actions: TableRowActions
    /// The popover that edits the cell of a column.
    let editor: (TableColumn) -> Editor

    // MARK: - State
    @State private var isHovering = false

    // MARK: - Equatable
    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.row == rhs.row && lhs.cells == rhs.cells && lhs.columns == rhs.columns && lhs.titleName == rhs.titleName
            && lhs.titleWidth == rhs.titleWidth
            && lhs.appearance == rhs.appearance && lhs.isSelected == rhs.isSelected
            && lhs.isSelecting == rhs.isSelecting && lhs.cursor == rhs.cursor && lhs.editing == rhs.editing
            && lhs.isTargeted == rhs.isTargeted && lhs.lock == rhs.lock
    }

    // MARK: - Body
    var body: some View {
        HStack(spacing: 0) {
            HStack(spacing: 0) {
                selectionBox
                titleCell
            }
            .overlay(alignment: .bottom) { line }
            .stickyTitle(fill: fill)
            ForEach(columns) { column in valueCell(column) }
            Spacer(minLength: 0)
        }
        .frame(height: TableMetrics.rowHeight)
        // Under the title, which covers the part of the line that is scrolled beneath it.
        .background(alignment: .bottom) { line }
        .background(fill)
        .overlay {
            if isTargeted { DropMark().padding(.leading, TableMetrics.gutter - 4) }
        }
        .contentShape(.rect)
        .onHover { isHovering = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.rowPrefix + row.ref.id)
    }
}

// MARK: - Subviews
private extension TableRowView {

    var fill: Color {
        if isSelected { return Color.primary.opacity(MacMetrics.Fill.selected) }
        return Color.primary.opacity(isHovering ? MacMetrics.Fill.hover : 0)
    }

    /// The line under the row, which leaves the box free.
    var line: some View {
        TableMetrics.line.frame(height: 1).padding(.leading, TableMetrics.gutter)
    }

    var selectionBox: some View {
        Button { actions.toggleSelection(row) } label: {
            CheckMark(isOn: isSelected)
                .frame(width: TableMetrics.gutter - 8, height: TableMetrics.rowHeight)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .opacity(showsBox ? 1 : 0)
        .frame(width: TableMetrics.gutter, alignment: .leading)
        .macHelp(Text("table.select", bundle: .module))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(MacCollectionsIdentifiers.selectPrefix + row.ref.id)
    }

    var showsBox: Bool { isHovering || isSelecting }

    // MARK: - Title
    var titleCell: some View {
        HStack(spacing: 0) {
            disclosure
            if editing == TableCursor.title {
                InlineTextEditor(label: titleName, text: row.row.title) { text, original in
                    actions.commit(row, .rename(text, shown: original == row.row.title ? nil : original))
                } end: { actions.endEditing(row, TableCursor.title, $0) }
            } else {
                titleButton
                if isHovering { openButton }
            }
        }
        .padding(.leading, TableMetrics.indent * CGFloat(row.depth))
        .opacity(row.isDimmed ? Theme.Opacity.dimmed : 1)
        .frame(width: titleWidth, alignment: .leading)
        .frame(maxHeight: .infinity)
        .clipped()
        .help(lock?.macText ?? "")
        .keyboardRing(isShown: isCurrent(TableCursor.title))
        .overlay(alignment: .trailing) { TableMetrics.line.frame(width: 1) }
    }

    @ViewBuilder var disclosure: some View {
        if row.childCount > 0 {
            Button { actions.toggleExpanded(row) } label: {
                Image(systemName: "chevron.right")
                    .font(.system(size: 9.5, weight: .bold))
                    .foregroundStyle(.tertiary)
                    .rotationEffect(.degrees(row.isExpanded ? 90 : 0))
                    .frame(width: 18, height: 24)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(row.isDimmed)
            .macHelp(Text(
                row.isExpanded ? "collection.tree.collapse" : "collection.tree.expand",
                bundle: .module
            ))
            .accessibilityIdentifier(MacCollectionsIdentifiers.togglePrefix + row.ref.id)
        } else if row.hasDisclosures {
            Color.clear.frame(width: 18)
        }
    }

    var titleButton: some View {
        Button { actions.open(row, nil) } label: {
            HStack(spacing: 8) {
                appearance.badge(of: row.row)
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: title).font(MacTypography.bodyStrong).lineLimit(1).truncationMode(.tail)
                    if let owner = appearance.owner(of: row.row) {
                        Text(verbatim: owner).font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                if row.row.isShared { SharedProjectMark().fixedSize() }
                if let subproject = row.row.subproject {
                    SubprojectChip(
                        name: subproject,
                        tint: (Color(macHex: row.row.subprojectColor) ?? Theme.Colors.appAccent).readable
                    )
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, TableMetrics.cellPadding)
            .frame(maxHeight: .infinity)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .help(row.isDimmed ? Text("collection.tree.context", bundle: .module) : Text(verbatim: title))
        .accessibilityValue(Text(verbatim: level ?? ""))
        .accessibilityHint(row.isDimmed ? Text("collection.tree.context", bundle: .module) : Text(verbatim: ""))
        .accessibilityIdentifier(MacCollectionsIdentifiers.titlePrefix + row.ref.id)
        .draggable(actions.drag(row)) { DragPreview(title: title, isShared: row.row.isShared) }
        .onDragSessionUpdated { session in actions.dragUpdated(session) }
    }

    /// How deep the project lies in the tree; nil where there is none.
    var level: String? {
        guard row.hasDisclosures else { return nil }
        let format = String(localized: "collection.tree.level", bundle: .module)
        return String(format: format, locale: .current, row.depth + 1)
    }

    var openButton: some View {
        Button { actions.open(row, .peek) } label: { Image(systemName: "sidebar.right") }
            .macButton(.rowIcon)
            .macHelp(Text("table.openAside", bundle: .module))
            .padding(.trailing, 4)
            .accessibilityIdentifier(MacCollectionsIdentifiers.openPrefix + row.ref.id)
    }

    var title: String {
        row.row.title.isEmpty ? String(localized: "item.untitled", bundle: .module) : row.row.title
    }

    // MARK: - Values
    func valueCell(_ column: TableColumn) -> some View {
        let cell = cells[column.id] ?? CollectionCell(content: .empty, isEditable: false)
        let isTyping = editing == column.id && column.column.kind.isTextual
        return HStack(spacing: 4) {
            if isTyping {
                InlineTextEditor(
                    label: column.column.name,
                    text: FieldDraft.text(of: cell.content, format: FieldFormat())
                ) { text, original in
                    commit(text, over: original, to: column, holding: cell)
                } end: { actions.endEditing(row, column.id, $0) }
            } else {
                content(of: column, cell)
                Spacer(minLength: 0)
                if isHovering, let origin = cell.origin { OriginMark(origin: origin) }
            }
        }
        .padding(.horizontal, isTyping ? 0 : TableMetrics.cellPadding)
        .frame(width: column.width, alignment: .leading)
        .frame(maxHeight: .infinity)
        .clipped()
        .keyboardRing(isShown: isCurrent(column.id))
        .overlay(alignment: .trailing) { TableMetrics.line.frame(width: 1) }
        .contentShape(.rect)
        .onTapGesture { actions.click(row, column.id) }
        .background {
            if editing == column.id, !column.column.kind.isTextual {
                Color.clear.macPopover(
                    isPresented: isEditing(column),
                    width: FieldEditor.width(for: column.column.kind)
                ) { editor(column) }
            }
        }
        .help(lock.flatMap { column.column.isEditable && !cell.isEditable ? $0.macText : nil }
            ?? tooltip(of: cell.content))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: column.column.name))
        .accessibilityValue(spoken(cell.content))
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { actions.click(row, column.id) }
        .accessibilityIdentifier(MacCollectionsIdentifiers.cellPrefix + row.ref.id + "." + column.id)
    }

    /// The value read out; the mark follows the name of each shared project among its targets.
    func spoken(_ content: FieldContent) -> Text {
        let format = FieldFormat()
        guard case .targets(let targets) = content, targets.contains(where: \.isShared) else {
            return Text(verbatim: format.text(for: content) ?? "")
        }
        let mark = String(localized: "project.shared", bundle: .module)
        let names = targets.map { target in
            let name = format.text(for: .targets([target])) ?? ""
            return target.isShared ? name + ", " + mark : name
        }
        return Text(verbatim: names.joined(separator: ", "))
    }

    @ViewBuilder
    func content(of column: TableColumn, _ cell: CollectionCell) -> some View {
        if column.id == RatingStars.propertyKey, column.column.kind == .number, cell.isEditable {
            let rating = rating(in: cell)
            if rating > 0 || isHovering || cursor == column.id {
                RatingStars(rating: rating) { value in
                    actions.commit(row, .setNumber(propertyKey: column.id, number: value.map(Double.init)))
                }
            }
        } else {
            FieldValueView(propertyKey: column.id, kind: column.column.kind, content: cell.content)
        }
    }

    /// Whether the keyboard is in the cell of the column without editing it.
    func isCurrent(_ column: String) -> Bool { cursor == column && editing != column }

    func isEditing(_ column: TableColumn) -> Binding<Bool> {
        Binding(
            get: { editing == column.id && !column.column.kind.isTextual },
            set: { if !$0, editing == column.id { actions.endEditing(row, column.id, false) } }
        )
    }

    func rating(in cell: CollectionCell) -> Int {
        if case .number(let number) = cell.content { RatingStars.rating(of: number) ?? 0 } else { 0 }
    }

    func commit(_ text: String, over original: String, to column: TableColumn, holding cell: CollectionCell) {
        let edit = FieldDraft.edit(
            saving: text,
            over: original,
            propertyKey: column.id,
            content: cell.content,
            format: FieldFormat()
        )
        edit.map { actions.commit(row, $0) }
    }

    /// The whole value, for a cell that may cut it.
    func tooltip(of content: FieldContent) -> String {
        switch content {
        case .day(let iso): FieldFormat().fullDay(iso)
        case .flag, .empty: ""
        case .link(let url): url
        case .text, .number, .clock, .choices, .targets, .members, .blob: FieldFormat().text(for: content) ?? ""
        }
    }
}

// MARK: - Sticky title
extension View {

    /// Keeps the title of a row in sight while the table is scrolled to the side: it stays at the leading edge, over
    /// the cells that go under it.
    func stickyTitle(fill: Color) -> some View {
        background {
            MacColors.page.overlay { fill }.padding(.leading, -CollectionMetrics.margin)
        }
        .visualEffect { content, geometry in
            content.offset(x: max(CollectionMetrics.margin - geometry.frame(in: .scrollView).minX, 0))
        }
        .zIndex(1)
    }
}

// MARK: - Kinds
extension FieldKind {

    /// Whether the value is typed into the cell itself; the other kinds open a popover or change with the click.
    var isTextual: Bool {
        switch self {
        case .text, .number, .time, .url: true
        case .longText, .select, .multiSelect, .date, .checkbox, .relation, .file, .member: false
        }
    }
}

/// What follows the pointer while rows are dragged.
struct DragPreview: View {

    let title: String
    var isShared = false

    var body: some View {
        HStack(spacing: 4) {
            Text(verbatim: title).lineLimit(1)
            if isShared { SharedProjectMark().fixedSize() }
        }
            .font(MacTypography.bodyStrong)
            .padding(.horizontal, 10)
            .frame(height: MacMetrics.rowHeight)
            .frame(maxWidth: 260)
            .fixedSize(horizontal: true, vertical: false)
            .background(MacColors.floating, in: .rect(cornerRadius: MacMetrics.Radius.row))
    }
}
