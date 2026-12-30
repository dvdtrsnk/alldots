import Foundation

/// The address `alldots://items/<id>` that a mention, a reply and the text of a page use for an item.
public enum ItemLink {

    public static func url(itemId: String) -> URL? {
        URL(string: "alldots://items/\(itemId)")
    }

    /// Nil for the address of anything else.
    public static func itemId(of url: URL) -> String? {
        guard url.scheme?.lowercased() == "alldots", url.host() == "items", url.pathComponents.count == 2 else {
            return nil
        }
        return url.lastPathComponent
    }
}
