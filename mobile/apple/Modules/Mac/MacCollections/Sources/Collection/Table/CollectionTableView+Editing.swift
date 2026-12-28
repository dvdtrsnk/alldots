import CoreKit
import MacKit
import SwiftUI

// MARK: - Editing
extension CollectionTableView {

    /// The session of the row's item, in the row's tenant.
    func session(of row: TableRow) -> ItemSessions.Session? {
        sessions.session(
            row.ref.id,
            databaseKey: databaseKey,
            spaceId: itemTenant(row.row.spaceId, databaseKey: databaseKey, in: page.spaceId),
            models: models
        )
    }

    var actions: TableRowActions {
        TableRowActions(
            open: { row, disposition in open(row, disposition) },
            click: { row, column in click(row, column) },
            toggleSelection: { row in
                keyboard.take()
                if NSEvent.modifierFlags.contains(.shift) {
                    cursor.select(to: row.ref, in: shown.refs, except: shown.context)
                } else {
                    cursor.toggle(row.ref)
                }
            },
            toggleExpanded: { page.send(.tree(.toggleExpanded(projectId: $0.ref.id))) },
            commit: { row, edit in commit(edit, row: row) },
            endEditing: { row, column, goesOn in
                endEditing(of: TableCursor.Cell(row: row.ref, column: column), goingOn: goesOn)
            },
            drag: { row in dragState.lift(drag(of: row, rows: shown.rows)) },
            dragUpdated: dragState.follow
        )
    }

    func open(_ row: TableRow, _ disposition: MacDisposition?) {
        if NSEvent.modifierFlags.contains(.shift), !NSEvent.modifierFlags.contains(.command) {
            return cursor.select(to: row.ref, in: shown.refs, except: shown.context)
        }
        keyboard.take()
        cursor.place(at: TableCursor.Cell(row: row.ref, column: TableCursor.title))
        page.open(row.row, disposition)
    }

    func click(_ row: TableRow, _ column: String) {
        keyboard.take()
        let flags = NSEvent.modifierFlags
        if flags.contains(.command) { return cursor.toggle(row.ref) }
        if flags.contains(.shift) { return cursor.select(to: row.ref, in: shown.refs, except: shown.context) }
        edit(TableCursor.Cell(row: row.ref, column: column), row: row)
    }

    /// Changes a checkbox, opens a file, starts typing into a text or opens the popover of anything else.
    func edit(_ target: TableCursor.Cell, row: TableRow) {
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
            commit(.setFlag(propertyKey: column.propertyKey, isOn: !isOn), row: row)
        case .number where column.propertyKey == RatingStars.propertyKey: break
        case .text, .longText, .number, .select, .multiSelect, .date, .time, .checkbox, .relation, .url:
            // A link to the source is restored or cut in the editor, which one who can only read has no use for.
            let hasOrigin = !row.row.readOnly && cell.origin != nil && !column.kind.isTextual
            if cell.isEditable || hasOrigin { startEditing(target) }
        // Members are of a space, which the Mac has no pages of.
        case .member: break
        }
    }

    func startEditing(_ cell: TableCursor.Cell) {
        let row = shown.rows.first { $0.ref == cell.row }
        // The name of a locked event is its calendar's.
        if cell.column == TableCursor.title, row?.row.mayEdit("title") == false || table.locks[cell.row.id] != nil {
            return
        }
        if editing.cell?.row != cell.row {
            // The relation, the tags and the origin of a value are changed through the item itself.
            _ = row.flatMap(session)
        }
        cursor.place(at: cell)
        editing.begin(at: cell)
    }

    func endEditing(of ended: TableCursor.Cell, goingOn: Bool) {
        guard editing.end(of: ended), goingOn, let cell = cursor.cell,
            let row = shown.rows.first(where: { $0.ref == cell.row }) else { return }
        let keys = [TableCursor.title] + shown.columns.map(\.id)
        guard let index = keys.firstIndex(of: cell.column) else { return }
        let next = keys[(index + 1)...].first { key in
            table.cells[row.ref.id]?[key]?.isEditable != false
                && table.columns.contains { $0.propertyKey == key && $0.isEditable && $0.kind != .checkbox }
        }
        guard let next else { return }
        edit(TableCursor.Cell(row: cell.row, column: next), row: row)
    }

    func commit(_ edit: ItemAction.Edit, row: TableRow) {
        let ids = cursor.targets(of: row.ref, in: shown.refs)
        if case .rename(let title, let shown) = edit {
            let id = row.ref.id
            let typedOver = shown.map { [id: $0] } ?? [:]
            page.send(.table(.setText(itemIds: [id], propertyKey: table.titleKey, text: title, shown: typedOver)))
        } else {
            page.edit(edit, of: ids, on: row.ref.id)
        }
    }

    @ViewBuilder
    func editor(of row: TableRow, _ column: TableColumn) -> some View {
        if
            let cell = table.cells[row.ref.id]?[column.id],
            let session = session(of: row) {
            FieldEditor(
                field: FieldView(cell, of: column.column),
                fields: table.columns.compactMap { other in
                    table.cells[row.ref.id]?[other.propertyKey].map { FieldView($0, of: other) }
                },
                store: session.store,
                save: session.save,
                commit: { commit($0, row: row) },
                tenant: itemTenant(row.row.spaceId, databaseKey: databaseKey, in: page.spaceId),
                close: { endEditing(of: TableCursor.Cell(row: row.ref, column: column.id), goingOn: false) }
            )
        }
    }
}
