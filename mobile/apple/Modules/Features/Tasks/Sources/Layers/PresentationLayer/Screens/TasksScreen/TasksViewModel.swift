import Combine
import CoreKit
import Foundation

/// Thin adapter between the Tasks screen and its shared screen model: republishes the state, forwards intents and
/// maps effects to the router. It owns the model; releasing it closes the shared ViewModel behind the model.
@MainActor
final class TasksViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any TasksScreenModel
    private let router: any TasksRouting

    // MARK: - Published Properties
    @Published private(set) var state: TasksState
    /// The new tasks the server refused, each until a card shows it again.
    @Published var unsaved = UnsavedTasks()

    // MARK: - Init
    init(model: any TasksScreenModel, router: any TasksRouting) {
        self.model = model
        self.router = router
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state and routes effects until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func send(_ action: TasksAction) {
        model.send(action)
    }

    /// For a screen that is going away: keeps the model, and with it the shared ViewModel, until the server has
    /// answered what was just sent, because releasing the model cancels the requests that are still on their way.
    func finishSaving() {
        let model = model
        guard model.state.saving else { return }
        Task {
            let waiting = Task { for await state in model.states() where !state.saving { return } }
            let limit = Task {
                try? await Task.sleep(for: Self.savingLimit)
                waiting.cancel()
            }
            await waiting.value
            limit.cancel()
        }
    }

    // MARK: - Private
    private static let savingLimit = Duration.seconds(60)
}

// MARK: - Routing
private extension TasksViewModel {

    func route(_ effect: TasksEffect) {
        switch effect {
        case .openDetails(let taskId, let spaceId): router.showDetails(taskId: taskId, spaceId: spaceId)
        case .addRefused(let task): unsaved.keep(TaskDraft(refused: task))
        // The list shows the new task.
        case .added: break
        }
    }
}
