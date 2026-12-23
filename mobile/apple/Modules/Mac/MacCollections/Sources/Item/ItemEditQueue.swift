import Combine
import CoreKit
import MacKit

/// Hands the changes of an item to its shared ViewModel one at a time. The ViewModel drops a change that comes while
/// another is being written or before the item is read; here it waits instead, so that two quick clicks both count. A
/// change of a value that waits already takes its place. The queue holds the store until all of them are written, so a
/// change made just before its page goes away is not lost.
@MainActor
final class ItemEditQueue: ObservableObject {

    // MARK: - Entry
    private struct Entry {

        /// What a later entry of the same key makes pointless; nil for a change that adds to the ones before it.
        let key: String?
        /// The actions to send, made from the item as it is by then; none when there is nothing left to change.
        let actions: @MainActor (ItemState) -> [ItemAction]
    }

    // MARK: - Properties
    private var waiting: [Entry] = []
    private var isWriting = false
    private var release: Task<Void, Never>?
    private var isFinishing = false
    /// A refused change is followed by a read of the item, whose version the next change has to carry. Its answer is a
    /// state only when something differs, so the queue goes on after this long even without one.
    private let settling: Duration

    // MARK: - Init
    init(settling: Duration = .milliseconds(600)) {
        self.settling = settling
    }

    /// Whether a change is being written or waits.
    var isBusy: Bool { isWriting || !waiting.isEmpty }

    // MARK: - Methods
    func save(_ edit: ItemAction.Edit, in store: ItemStore) {
        add(Entry(key: edit.replacedKey) { _ in [.edit(edit)] }, to: store)
    }

    /// Points a relation at the item `targetId`; the ViewModel takes the choice only from a picker that is open.
    func choose(_ targetId: String, for propertyKey: String, in store: ItemStore) {
        add(Entry(key: nil) { _ in
            [.picker(.open(propertyKey: propertyKey)), .picker(.choose(targetId: targetId))]
        }, to: store)
    }

    /// Adds the choice `key` to a multi-select or takes it away, whichever the item asks for once it is its turn.
    func toggle(_ key: String, of propertyKey: String, in store: ItemStore) {
        add(Entry(key: nil) { state in
            guard let field = state.fields.first(where: { $0.propertyKey == propertyKey }) else { return [] }
            let keys = field.options.map(\.key).filter { ($0 == key) != field.heldKeys.contains($0) }
            return [.edit(.setChoices(propertyKey: propertyKey, keys: keys))]
        }, to: store)
    }

    /// Follows the state of the item: once nothing is being written, the next change goes.
    func follow(_ state: ItemState, in store: ItemStore) {
        guard isWriting else { return advance(store, state: state) }
        guard !state.saving else { return }
        if state.writeFailure == nil, state.choiceFailure == nil {
            goOn(store, state: state)
        } else if release == nil {
            release = Task { [weak self, settling] in
                guard (try? await Task.sleep(for: settling)) != nil else { return }
                self?.goOn(store, state: store.state)
            }
        }
    }

    // MARK: - Private
    private func add(_ entry: Entry, to store: ItemStore) {
        if let key = entry.key { waiting.removeAll { $0.key == key } }
        waiting.append(entry)
        advance(store, state: store.state)
        finish(in: store)
    }

    /// Follows the item by itself until nothing waits or the item cannot be read: its page may be gone by then.
    private func finish(in store: ItemStore) {
        guard !isFinishing else { return }
        isFinishing = true
        Task { [self] in
            while isBusy, store.currentState.phase != .error {
                try? await Task.sleep(for: .milliseconds(100))
                follow(store.currentState, in: store)
            }
            isFinishing = false
        }
    }

    private func goOn(_ store: ItemStore, state: ItemState) {
        release?.cancel()
        release = nil
        isWriting = false
        advance(store, state: state)
    }

    private func advance(_ store: ItemStore, state: ItemState) {
        while !isWriting, !state.saving, state.phase == .content, !waiting.isEmpty {
            let actions = waiting.removeFirst().actions(state)
            isWriting = !actions.isEmpty
            actions.forEach(store.send)
        }
    }
}

// MARK: - Choices
extension FieldView {

    /// The keys of the choices a select or a multi-select holds.
    var heldKeys: [String] {
        if case .choices(let options) = content { options.map(\.key) } else { [] }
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
