import CoreKit
import MacKit

typealias ItemStore = ScreenStore<ItemState, ItemAction, ItemEffect>
typealias CollectionStore = ScreenStore<CollectionState, CollectionAction, CollectionEffect>

// MARK: - Writing an item
extension ItemStore {

    /// Sends `action` and keeps the store until everything the item is writing is answered, also without its page.
    func write(_ action: ItemAction) {
        send(action, keepingWhile: \.isWriting)
    }
}

// MARK: - Writing a collection
extension CollectionStore {

    /// Sends `action` and keeps the store until everything the collection is writing is answered, also without its
    /// page.
    func write(_ action: CollectionAction) {
        send(action, keepingWhile: { $0.saving || $0.creating })
    }
}

// MARK: - What is being written
extension ItemState {

    /// An edit, the deletion or the closing of the subprojects is being written or waits to be.
    var isWriting: Bool { saving || deletion?.deleting == true || project?.closing == true }
}
