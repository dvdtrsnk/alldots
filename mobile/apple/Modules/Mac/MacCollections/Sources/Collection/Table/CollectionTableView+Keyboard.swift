import MacKit
import SwiftUI

// MARK: - Keyboard
extension CollectionTableView {

    func key(_ press: MacKeyPress, rows: [TableRow], columns: [TableColumn]) -> Bool {
        let refs = rows.map(\.ref)
        let keys = [TableCursor.title] + columns.map(\.id)
        let row = cursor.cell.flatMap { cell in rows.first { $0.ref == cell.row } }
        switch press.key {
        case .upArrow, .downArrow:
            guard !press.isCommand, !press.isControl else { return false }
            let step = press.key == .upArrow ? -1 : 1
            if press.isShift {
                cursor.extend(by: step, in: refs, except: shown.context)
            } else {
                cursor.move(rows: step, columns: 0, in: refs, columns: keys)
            }
        case .leftArrow, .rightArrow:
            guard press.isPlain, cursor.cell != nil else { return false }
            let step = press.key == .leftArrow ? -1 : 1
            if fold(row, step) { return true }
            cursor.move(rows: 0, columns: step, in: refs, columns: keys)
        case .home, .end, .pageUp, .pageDown:
            cursor.move(rows: Self.jump(press.key, of: refs.count), columns: 0, in: refs, columns: keys)
        case .character("a") where press.isCommand: cursor.selectAll(in: refs, except: shown.context)
        case .escape:
            return leave()
        case .return, .space, .tab, .delete, .character:
            guard let cell = cursor.cell, let row else { return false }
            return act(press, on: cell, row: row, rows: rows)
        }
        return true
    }

    private static func jump(_ key: MacKeyPress.Key, of count: Int) -> Int {
        switch key {
        case .home: -count
        case .end: count
        case .pageUp: -15
        case .pageDown: 15
        case .upArrow, .downArrow, .leftArrow, .rightArrow, .return, .escape, .space, .tab, .delete, .character: 0
        }
    }

    /// → opens and ← closes a project with projects under it while the cursor is on its title.
    func fold(_ row: TableRow?, _ step: Int) -> Bool {
        guard let row, cursor.cell?.column == TableCursor.title, row.childCount > 0, !row.isDimmed,
            row.isExpanded == (step < 0)
        else { return false }
        page.send(.tree(.toggleExpanded(projectId: row.ref.id)))
        return true
    }

    /// Escape lets go of the selection first and of the cell after that.
    func leave() -> Bool {
        if !cursor.selected.isEmpty {
            cursor.clearSelection()
        } else if cursor.cell != nil {
            cursor.place(at: nil)
        } else {
            return false
        }
        return true
    }

    func act(_ press: MacKeyPress, on cell: TableCursor.Cell, row: TableRow, rows: [TableRow]) -> Bool {
        let ids = cursor.targets(of: row.ref, in: rows.map(\.ref))
        switch press.key {
        case .return where press.isCommand: page.open(row.row, press.isShift ? .newTab : .backgroundTab)
        case .return where press.isOption: page.open(row.row, .peek)
        case .return where cell.column == TableCursor.title: page.open(row.row, nil)
        case .return: edit(cell, row: row)
        case .space where press.isPlain: page.look(row.row)
        case .character("x") where press.isPlain: cursor.toggle(row.ref)
        case .character("r") where press.isPlain:
            startEditing(TableCursor.Cell(row: row.ref, column: TableCursor.title))
        case .character("c") where press.isCommand: copy(cell, row: row)
        case .delete where press.isCommand || cursor.isInSelection(row.ref): page.delete(ids, row.row.title)
        case .delete: clear(cell, row: row)
        case .character(let key) where press.isPlain && isRating(cell, row: row):
            guard let stars = Int(String(key)), (0...RatingStars.maximum).contains(stars) else { return false }
            commit(.setNumber(propertyKey: cell.column, number: stars == 0 ? nil : Double(stars)), row: row)
        case .upArrow, .downArrow, .leftArrow, .rightArrow, .escape, .space, .tab, .home, .end, .pageUp,
             .pageDown, .character: return false
        }
        return true
    }

    /// Whether the cell holds stars the person may set, which the keys 1 to 5 do and 0 takes away.
    func isRating(_ cell: TableCursor.Cell, row: TableRow) -> Bool {
        cell.column == RatingStars.propertyKey && table.cells[row.ref.id]?[cell.column]?.isEditable == true
            && row.row.mayEdit(cell.column)
            && table.columns.contains { $0.propertyKey == cell.column && $0.kind == .number }
    }

    func copy(_ cell: TableCursor.Cell, row: TableRow) {
        let text = cell.column == TableCursor.title
            ? row.row.title
            : (table.cells[row.ref.id]?[cell.column]).flatMap { FieldFormat().text(for: $0.content) }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text ?? "", forType: .string)
    }

    /// Empties the value under the cursor, where its kind can be empty and the person may change it.
    func clear(_ cell: TableCursor.Cell, row: TableRow) {
        guard
            let column = table.columns.first(where: { $0.propertyKey == cell.column }),
            let held = table.cells[row.ref.id]?[cell.column], held.isEditable, held.content != .empty,
            row.row.mayEdit(cell.column)
        else { return }
        let key = column.propertyKey
        switch column.kind {
        case .text, .longText, .url, .date, .time: commit(.setText(propertyKey: key, text: ""), row: row)
        case .number: commit(.setNumber(propertyKey: key, number: nil), row: row)
        case .select, .multiSelect: commit(.setChoices(propertyKey: key, keys: []), row: row)
        case .checkbox: commit(.setFlag(propertyKey: key, isOn: false), row: row)
        case .relation, .file, .member: break
        }
    }
}
