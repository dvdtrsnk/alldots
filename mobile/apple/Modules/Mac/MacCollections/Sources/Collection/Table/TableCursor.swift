/// Where the person is in a table: the cell the keyboard is on and the rows that are selected. The arrows move the
/// cell; ⇧ with ↑ ↓ and clicks with ⌘ and ⇧ select rows, as in a list of the Finder. A row that only shows where a
/// found one belongs is not selected with others, so that a change of many leaves alone what was not searched for.
/// It is a value: the page keeps it in `@State` and tells it the rows and the columns in their order with every call.
struct TableCursor: Equatable {

    // MARK: - Cell
    struct Cell: Hashable {

        var row: RowRef
        /// The key of the property; the title's is `TableCursor.title`.
        var column: String
    }

    // MARK: - Properties
    static let title = TableColumnPreferences.title
    private(set) var cell: Cell?
    private(set) var selected: Set<RowRef> = []
    /// The row a range starts from.
    private var anchor: RowRef?

    // MARK: - Reading
    /// The items a change of `row` is for: all selected ones when it is among them, else it alone.
    func targets(of row: RowRef, in rows: [RowRef]) -> [String] {
        guard isInSelection(row) else { return [row.id] }
        return ids(in: rows)
    }

    /// Whether a key on `row` is for several selected rows; the cell can stand beside them.
    func isInSelection(_ row: RowRef) -> Bool { selected.count > 1 && selected.contains(row) }

    /// The selected items in the order of the table, each once.
    func ids(in rows: [RowRef]) -> [String] {
        var seen = Set<String>()
        return rows.filter { selected.contains($0) && seen.insert($0.id).inserted }.map(\.id)
    }

    // MARK: - Moving
    mutating func place(at cell: Cell?) {
        self.cell = cell
        anchor = cell?.row
        if let row = cell?.row, !selected.contains(row) { selected = [] }
    }

    /// Moves the cell; without one it starts at the first or the last row. It stops at the edges.
    mutating func move(rows down: Int, columns right: Int, in rows: [RowRef], columns: [String]) {
        guard !rows.isEmpty, !columns.isEmpty else { return }
        guard let cell, let row = rows.firstIndex(of: cell.row) else {
            // The first press lands on the end it comes from; one over all rows, Home or End, on the end it goes to.
            let isJump = abs(down) >= rows.count
            let start = (down > 0) == isJump ? rows[rows.count - 1] : rows[0]
            return place(at: Cell(row: start, column: columns[0]))
        }
        let column = columns.firstIndex(of: cell.column) ?? 0
        place(at: Cell(
            row: rows[min(max(row + down, 0), rows.count - 1)],
            column: columns[min(max(column + right, 0), columns.count - 1)]
        ))
        selected = []
    }

    /// Moves the row and selects from the row the selection began at.
    mutating func extend(by steps: Int, in rows: [RowRef], except context: Set<RowRef> = []) {
        guard let cell, let index = rows.firstIndex(of: cell.row) else {
            return move(rows: steps, columns: 0, in: rows, columns: [Self.title])
        }
        let target = rows[min(max(index + steps, 0), rows.count - 1)]
        let start = anchor ?? cell.row
        self.cell = Cell(row: target, column: cell.column)
        select(from: start, to: target, in: rows, except: context)
    }

    // MARK: - Selecting
    mutating func toggle(_ row: RowRef) {
        if selected.contains(row) { selected.remove(row) } else { selected.insert(row) }
        anchor = row
        cell = Cell(row: row, column: cell?.column ?? Self.title)
    }

    /// Selects from the last row touched to `row`.
    mutating func select(to row: RowRef, in rows: [RowRef], except context: Set<RowRef> = []) {
        guard let anchor else { return toggle(row) }
        select(from: anchor, to: row, in: rows, except: context)
        cell = Cell(row: row, column: cell?.column ?? Self.title)
    }

    mutating func selectAll(in rows: [RowRef], except context: Set<RowRef> = []) {
        selected = Set(rows).subtracting(context)
        anchor = rows.first
    }

    mutating func clearSelection() { selected = [] }

    /// Leaves the rows that are gone; the cell of one that is gone goes with its item to another section, or else to
    /// the row that took its place.
    mutating func follow(from old: [RowRef], to rows: [RowRef]) {
        let present = Set(rows)
        selected.formIntersection(present)
        if let anchor, !present.contains(anchor) { self.anchor = nil }
        guard let lost = cell, !present.contains(lost.row) else { return }
        let next = rows.first { $0.id == lost.row.id }
            ?? old.firstIndex(of: lost.row).flatMap { old[$0...].first(where: present.contains) } ?? rows.last
        cell = next.map { Cell(row: $0, column: lost.column) }
    }

    private mutating func select(
        from start: RowRef,
        to end: RowRef,
        in rows: [RowRef],
        except context: Set<RowRef>
    ) {
        guard let first = rows.firstIndex(of: start), let last = rows.firstIndex(of: end) else { return }
        anchor = start
        selected = Set(rows[min(first, last)...max(first, last)]).subtracting(context)
    }
}
