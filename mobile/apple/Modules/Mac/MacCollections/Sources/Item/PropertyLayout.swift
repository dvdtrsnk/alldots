import CoreKit

/// Which properties of an item its page lists at once, and which wait under "more": the empty ones nobody asks for
/// daily. What the page shows in another way (a cover, stars, notes, a pin) is in neither.
struct PropertyLayout: Equatable {

    // MARK: - Properties
    let primary: [FieldView]
    let more: [FieldView]
    static let notes = "notes"

    // MARK: - Init
    init(_ fields: [FieldView], databaseKey: String?) {
        let elsewhere = Self.shownElsewhere(databaseKey)
        let listed = fields.filter { !elsewhere.contains($0.propertyKey) && !Self.isOfCover($0) }
        let columns = listed.map { CollectionColumn($0) }
        let ordered = TableColumnPreferences().ordered(columns, databaseKey: databaseKey)
        let byKey = Dictionary(listed.map { ($0.propertyKey, $0) }) { first, _ in first }
        let shown = Set(ordered.filter { TableColumnPreferences().isShown($0, databaseKey: databaseKey) }.map(\.id))
        let fields = ordered.compactMap { byKey[$0.propertyKey] }
        primary = fields.filter { shown.contains($0.propertyKey) || $0.content != .empty }
        // The person of a project has no use for the switches a module keeps in it.
        more = databaseKey == DatabaseKey.projects
            ? []
            : fields.filter { !shown.contains($0.propertyKey) && $0.content == .empty }
    }

    private static func shownElsewhere(_ databaseKey: String?) -> Set<String> {
        switch databaseKey {
        case DatabaseKey.projects: ["pinned", "pinnedOrder", "agents", "systemActive"]
        case DatabaseKey.books, DatabaseKey.movies:
            ["status", "rating", "secondaryRating", "sourceUrl", notes, "name"]
        case DatabaseKey.files: ["file"]
        // The photo of a recipe is at the top of its page.
        default: ["photo"]
        }
    }

    /// What Semp keeps about where a cover came from.
    private static func isOfCover(_ field: FieldView) -> Bool {
        field.propertyKey.hasPrefix("cover")
    }
}

// MARK: - Columns
private extension CollectionColumn {

    init(_ field: FieldView) {
        self.init(
            propertyKey: field.propertyKey,
            name: field.name,
            kind: field.kind,
            isSystem: !field.editable && field.origin == nil
        )
    }
}
