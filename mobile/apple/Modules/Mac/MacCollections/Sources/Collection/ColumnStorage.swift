import CoreKit
import Foundation

/// The columns and the layout of each database as the person left them on this Mac.
enum ColumnStorage {

    private static func key(_ database: String) -> String { "collections.columns." + database }

    static func load(for database: String) -> TableColumnPreferences {
        UserDefaults.standard.data(forKey: key(database))
            .flatMap { try? JSONDecoder().decode(TableColumnPreferences.self, from: $0) } ?? TableColumnPreferences()
    }

    static func layout(for database: String) -> CollectionLayout? {
        let name = UserDefaults.standard.string(forKey: "collections.layout." + database)
        return [CollectionLayout.list, .gallery, .board].first { "\($0)" == name }
    }

    static func keep(_ layout: CollectionLayout, for database: String?) {
        guard let database else { return }
        UserDefaults.standard.set("\(layout)", forKey: "collections.layout." + database)
    }

    static func save(_ preferences: TableColumnPreferences, for database: String?) {
        guard let database, let data = try? JSONEncoder().encode(preferences) else { return }
        UserDefaults.standard.set(data, forKey: key(database))
    }
}
