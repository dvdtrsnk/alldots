import CoreKit
import Foundation
import MacKit

/// The links a note can hold: to things of Alldots, which open in the app, and to addresses the system opens.
enum NoteLink {

    /// What of Alldots `url` leads to; nil for any other address.
    static func destination(_ url: URL) -> MacDestination? {
        guard url.scheme?.lowercased() == "alldots", let id = url.pathComponents.last, id != "/" else { return nil }
        switch url.host()?.lowercased() {
        case "items": return .item(id: id, databaseKey: nil)
        case "page": return .note(itemId: id)
        default: return nil
        }
    }

    /// The page of an item on the way to a subpage.
    static func destination(_ step: NoteEditorPathStep) -> MacDestination {
        if let page = step.journalPage { return .journal(page) }
        if step.databaseKey == "pages" { return .note(itemId: step.itemId) }
        return .item(id: step.itemId, databaseKey: step.databaseKey)
    }

    /// Whether `text` is one web address and nothing else.
    static func isAddress(_ text: String) -> Bool {
        guard !text.contains(where: \.isWhitespace), let url = URL(string: text), let scheme = url.scheme else {
            return false
        }
        return ["http", "https"].contains(scheme.lowercased()) && url.host()?.isEmpty == false
    }
}
