import CoreKit
import Foundation
import MacKit

/// The links a note can hold: to things of Alldots, which open in the app, and to addresses the system opens.
enum NoteLink {

    /// What of Alldots `url` leads to from a note of the tenant `spaceId`; nil for any other address.
    static func destination(_ url: URL, in spaceId: String?) -> MacDestination? {
        guard url.scheme?.lowercased() == "alldots", let id = url.pathComponents.last, id != "/" else { return nil }
        switch url.host()?.lowercased() {
        case "items": return .item(id: id, databaseKey: nil, spaceId: spaceId)
        case "page": return .note(itemId: id, spaceId: spaceId)
        default: return nil
        }
    }

    /// The page of an item on the way to a subpage.
    static func destination(_ step: NoteEditorPathStep, in spaceId: String?) -> MacDestination {
        // The diary is the person's own.
        if let page = step.journalPage { return .journal(page) }
        if step.databaseKey == "pages" { return .note(itemId: step.itemId, spaceId: spaceId) }
        return .item(id: step.itemId, databaseKey: step.databaseKey, spaceId: spaceId)
    }
}
