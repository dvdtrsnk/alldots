import CoreKit
import MacKit

typealias ItemStore = ScreenStore<ItemState, ItemAction, ItemEffect>
typealias CollectionStore = ScreenStore<CollectionState, CollectionAction, CollectionEffect>

// MARK: - Writing an item
extension ItemStore {

    /// Sends `action` and keeps the store until everything the item is writing is answered, also without its page.
    func write(_ action: ItemAction) {
        send(
            action,
            keepingWhile: \.isWriting,
            isRefused: \.lostWrite
        )
    }
}

// MARK: - Writing a collection
extension CollectionStore {

    /// Sends `action` and keeps the store until everything the collection is writing is answered, also without its
    /// page.
    func write(_ action: CollectionAction) {
        send(
            action,
            keepingWhile: { $0.saving || $0.creating || $0.bring?.phase == .bringing || $0.move.isBeingMade },
            isRefused: { $0.writeFailure != nil || $0.move.failure != nil || $0.move.refusal != nil }
        )
    }
}

// MARK: - What is being written
extension ItemState {

    /// An edit, the deletion, a move or the closing of the subprojects is being written or waits to be.
    var isWriting: Bool {
        saving || deletion?.deleting == true || project?.closing == true || bring?.phase == .bringing
            || move.isBeingMade
    }

    /// What was asked for last is not saved: it was refused, or the item it waits for could not be read.
    var lostWrite: Bool {
        phase == .error || writeFailure != nil || choiceFailure != nil || deletion?.failure != nil
            || move.failure != nil || move.refusal != nil
    }
}
