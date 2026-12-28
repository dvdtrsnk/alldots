import Combine
import CoreKit
import Foundation

/// Thin adapter between the list of a project's mail and its shared screen model: republishes the state, forwards
/// intents and opens a conversation. It owns the model; releasing it closes the shared ViewModel behind the model.
@MainActor
final class ProjectMailViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any ProjectMailScreenModel
    private let router: any MailRouting

    // MARK: - Published Properties
    @Published private(set) var state: ProjectMailState

    // MARK: - Init
    init(model: any ProjectMailScreenModel, router: any MailRouting) {
        self.model = model
        self.router = router
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state and routes shared effects until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func send(_ action: ProjectMailAction) {
        model.send(action)
    }

    /// Reloads in place and returns once the list is no longer refreshing, which is what ends a pull to refresh.
    func refresh() async {
        model.send(.refresh)
        for await state in model.states() where !state.refreshing && state.phase != .loading {
            break
        }
    }
}

// MARK: - Private
private extension ProjectMailViewModel {

    func route(_ effect: ProjectMailEffect) {
        switch effect {
        case .openThread(let threadId, let spaceId): router.showProjectThread(threadId: threadId, spaceId: spaceId)
        }
    }
}
