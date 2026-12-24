import CoreKit
import Foundation

/// A column of the table as it is drawn.
struct TableColumn: Equatable, Identifiable {

    let column: CollectionColumn
    let width: CGFloat

    var id: String { column.propertyKey }
}

/// What the person changed about the columns of one database on this Mac: their widths, their order and which show.
struct TableColumnPreferences: Codable, Equatable {

    // MARK: - Properties
    var widths: [String: CGFloat] = [:]
    /// The keys in the order the person gave them; a column that is not named follows in its default place.
    var order: [String] = []
    /// Which columns the person showed or hid; a column that is not named shows or not by default.
    var shown: [String: Bool] = [:]

    // MARK: - Constants
    /// The key of the title's width among the others.
    static let title = "#title"
    static let minimumWidth: CGFloat = 56
    static let maximumWidth: CGFloat = 900
}

// MARK: - Layout
extension TableColumnPreferences {

    /// The columns to draw, in their order.
    func visible(of columns: [CollectionColumn], databaseKey: String?) -> [TableColumn] {
        ordered(columns, databaseKey: databaseKey)
            .filter { isShown($0, databaseKey: databaseKey) }
            .map { TableColumn(column: $0, width: width(of: $0)) }
    }

    /// Every column in the order the table and the menu of the columns list them.
    func ordered(_ columns: [CollectionColumn], databaseKey: String?) -> [CollectionColumn] {
        let preferred = order.isEmpty ? TableDefaults.order(for: databaseKey) : order
        let rank = Dictionary(preferred.enumerated().map { ($1, $0) }) { first, _ in first }
        return columns.enumerated()
            .sorted { (rank[$0.element.id] ?? .max, $0.offset) < (rank[$1.element.id] ?? .max, $1.offset) }
            .map(\.element)
    }

    func isShown(_ column: CollectionColumn, databaseKey: String?) -> Bool {
        shown[column.propertyKey] ?? TableDefaults.shows(column, databaseKey: databaseKey)
    }

    func width(of column: CollectionColumn) -> CGFloat {
        widths[column.propertyKey] ?? TableDefaults.width(of: column)
    }

    var titleWidth: CGFloat { widths[Self.title] ?? TableDefaults.titleWidth }

    // MARK: - Changing
    mutating func resize(_ key: String, to width: CGFloat) {
        widths[key] = min(max(width, key == Self.title ? 140 : Self.minimumWidth), Self.maximumWidth).rounded()
    }

    /// Puts the column `key` before `target`, or last for nil, among the `columns` shown now.
    mutating func move(_ key: String, before target: String?, among columns: [CollectionColumn]) {
        guard key != target else { return }
        var keys = columns.map(\.propertyKey).filter { $0 != key }
        keys.insert(key, at: target.flatMap(keys.firstIndex(of:)) ?? keys.count)
        order = keys
    }

    /// Moves the column `key` one place to the left (-1) or to the right (1) among the ones in sight, `shown`.
    mutating func move(_ key: String, by step: Int, shown: [String], among columns: [CollectionColumn]) {
        guard let index = shown.firstIndex(of: key), shown.indices.contains(index + step) else { return }
        // To the right it goes behind its neighbour, which is before the one after that.
        let target = step < 0 ? index + step : index + step + 1
        move(key, before: shown.indices.contains(target) ? shown[target] : nil, among: columns)
    }
}

/// How the columns of a database start.
private enum TableDefaults {

    static let titleWidth: CGFloat = 300

    /// The columns that matter in each database, first to last.
    private static let orders: [String: [String]] = [
        "projects": ["status", "date", "tags", "company", "people", "pinned"],
        "people": ["relationship", "companies", "birthday", "emails", "phones", "projects", "contact"],
        "companies": ["web", "ico", "projects", "people"],
        "events": ["date", "timeFrom", "timeTo", "place", "project", "people", "company", "type"],
        "files": ["type", "date", "file", "projects", "companies"],
        "healthRecords": ["type", "date", "subject", "status", "tags", "projects"],
        "books": ["author", "year", "status", "rating"],
        "movies": ["type", "year", "status", "rating", "secondaryRating"],
        "recipes": ["category", "prepMinutes", "servings", "favorite", "sourceUrl"],
        "tasks": ["status", "date", "timeFrom", "timeTo", "project", "people", "flagged", "description"],
        "emails": ["sender", "date", "recipients", "read", "flagged"],
        "journal": ["type", "period", "project"],
        "transcripts": ["date", "status", "project", "people", "company", "link"]
    ]

    static func order(for databaseKey: String?) -> [String] {
        databaseKey.flatMap { orders[$0] } ?? []
    }

    /// A known database shows the columns named for it; any other every property the person fills in.
    static func shows(_ column: CollectionColumn, databaseKey: String?) -> Bool {
        if let order = databaseKey.flatMap({ orders[$0] }) { return order.contains(column.propertyKey) }
        return !column.isSystem
    }

    static func width(of column: CollectionColumn) -> CGFloat {
        switch column.kind {
        case .checkbox: 84
        case .number: column.propertyKey == RatingStars.propertyKey ? 128 : 96
        case .time: 84
        case .date: 122
        case .select: 134
        case .multiSelect: 168
        case .relation, .member: 190
        case .text, .url: 180
        case .longText: 210
        case .file: 220
        }
    }
}
