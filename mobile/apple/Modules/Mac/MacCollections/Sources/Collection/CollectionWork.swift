import Combine
import CoreKit

/// What the person changes on the page of a collection, wherever on it: where an edit goes, what becomes of a new item,
/// and the layout they chose, which the collection opens in the next time.
@MainActor
final class CollectionWork: ObservableObject {

    // MARK: - New item
    struct NewItem: Equatable {

        let title: String
        let place: CollectionPageActions.CreationPlace
        /// The property the choice of its section belongs to.
        let property: String?

        /// Whether the item opens once it is made; one added in the table does not.
        var opens: Bool { place == .page }

        /// The edit that gives the item the choice of the section it was added to.
        var edit: ItemAction.Edit? {
            guard let property, case .section(_, let choice?) = place else { return nil }
            return .setChoices(propertyKey: property, keys: [choice])
        }
    }

    /// The session of an item, through which it is changed when the table cannot.
    typealias Sessions = (_ id: String) -> ItemSessions.Session?

    // MARK: - Properties
    let storage: ColumnStorage
    /// The item that is being created.
    private var creation: NewItem?
    /// The item that was refused last, until another one is sent.
    @Published private(set) var refused: NewItem?
    /// Where it was asked for, until the place is shown again with its name.
    private var reopening: CollectionPageActions.CreationPlace?

    // MARK: - Init
    init(storage: ColumnStorage = ColumnStorage()) {
        self.storage = storage
    }

    // MARK: - Sending
    func send(_ action: CollectionAction, to store: CollectionStore) {
        if case .selectLayout(let layout) = action { storage.save(layout, for: store.state.storageKey) }
        store.write(action)
    }

    /// Shows the collection in the layout it was left in, once it is read.
    func restoreLayout(of store: CollectionStore) {
        guard let kept = store.state.storageKey.flatMap(storage.layout), kept != store.state.layout else { return }
        store.send(.selectLayout(kept))
    }

    // MARK: - Editing
    /// The status of one project goes through the project's own screen model, which offers to close its subprojects
    /// too; every other value is written from the collection and shows at once. A multi-select of several items gains
    /// and loses what changed in `edited`, and each item keeps its other choices.
    func edit(
        _ edit: ItemAction.Edit,
        of ids: [String],
        on edited: String?,
        in store: CollectionStore,
        through sessions: Sessions
    ) {
        if store.state.header?.key == DatabaseKey.projects, ids.count == 1, case .setChoices("status", _) = edit,
            let session = sessions(ids[0]) {
            session.save(edit)
        } else if ids.count > 1, let edited, case .setChoices(let key, let keys) = edit,
            let change = store.state.table?.changing(key, to: keys, on: edited, for: ids) {
            store.write(.table(change))
        } else if let action = CollectionAction.Table(edit, itemIds: ids) {
            store.write(.table(action))
        }
    }

    // MARK: - Creating
    func create(_ title: String, at place: CollectionPageActions.CreationPlace, in store: CollectionStore) {
        refused = nil
        creation = NewItem(title: title, place: place, property: store.state.sectionPropertyKey)
        store.write(.write(.create(title: title)))
    }

    /// The item was made as `id`: it gets the choice of its section through itself, because the list need not show it.
    /// Answers what was asked for, nil when nothing was.
    func created(_ id: String, through sessions: Sessions) -> NewItem? {
        defer { creation = nil }
        if let edit = creation?.edit { sessions(id)?.save(edit) }
        return creation
    }

    func creationRefused() {
        refused = creation
        reopening = creation?.place
        creation = nil
    }

    /// The place to show again for the item refused last; nil once it was answered.
    func takeReopening() -> CollectionPageActions.CreationPlace? {
        defer { reopening = nil }
        return reopening
    }

    func refusedTitle(at place: CollectionPageActions.CreationPlace) -> String {
        refused.flatMap { $0.place == place ? $0.title : nil } ?? ""
    }
}

// MARK: - Storage
extension CollectionState {

    /// What the columns and the layout of the collection are kept under; nil until it is read.
    var storageKey: String? {
        guard phase == .content || phase == .empty else { return nil }
        return header.map { $0.key ?? $0.databaseId }
    }
}
