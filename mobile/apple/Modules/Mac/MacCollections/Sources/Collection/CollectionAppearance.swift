import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// How the items of one collection are drawn: the tint of its database, the shape and the text of their marks.
struct CollectionAppearance: Equatable {

    // MARK: - Properties
    let databaseKey: String?
    let color: String?
    /// The tenant of the page.
    var spaceId: String? = nil
    /// The rows that are copies of health records, by item id.
    var sharedRecords: [String: SharedRecord] = [:]

    // MARK: - Drawing
    var baseTint: Color { Color(macHex: color) ?? Theme.Colors.appAccent }

    /// The tint of an item: its own colour, else its status', else the database's.
    func tint(of row: CollectionRow) -> Color {
        Color(macHex: row.color) ?? Color(macHex: row.group?.color) ?? baseTint
    }

    @MainActor
    func badge(of row: CollectionRow, size: CGFloat = 20) -> ItemBadge {
        ItemBadge(
            title: row.title,
            tint: tint(of: row),
            isRound: DatabaseKey.isRound(databaseKey),
            label: databaseKey == DatabaseKey.files ? ItemBadge.fileLabel(type: row.fileType, name: row.title) : nil,
            size: size
        )
    }

    /// The second line of `row`: whose the record is, when it is somebody else's, and what it is.
    func subtitle(of row: CollectionRow) -> String {
        [owner(of: row), FieldFormat().subtitle(row.subtitle)]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
    }

    /// Whom the health record of `row` belongs to, when it is somebody else.
    func owner(of row: CollectionRow) -> String? {
        sharedRecords[row.id].flatMap { $0.mine ? nil : $0.displayName }
    }

    func sempTarget(of row: CollectionRow) -> SempTarget {
        let meta = subtitle(of: row)
        return .item(
            id: row.id, title: row.title, databaseKey: databaseKey, meta: meta.isEmpty ? nil : meta,
            spaceId: itemTenant(row.spaceId, databaseKey: databaseKey, in: spaceId)
        )
    }
}

// MARK: - Sections
extension CollectionSection {

    /// The heading in words: a value, a day or a month, or the server's own wording for the past and for no value.
    func title(format: FieldFormat = FieldFormat()) -> String {
        switch kind {
        case .none: ""
        case .option, .past: label
        case .noValue: label.isEmpty ? String(localized: "section.noValue", bundle: .module) : label
        case .unsorted: String(localized: "section.unsorted", bundle: .module)
        case .day: format.day(key)
        case .month: format.month(key).capitalizedFirst
        case .letter: key
        }
    }
}

// MARK: - Text
extension String {

    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}
