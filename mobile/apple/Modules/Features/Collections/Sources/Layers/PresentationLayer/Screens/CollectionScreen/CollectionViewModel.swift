import Combine
import CoreKit
import Foundation

/// Thin adapter between the collection screen and its shared screen model: republishes the state, forwards intents
/// and turns effects into routing. It owns the model; releasing it closes the shared ViewModel behind the model.
@MainActor
final class CollectionViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any CollectionScreenModel
    private let router: any CollectionsRouting

    // MARK: - Published Properties
    @Published private(set) var state: CollectionState
    /// Whether the shared ViewModel asked for the screen to leave the stack, as its app module was switched off.
    @Published private(set) var isClosing = false
    /// The name of the new item that was refused, which the next "new item" sheet starts with.
    private(set) var refusedName = ""
    private var createdName = ""

    // MARK: - Init
    init(model: any CollectionScreenModel, router: any CollectionsRouting) {
        self.model = model
        self.router = router
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state and effects until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func send(_ action: CollectionAction) {
        if case .write(.create(let title)) = action {
            createdName = title
            refusedName = ""
        }
        model.send(action)
    }

    /// Asks a list of health records for its table, unless it has one.
    func showOwners() {
        if state.header?.key == DatabaseKey.healthRecords && state.table == nil { send(.table(.show)) }
    }

    /// Takes the model's state as it is now. A screen another one covered is not observed, so when it is revealed it
    /// still holds what it had published when it was covered, which the shared ViewModel can have left since: one that
    /// finished goes back to its start, so nothing of its module is shown while the screen dismisses itself.
    func takeCurrentState() {
        let current = model.state
        if current != state { state = current }
    }
}

// MARK: - Private
private extension CollectionViewModel {

    func route(_ effect: CollectionEffect) {
        switch effect {
        case .openItem(let itemId, let databaseKey, let spaceId):
            if databaseKey == DatabaseKey.events {
                router.showEvent(itemId: itemId, spaceId: spaceId)
            } else {
                router.showItem(itemId: itemId, databaseKey: databaseKey, spaceId: spaceId)
            }
        // The collection says why with its write failure; the typed name waits for the next try.
        case .createRefused: refusedName = createdName
        case .close:
            isClosing = true
        }
    }
}
