import Combine
import CoreKit
import Foundation
import SwiftUI

/// The task a habit's sheet shows over itself, and the shared project's tenant it is in, `nil` for the person's own.
struct OpenedHabitTask: Identifiable, Equatable {

    let itemId: String
    let spaceId: String?
    var id: String { itemId }
}

/// Thin adapter between the habits screen and its shared screen model: republishes the state, forwards intents and maps
/// each effect to the router. It owns the model; releasing it closes the shared ViewModel behind the model.
@MainActor
final class HabitsViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any HabitsScreenModel
    private let router: any HabitsRouting

    // MARK: - Published Properties
    @Published private(set) var state: HabitsState
    /// The task whose Podrobnosti the habit sheet shows over itself, or `nil`.
    @Published var openedTask: OpenedHabitTask?
    /// The Habits app module was switched off, so the screen leaves.
    @Published private(set) var isFinished = false

    // MARK: - Init
    init(model: any HabitsScreenModel, router: any HabitsRouting) {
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

    func send(_ action: HabitsAction) {
        model.send(action)
    }

    /// Reloads in place and returns once the list is no longer refreshing, which is what ends a pull to refresh.
    func refresh() async {
        model.send(.refresh)
        for await state in model.states() where !state.refreshing && state.phase != .loading {
            break
        }
    }

    func taskDetails(_ task: OpenedHabitTask) -> AnyView {
        router.taskDetails(taskId: task.itemId, spaceId: task.spaceId)
    }

    /// The habit of `seriesId` as it is now, `nil` once it is gone from the list.
    func habit(_ seriesId: String) -> HabitRow? {
        state.habits.first { $0.id == seriesId }
    }
}

// MARK: - Private
private extension HabitsViewModel {

    func route(_ effect: HabitsEffect) {
        switch effect {
        case .showTask(let itemId, let spaceId): openedTask = OpenedHabitTask(itemId: itemId, spaceId: spaceId)
        case .close: isFinished = true
        }
    }
}
