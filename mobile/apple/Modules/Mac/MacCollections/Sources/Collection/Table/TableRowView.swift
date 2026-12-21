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
    /// Saves an edit of the cell and says whether the editing goes on, in the next cell for Tab.
    let commit: (TableRow, ItemAction.Edit) -> Void
    let endEditing: (Bool) -> Void
    let drag: (TableRow) -> CollectionItemDrag
}

/// One item of the table: the box that selects it, its title and a cell for each column. It draws anew only when what
/// it shows changed, so a table of many rows stays quick while one of them is edited.
struct TableRowView<Editor: View>: View, Equatable {

    // MARK: - Dependencies
    let row: TableRow
    let cells: [String: CollectionCell]
    let columns: [TableColumn]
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
    let actions: TableRowActions
    /// The popover that edits the cell of a column.
    let editor: (TableColumn) -> Editor

    // MARK: - State
    @State private var isHovering = false

    // MARK: - Equatable
    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.row == rhs.row && lhs.cells == rhs.cells && lhs.columns == rhs.columns && lhs.titleWidth == rhs.titleWidth
            && lhs.appearance == rhs.appearance && lhs.isSelected == rhs.isSelected
            && lhs.isSelecting == rhs.isSelecting && lhs.cursor == rhs.cursor && lhs.editing == rhs.editing
            && lhs.isTargeted == rhs.isTargeted
    }

    // MARK: - Body
    var body: some View {
        HStack(spacing: 0) {
            selectionBox
            titleCell
            ForEach(columns) { column in valueCell(column) }
            Spacer(minLength: 0)
        }
        .frame(height: TableMetrics.rowHeight)
        .background(fill)
        .overlay(alignment: .bottom) {
            Rectangle().fill(TableMetrics.line).frame(height: 1).padding(.leading, TableMetrics.gutter)
        }
        .overlay {
            if isTargeted {
                RoundedRectangle(cornerRadius: 5).strokeBorder(Theme.Colors.appAccent, lineWidth: 1.5)
                    .padding(.leading, TableMetrics.gutter - 4)
            }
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
        if isTargeted || isSelected { return Theme.Colors.appAccent.opacity(0.13) }
        return Color.primary.opacity(isHovering ? 0.03 : 0)
    }

    var selectionBox: some View {
        Button { actions.toggleSelection(row) } label: {
            CheckMark(isOn: isSelected)
                .frame(width: TableMetrics.gutter - 8, height: TableMetrics.rowHeight)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .opacity(isHovering || isSelecting ? 1 : 0)
        .frame(width: TableMetrics.gutter, alignment: .leading)
        .accessibilityLabel(Text("table.select", bundle: .module))
        .accessibilityIdentifier(MacCollectionsIdentifiers.selectPrefix + row.ref.id)
    }

    // MARK: - Title
    var titleCell: some View {
        HStack(spacing: 0) {
            disclosure
            if editing == TableCursor.title {
                InlineTextEditor(text: row.row.title, isTrailing: false) { text in
                    actions.commit(row, .rename(text))
                } end: { actions.endEditing($0) }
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
        .overlay { cursorRing(TableCursor.title) }
        .overlay(alignment: .trailing) { Rectangle().fill(TableMetrics.line).frame(width: 1) }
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
            .accessibilityLabel(Text(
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
                Text(verbatim: title).font(MacTypography.bodyStrong).lineLimit(1).truncationMode(.tail)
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
        .accessibilityIdentifier(MacCollectionsIdentifiers.titlePrefix + row.ref.id)
        .draggable(actions.drag(row)) { DragPreview(title: title) }
    }

    var openButton: some View {
        Button { actions.open(row, .peek) } label: { Image(systemName: "sidebar.right") }
            .buttonStyle(.macIcon)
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
        return HStack(spacing: 4) {
            if editing == column.id, column.column.kind.isTextual {
                InlineTextEditor(
                    text: FieldDraft.text(of: cell.content, format: FieldFormat()),
                    isTrailing: false
                ) { text in commit(text, to: column, holding: cell) } end: { actions.endEditing($0) }
            } else {
                content(of: column, cell)
                Spacer(minLength: 0)
                if isHovering, let origin = cell.origin { OriginMark(origin: origin) }
            }
        }
        .padding(.horizontal, editing == column.id && column.column.kind.isTextual ? 0 : TableMetrics.cellPadding)
        .frame(width: column.width, alignment: .leading)
        .frame(maxHeight: .infinity)
        .clipped()
        .overlay { cursorRing(column.id) }
        .overlay(alignment: .trailing) { Rectangle().fill(TableMetrics.line).frame(width: 1) }
        .contentShape(.rect)
        .onTapGesture { actions.click(row, column.id) }
        .background {
            if editing == column.id, !column.column.kind.isTextual {
                Color.clear.popover(isPresented: isEditing(column), arrowEdge: .bottom) { editor(column) }
            }
        }
        .help(tooltip(of: cell.content))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: column.column.name))
        .accessibilityValue(Text(verbatim: FieldFormat().text(for: cell.content) ?? ""))
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { actions.click(row, column.id) }
        .accessibilityIdentifier(MacCollectionsIdentifiers.cellPrefix + row.ref.id + "." + column.id)
    }

    @ViewBuilder
    func content(of column: TableColumn, _ cell: CollectionCell) -> some View {
        if column.id == RatingStars.propertyKey, column.column.kind == .number, cell.isEditable {
            let rating = rating(in: cell)
            if rating > 0 || isHovering {
                RatingStars(rating: rating) { value in
                    actions.commit(row, .setNumber(propertyKey: column.id, number: value.map(Double.init)))
                }
            }
        } else {
            FieldValueView(propertyKey: column.id, kind: column.column.kind, content: cell.content)
        }
    }

    @ViewBuilder
    func cursorRing(_ column: String) -> some View {
        if cursor == column, editing != column {
            RoundedRectangle(cornerRadius: 3)
                .strokeBorder(Theme.Colors.appAccent.opacity(0.75), lineWidth: 1.5)
                .allowsHitTesting(false)
        }
    }

    func isEditing(_ column: TableColumn) -> Binding<Bool> {
        Binding(
            get: { editing == column.id && !column.column.kind.isTextual },
            set: { if !$0, editing == column.id { actions.endEditing(false) } }
        )
    }

    func rating(in cell: CollectionCell) -> Int {
        if case .number(let number) = cell.content { RatingStars.rating(of: number) ?? 0 } else { 0 }
    }

    func commit(_ text: String, to column: TableColumn, holding cell: CollectionCell) {
        let edit = FieldDraft.edit(
            saving: text,
            propertyKey: column.id,
            kind: column.column.kind,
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
        default: FieldFormat().text(for: content) ?? ""
        }
    }
}

// MARK: - Kinds
extension FieldKind {

    /// Whether the value is typed into the cell itself; the other kinds open a popover or change with the click.
    var isTextual: Bool {
        switch self {
        case .text, .number, .time, .url: true
        case .longText, .select, .multiSelect, .date, .checkbox, .relation, .file: false
        }
    }
}

/// The text of a cell while it is edited in place: Return and leaving the field save it, Escape does not, Tab saves it
/// and goes on to the next cell.
struct InlineTextEditor: View {

    // MARK: - Dependencies
    let text: String
    let isTrailing: Bool
    let save: (String) -> Void
    /// Ends the editing; true for Tab.
    let end: (Bool) -> Void

    // MARK: - State
    @State private var draft = ""
    @State private var isDone = false
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        TextField(text: $draft) { EmptyView() }
            .textFieldStyle(.plain)
            .font(MacTypography.body)
            .multilineTextAlignment(isTrailing ? .trailing : .leading)
            .focused($isFocused)
            .padding(.horizontal, TableMetrics.cellPadding)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color(nsColor: .textBackgroundColor))
            .overlay { RoundedRectangle(cornerRadius: 3).strokeBorder(Theme.Colors.appAccent, lineWidth: 2) }
            .onAppear {
                draft = text
                isFocused = true
            }
            .onSubmit { finish(saving: true) }
            .onKeyPress(.tab) { finish(saving: true, goingOn: true); return .handled }
            .onExitCommand { finish(saving: false) }
            .onChange(of: isFocused) { _, isFocused in if !isFocused { finish(saving: true) } }
            .accessibilityIdentifier(MacCollectionsIdentifiers.cellEditor)
    }

    private func finish(saving: Bool, goingOn: Bool = false) {
        guard !isDone else { return }
        isDone = true
        if saving, draft != text { save(draft) }
        end(goingOn)
    }
}

/// What follows the pointer while rows are dragged.
struct DragPreview: View {

    let title: String

    var body: some View {
        Text(verbatim: title)
            .font(MacTypography.bodyStrong)
            .lineLimit(1)
            .padding(.horizontal, 10)
            .frame(height: 28)
            .frame(maxWidth: 260)
            .fixedSize(horizontal: true, vertical: false)
            .background(.background, in: .rect(cornerRadius: MacMetrics.Radius.small))
    }
}
