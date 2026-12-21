import Combine
import CoreKit
import MacKit

typealias ItemStore = ScreenStore<ItemState, ItemAction, ItemEffect>
typealias CollectionStore = ScreenStore<CollectionState, CollectionAction, CollectionEffect>

/// Hands the edits of an item to its shared ViewModel one at a time. The ViewModel drops an edit that comes while
/// another is being written; here it waits instead, so that two quick clicks both count. An edit of a property that
/// waits already takes its place.
@MainActor
final class ItemEditQueue: ObservableObject {

    // MARK: - Properties
    private var waiting: [ItemAction.Edit] = []
    private var isWriting = false

    /// Whether an edit is being written or waits.
    var isBusy: Bool { isWriting || !waiting.isEmpty }

    // MARK: - Methods
    func save(_ edit: ItemAction.Edit, in store: ItemStore) {
        if let key = edit.replacedKey { waiting.removeAll { $0.replacedKey == key } }
        waiting.append(edit)
        advance(store, state: store.state)
    }

    /// Follows the state of the item: once nothing is being written, the next edit goes.
    func follow(_ state: ItemState, in store: ItemStore) {
        if !state.saving { isWriting = false }
        advance(store, state: state)
    }

    private func advance(_ store: ItemStore, state: ItemState) {
        guard !isWriting, !state.saving, state.phase == .content, !waiting.isEmpty else { return }
        isWriting = true
        store.send(.edit(waiting.removeFirst()))
    }
}

// MARK: - Replacing
private extension ItemAction.Edit {

    /// What a later edit of the same kind makes pointless; nil for an edit that adds to the ones before it.
    var replacedKey: String? {
        switch self {
        case .rename: "title"
        case .setText(let key, _), .setNumber(let key, _), .setFlag(let key, _), .setChoices(let key, _): "value.\(key)"
        case .addChoice, .renameChoice, .recolorChoice, .removeChoice, .unlink, .relink, .removeTarget: nil
        }
    }
}
