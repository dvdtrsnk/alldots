import Foundation
import MacKit

/// A link to a subpage opens its page of notes, as the list of the page above it does, not the properties of its item.
extension MacWindowModel {

    /// Whether `destination` names an item that is or may be a subpage, and is therefore opened here.
    func resolvesSubpage(_ destination: MacDestination, _ disposition: MacDisposition, in tabId: UUID) -> Bool {
        let asked = tabs.first { $0.id == tabId }
        let page = asked?.pages.current.id
        let peek = asked?.peek?.current.id
        let replaces = disposition == .current || disposition == .peek
        let show: @MainActor (MacDestination) -> Void = { [weak self] resolved in
            guard let self else { return }
            let tab = tabs.first { $0.id == tabId }
            // A link opened elsewhere takes no page's place, so it opens wherever its tab has gone meanwhile.
            if replaces, tab?.pages.current.id != page { return }
            // One for the peek does not open it again once the person closed it or went elsewhere in it.
            if disposition == .peek, tab?.peek?.current.id != peek { return }
            self.show(resolved, disposition, in: tabId)
        }
        return resolvesLink(destination, in: tabId, replaces: replaces, open: show)
    }

    /// Calls `open` with the page `destination` leads to, when that is for the way to its item to tell. A link that
    /// does not name the database of its item waits for the way to it; the tab keeps what it shows meanwhile. Nothing
    /// is opened when the way cannot be read, or when a later link of the tab took the place of one that `replaces`.
    func resolvesLink(
        _ destination: MacDestination, in tabId: UUID, replaces: Bool,
        open: @escaping @MainActor (MacDestination) -> Void
    ) -> Bool {
        guard case .collectionItem(let itemId, let databaseKey, let spaceId) = destination else { return false }
        let note = MacDestination.note(itemId: itemId, spaceId: spaceId)
        if databaseKey == "pages" {
            open(note)
            return true
        }
        guard databaseKey == nil, let models = pages?.models.content(in: spaceId) else { return false }
        let task = Task {
            guard let path = await models.pagePath(itemId: itemId), !Task.isCancelled else { return }
            open(path.last?.databaseKey == "pages" ? note : destination)
        }
        if replaces { pendingLinks[tabId] = task }
        return true
    }

    func dropPendingLink(in tabId: UUID) {
        pendingLinks.removeValue(forKey: tabId)?.cancel()
    }
}
