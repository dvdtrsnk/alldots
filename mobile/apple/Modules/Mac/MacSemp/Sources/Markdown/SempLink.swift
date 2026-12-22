import Foundation

/// A link of a reply to an item of the app: `alldots://items/<id>`.
struct SempLink: Equatable {

    // MARK: - Properties
    let itemId: String

    // MARK: - Init
    /// Nil for the address of anything else.
    init?(_ url: URL) {
        guard url.scheme == "alldots", url.host() == "items", url.pathComponents.count == 2 else { return nil }
        itemId = url.lastPathComponent
    }
}
