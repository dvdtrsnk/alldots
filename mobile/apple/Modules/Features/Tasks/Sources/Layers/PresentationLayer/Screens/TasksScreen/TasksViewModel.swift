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

    // MARK: - Properties
    /// The task whose Podrobnosti open once the move asked about is over.
    private var awaitedDetails: (taskId: String, before: ItemMoveView, notice: FailureKind?, moving: Bool)?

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
            onState: { [weak self] in self?.apply($0) },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func send(_ action: TasksAction) {
        // Other details, or a later change that can move a task, end the wait for the move asked about.
        switch action {
        case .openDetails, .moveToProject, .batch: dropAwaitedDetails()
        case .selectTab, .toggleHideDone, .setProject, .setFlaggedOnly, .setHabitsOnly, .setIncludeSubprojects,
            .setAssignedToMeOnly, .clearFilters, .search, .retry, .refresh, .toggleDone, .skip, .rename, .setNotes,
            .flag, .delete, .deleteAll, .indent, .outdent, .reschedule, .moveTask, .moveTasks, .add, .setAssignees,
            .confirmMove, .dismissMove, .dismissNotice:
            break
        }
        model.send(action)
    }

    /// Opens the Podrobnosti of the task. With `afterMove` they wait until the move that was just sent is over,
    /// confirmed, cancelled or refused: its question cannot be shown under them. A move that failed drops them, and so
    /// does a refused change of the card that starts no move. While an earlier move is still out none open, as its
    /// answer cannot be told from the answer to this one.
    func openDetails(taskId: String, afterMove: Bool) {
        if afterMove {
            guard !state.move.working else { return dropAwaitedDetails() }
            awaitedDetails = (taskId, state.move, state.notice, false)
        } else {
            send(.openDetails(taskId: taskId))
        }
    }

    /// Another card or other details take the place of the ones that wait for a move.
    func dropAwaitedDetails() {
        awaitedDetails = nil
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

    private func apply(_ newState: TasksState) {
        state = newState
        guard let awaited = awaitedDetails else { return }
        let move = newState.move
        let moving = awaited.moving || move != awaited.before
        awaitedDetails?.moving = moving
        // A change of the card that was refused starts no move, so nothing is left to wait for. A notice that was
        // already shown when the wait began says nothing about that change.
        if !moving, let notice = newState.notice, notice != awaited.notice { return dropAwaitedDetails() }
        if newState.notice == nil { awaitedDetails?.notice = nil }
        if moving, move.failure != nil { return dropAwaitedDetails() }
        // Files still being copied do not hold the details: the sheet follows the task once it has moved.
        if moving, move.offer == nil, !move.working, move.refusal == nil {
            send(.openDetails(taskId: awaited.taskId))
        }
    }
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
