import Combine
import CoreKit
import Foundation

/// Thin adapter between the spaces screen and its shared screen model: republishes the state, forwards intents and
/// opens the settings of a space through the router. It owns the model; releasing it closes the shared ViewModel.
@MainActor
final class SpacesViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any SpacesScreenModel
    private let router: any SpacesRouting

    // MARK: - Published Properties
    @Published private(set) var state: SpacesState

    // MARK: - Init
    init(model: any SpacesScreenModel, router: any SpacesRouting) {
        self.model = model
        self.router = router
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state until the screen's task is cancelled.
    func observe() async {
        await model.observe(onState: { [weak self] in self?.state = $0 })
    }

    func retry() {
        model.send(.retry)
    }

    func accept(_ invitation: SpaceInvitationOfferRow) {
        model.send(.accept(invitationId: invitation.id))
    }

    func decline(_ invitation: SpaceInvitationOfferRow) {
        model.send(.decline(invitationId: invitation.id))
    }

    /// Creates a space named `name` without the white space around it.
    func create(name: String) {
        model.send(.create(name: name.trimmingCharacters(in: .whitespacesAndNewlines)))
    }

    func dismissFailure() {
        model.send(.dismissFailure)
    }

    func open(_ space: SpaceRow) {
        router.showSettings(spaceId: space.id)
    }
}
