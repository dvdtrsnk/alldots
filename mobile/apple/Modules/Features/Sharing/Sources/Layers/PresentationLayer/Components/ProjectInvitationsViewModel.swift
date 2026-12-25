import Combine
import CoreKit

/// Thin adapter between the waiting invitations and their shared screen model: republishes the state, forwards the
/// answers and opens the accepted project through the router. It owns the model.
@MainActor
final class ProjectInvitationsViewModel: ObservableObject {

    /// How many invitations the card shows before the rest are asked for.
    static let cardLimit = 2

    // MARK: - Dependencies
    private let model: any ProjectInvitationsScreenModel
    private let router: any SharingRouting

    // MARK: - Published Properties
    @Published private(set) var state: ProjectInvitationsState
    @Published private(set) var showsAllOfCard = false

    // MARK: - Init
    init(model: any ProjectInvitationsScreenModel, router: any SharingRouting) {
        self.model = model
        self.router = router
        state = model.state
    }

    // MARK: - Methods
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    /// The invitations the card shows, in the server's order; none before they are read or when reading failed, so
    /// that the list under the card is not disturbed.
    var cardRows: [ProjectInvitationRow] {
        guard state.phase == .content else { return [] }
        return showsAllOfCard ? state.invitations : Array(state.invitations.prefix(Self.cardLimit))
    }

    /// How many invitations the card does not show yet.
    var hiddenCount: Int {
        state.phase == .content ? state.invitations.count - cardRows.count : 0
    }

    func showAll() {
        showsAllOfCard = true
    }

    func collapse() {
        showsAllOfCard = false
    }

    func accept(_ invitation: ProjectInvitationRow) {
        model.send(.accept(invitationId: invitation.id))
    }

    func decline(_ invitation: ProjectInvitationRow) {
        model.send(.decline(invitationId: invitation.id))
    }

    func retry() {
        model.send(.retry)
    }

    func dismissFailure() {
        model.send(.dismissFailure)
    }
}

// MARK: - Private
private extension ProjectInvitationsViewModel {

    func route(_ effect: ProjectInvitationsEffect) {
        switch effect {
        case .openProject(let projectId, let spaceId, let name):
            router.openProject(projectId: projectId, spaceId: spaceId, name: name)
        }
    }
}
