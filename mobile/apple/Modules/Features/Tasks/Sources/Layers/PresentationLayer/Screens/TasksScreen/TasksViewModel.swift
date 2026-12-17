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

    // MARK: - Properties
    /// The undo manager of the window that shows the screen. The changes the shared ViewModel stores are registered in
    /// it, so a shake of the phone, ⌘Z and the Edit menu take them back and repeat them.
    var undoManager: UndoManager? {
        didSet { undoManager?.levelsOfUndo = Self.undoLevels }
    }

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

    /// Takes back the newest change through the undo manager, which keeps its list of what can be repeated.
    func undo() {
        guard let undoManager, undoManager.canUndo else { return send(.undo) }
        undoManager.undo()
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
    private static let undoLevels = 50

    /// Registers a stored change as the newest the undo manager can take back; undone, the handler registers the
    /// change for a redo, and redone, for an undo again.
    private func register(_ kind: UndoKind, back: Bool) {
        guard let undoManager else { return }
        undoManager.registerUndo(withTarget: self) { target in
            MainActor.assumeIsolated {
                target.send(back ? .undo : .redo)
                target.register(kind, back: !back)
            }
        }
        undoManager.setActionName(kind.actionName)
    }
}

// MARK: - Routing
private extension TasksViewModel {

    func route(_ effect: TasksEffect) {
        switch effect {
        case .openDetails(let taskId): router.showDetails(taskId: taskId)
        case .undoRecorded(let kind): register(kind, back: true)
        }
    }
}
