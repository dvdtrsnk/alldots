import CoreKit
import MacKit
import SwiftUI

// MARK: - Editing
extension CollectionTableView {

    func actions(rows: [TableRow], columns: [TableColumn]) -> TableRowActions {
        TableRowActions(
            open: { row, disposition in open(row, disposition, rows: rows) },
            click: { row, column in click(row, column, rows: rows) },
            toggleSelection: { row in
                keyboard.take()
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
        keyboard.take()
        cursor.place(at: TableCursor.Cell(row: row.ref, column: TableCursor.title))
        page.open(row.row, disposition)
    }

    func click(_ row: TableRow, _ column: String, rows: [TableRow]) {
        keyboard.take()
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
