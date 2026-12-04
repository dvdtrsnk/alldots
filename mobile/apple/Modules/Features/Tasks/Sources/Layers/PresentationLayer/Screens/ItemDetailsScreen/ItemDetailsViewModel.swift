import Combine
import CoreKit
import Foundation

/// Thin adapter between the Podrobnosti sheet and its shared screen model: republishes the state, forwards intents,
/// tells the sheet when its item was deleted and opens an attendee's person through the router. It owns the model;
/// releasing it closes the shared ViewModel.
@MainActor
final class ItemDetailsViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any ItemDetailsScreenModel
    /// `nil` where the sheet has no stack to open a person on; attendees then do not open.
    private let router: (any ItemDetailsRouting)?

    // MARK: - Published Properties
    @Published private(set) var state: ItemDetailsState
    /// `true` once the item went to the trash, which closes the sheet.
    @Published private(set) var deleted = false

    // MARK: - Init
    init(model: any ItemDetailsScreenModel, router: (any ItemDetailsRouting)? = nil) {
        self.model = model
        self.router = router
        state = model.state
    }

    /// Whether an attendee with a person opens that person.
    var opensPeople: Bool { router != nil }

    // MARK: - Methods
    /// Applies shared state and effects until the sheet's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func send(_ action: ItemDetailsAction) {
        model.send(action)
    }
}

// MARK: - Private
private extension ItemDetailsViewModel {

    func route(_ effect: ItemDetailsEffect) {
        switch effect {
        case .deleted: deleted = true
        case .showPerson(let personId): router?.showPerson(personId: personId)
        }
    }
}
