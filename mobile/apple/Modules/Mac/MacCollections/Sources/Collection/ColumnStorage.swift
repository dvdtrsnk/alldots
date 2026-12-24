import CoreKit
import Foundation

/// The columns and the layout of each database as the person left them on this Mac.
struct ColumnStorage {

    // MARK: - Dependencies
    var defaults = UserDefaults.standard

    // MARK: - Methods
    private func columnsKey(_ database: String) -> String { "collections.columns." + database }

    private func layoutKey(_ database: String) -> String { "collections.layout." + database }

    func load(for database: String) -> TableColumnPreferences {
        defaults.data(forKey: columnsKey(database))
            .flatMap { try? JSONDecoder().decode(TableColumnPreferences.self, from: $0) } ?? TableColumnPreferences()
    }

    func layout(for database: String) -> CollectionLayout? {
        let name = defaults.string(forKey: layoutKey(database))
        return [CollectionLayout.list, .gallery, .board].first { "\($0)" == name }
    }

    func save(_ layout: CollectionLayout, for database: String?) {
        guard let database else { return }
        defaults.set("\(layout)", forKey: layoutKey(database))
    }

    func save(_ preferences: TableColumnPreferences, for database: String?) {
        guard let database, let data = try? JSONEncoder().encode(preferences) else { return }
        defaults.set(data, forKey: columnsKey(database))
    }
}
