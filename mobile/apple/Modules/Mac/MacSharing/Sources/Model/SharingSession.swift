import AppKit
import Combine
import CoreKit
import MacKit

/// What one sharing sheet keeps of its own: the screen model, the draft of the address being typed, the name of the
/// project for after it is gone, and what the sheet itself asked for.
@MainActor
final class SharingSession: ObservableObject {

    typealias Present = MacSharedProjectDeletion.Present

    // MARK: - Dependencies
    private let projectId: String
    let store: ScreenStore<ProjectSharingState, ProjectSharingAction, ProjectSharingEffect>
    private let present: Present

    // MARK: - Published Properties
    @Published var address = ""
    @Published var role: SpaceRole = .editor
    @Published var isInviting = false

    // MARK: - Properties
    private(set) var projectName = ""
    /// Whether this sheet asked to leave or to end, so that the project going away is no news.
    private var askedToGo = false
    /// Whether the invitation this sheet sent is not confirmed yet.
    private var sentInvitation = false
    /// The window of the sheet, over which it asks and, after it closed, tells.
    weak var window: NSWindow?
    private var forwarding: AnyCancellable?

    var state: ProjectSharingState { store.state }
    var trimmedAddress: String { address.trimmingCharacters(in: .whitespacesAndNewlines) }

    // MARK: - Init
    init(
        projectId: String,
        model: any ProjectSharingScreenModel,
        present: @escaping Present = { await $0.present(over: $1) }
    ) {
        self.projectId = projectId
        store = ScreenStore(model)
        self.present = present
        forwarding = store.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }
    }

    // MARK: - Methods
    /// Every action is kept until it is answered: the sheet can be closed at any moment and the write still arrives.
    func send(_ action: ProjectSharingAction) {
        // Also after the sheet was closed: a refused leaving must not keep a later loss of the project silent.
        store.send(action, keepingWhile: { $0.working }, isRefused: { [projectId] state in
            let isRefused = state.writeFailure != nil
            if isRefused { MacOwnDepartures.shared.cancel(projectId) }
            return isRefused
        })
    }

    func continueSharing() {
        send(.continue(invitees: [ProjectInvitee(email: trimmedAddress, role: role)]))
    }

    func invite() {
        sentInvitation = true
        send(.invite(email: trimmedAddress, role: role))
    }

    /// Asks over the sheet and sends the action only after a yes.
    @discardableResult
    func ask(_ question: SharingQuestion) -> Task<Void, Never> {
        let window = window
        return Task {
            guard await present(question.alert, window) else { return }
            switch question {
            // Ending the sharing keeps the project, so only leaving is a departure.
            case .end: askedToGo = true
            case .leave:
                askedToGo = true
                MacOwnDepartures.shared.begin(projectId)
            case .remove, .handOver, .revoke, .replaceFeedLink, .revokeFeedLink: break
            }
            send(question.action)
        }
    }

    /// Keeps the draft in step with what the server says.
    func follow(_ old: ProjectSharingState, _ new: ProjectSharingState) {
        if !new.projectName.isEmpty { projectName = new.projectName }
        if new.writeFailure != nil {
            askedToGo = false
            MacOwnDepartures.shared.cancel(projectId)
        }
        if new.phase == .none, address.isEmpty, let invitee = new.invitees.first {
            address = invitee.email
            role = invitee.role
        }
        if new.phase == .shared, old.phase != .shared, old.phase != .loading {
            clearDraft()
        }
        if new.writeFailure != nil || new.invalidAddress != nil {
            sentInvitation = false
        } else if sentInvitation, new.invitationSent, !new.working {
            sentInvitation = false
            address = ""
        }
    }

    /// The sheet closes on every effect; a project that went away without this sheet asking for it is told.
    func ended(_ effect: ProjectSharingEffect) {
        guard effect == .projectGone, !askedToGo else { return }
        let alert = MacAlert(
            title: String(localized: "sharing.gone.title", bundle: .module),
            message: String(
                format: String(localized: "sharing.gone.message", bundle: .module), locale: .current, projectName
            )
        )
        let parent = window?.sheetParent ?? window
        let present = present
        Task { _ = await present(alert, parent) }
    }

    // MARK: - Private
    private func clearDraft() {
        address = ""
        role = .editor
        isInviting = false
    }
}
