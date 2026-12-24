import Foundation

/// The names of collections this run of the app has already seen, so a collection screen that is being pushed can
/// show its title in the navigation bar from the first frame of the push instead of once its first read answers.
/// The overview records the names of its collection rows and a collection screen records its own header; nothing is
/// kept beyond the run.
@MainActor
public enum CollectionTitleHints {

    private static var titles: [String: String] = [:]
    private static var subtitles: [String: String] = [:]
    private static var itemTitles: [String: String] = [:]

    /// Remembers the title of the item `id`, which a list shows in its row before the item screen opens.
    public static func rememberItem(id: String, title: String) {
        if !title.isEmpty { itemTitles[id] = title }
    }

    /// The title the item `id` had when it was last seen.
    public static func itemTitle(id: String) -> String? {
        itemTitles[id]
    }

    /// Remembers `title` under every key that names the collection: its database key, its id or its owner module.
    public static func remember(title: String, subtitle: String? = nil, keys: [String?]) {
        for key in keys.compactMap({ $0 }) where !title.isEmpty {
            titles[key] = title
            if let subtitle { subtitles[key] = subtitle }
        }
    }

    /// The name of the collection `target` shows, if it was seen before.
    public static func title(for target: CollectionTarget) -> String? {
        keys(of: target).lazy.compactMap { titles[$0] }.first
    }

    /// The quick filter that was shown under the title of the collection `target` last time.
    public static func subtitle(for target: CollectionTarget) -> String? {
        keys(of: target).lazy.compactMap { subtitles[$0] }.first
    }

    private static func keys(of target: CollectionTarget) -> [String] {
        switch target {
        case .whole(let databaseKey, let databaseId, _): [databaseKey, databaseId].compactMap { $0 }
        case .ofItem(let databaseKey, _, _, _): [databaseKey]
        case .matching(let databaseKey, let databaseId, _, _, _): [databaseKey, databaseId].compactMap { $0 }
        }
    }
}
