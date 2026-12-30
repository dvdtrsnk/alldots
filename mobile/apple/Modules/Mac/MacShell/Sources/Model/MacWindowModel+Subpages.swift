import Foundation
import MacKit

/// A link to a subpage opens its page of notes, as the list of the page above it does, not the properties of its item.
extension MacWindowModel {

    /// Whether `destination` names an item that is or may be a subpage, and is therefore opened here. A link that does
    /// not name the database of its item waits for the way to it; the tab keeps what it shows meanwhile, and a link
    /// the person has since navigated away from opens nothing.
    func resolvesSubpage(_ destination: MacDestination, _ disposition: MacDisposition, in tabId: UUID) -> Bool {
        guard case .collectionItem(let itemId, let databaseKey, let spaceId) = destination else { return false }
        let note = MacDestination.note(itemId: itemId, spaceId: spaceId)
        if databaseKey == "pages" {
            show(note, disposition, in: tabId)
            return true
        }
        guard databaseKey == nil, let models = pages?.models.content(in: spaceId) else { return false }
        let asked = tabs.first { $0.id == tabId }?.pages.current.id
        Task { [weak self] in
            let isSubpage = await models.pagePath(itemId: itemId).last?.databaseKey == "pages"
            guard let self, tabs.first(where: { $0.id == tabId })?.pages.current.id == asked else { return }
            show(isSubpage ? note : destination, disposition, in: tabId)
        }
        return true
    }
}
