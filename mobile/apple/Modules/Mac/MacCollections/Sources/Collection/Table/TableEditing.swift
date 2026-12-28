/// The cell of a table that is being edited. It differs from the cursor's only while the cursor has moved on.
///
/// The editor of a cell says that it closed also when that is because the editing began in another cell or went on with
/// the item in another section, so only the cell being edited can end it.
struct TableEditing: Equatable {

    // MARK: - Properties
    private(set) var cell: TableCursor.Cell?

    // MARK: - Methods
    mutating func begin(at cell: TableCursor.Cell) { self.cell = cell }

    /// The editor of `ended` closed; answers whether that ended the editing.
    mutating func end(of ended: TableCursor.Cell) -> Bool {
        guard cell == ended else { return false }
        cell = nil
        return true
    }

    /// The table shows `rows` now, and `cursor` follows them already: an edit that moves the item to another section
    /// goes on there.
    mutating func follow(_ cursor: TableCursor.Cell?, in rows: [RowRef]) {
        guard let edited = cell, !rows.contains(edited.row) else { return }
        cell = cursor.flatMap { $0.row.id == edited.row.id ? .init(row: $0.row, column: edited.column) : nil }
    }
}
