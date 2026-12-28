import CoreKit

/// A row of the table: an item in one of its sections. A project of two areas is a row in each.
struct RowRef: Hashable, Sendable {

    let section: String
    let id: String
}

/// One row as it is drawn, nested when the collection is the tree of the projects.
struct TableRow: Equatable, Identifiable {

    let ref: RowRef
    let row: CollectionRow
    /// The key of the section, which a move between sections names.
    let sectionKey: String
    var depth = 0
    var childCount = 0
    var isExpanded = false
    var isDimmed = false
    var hasParent = false
    /// Whether the rows of the section keep the room of a disclosure triangle, so that their titles line up.
    var hasDisclosures = false

    var id: RowRef { ref }
}

/// One line of the table from top to bottom: a heading, an item, or the row that adds one.
enum TableLine: Equatable, Identifiable {

    case section(CollectionSection)
    case row(TableRow)

    var id: String {
        switch self {
        case .section(let section): "section:" + section.id
        case .row(let row): "row:" + row.ref.section + ":" + row.ref.id
        }
    }
}

// MARK: - Rows of lines
extension TableLine {

    var row: TableRow? { if case .row(let row) = self { row } else { nil } }
}

// MARK: - Lines
extension [CollectionSection] {

    /// The lines of the table. The sections of a list ordered by its titles are letters, which the order of a table
    /// says already, so its rows follow one another without headings.
    func lines(collapsed: Set<String>) -> [TableLine] {
        flatMap { section -> [TableLine] in
            let rows = section.tableRows.map(TableLine.row)
            guard section.hasHeading else { return rows }
            return [.section(section)] + (collapsed.contains(section.id) ? [] : rows)
        }
    }
}

// MARK: - Rows
extension CollectionSection {

    var hasHeading: Bool { kind != .none && kind != .letter }

    var tableRows: [TableRow] {
        guard !tree.isEmpty else {
            return rows.map { TableRow(ref: RowRef(section: id, id: $0.id), row: $0, sectionKey: key) }
        }
        let hasDisclosures = tree.contains { $0.childCount > 0 }
        return tree.map { node in
            TableRow(
                ref: RowRef(section: id, id: node.id),
                row: node.row,
                sectionKey: key,
                depth: node.depth,
                childCount: node.childCount,
                isExpanded: node.expanded,
                isDimmed: node.dimmed,
                hasParent: node.hasParent,
                hasDisclosures: hasDisclosures
            )
        }
    }
}

// MARK: - Count
extension CollectionState {

    /// How many rows are loaded, one in several sections counted in each.
    var loadedCount: Int { sections.reduce(0) { $0 + $1.rows.count } }
}
