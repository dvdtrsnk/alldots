import HabitsFeature

/// Routes of the Habits feature, on the stack of the tab its screen was created for: the Podrobnosti sheet of the task
/// of a habit is presented over that stack.
@MainActor
final class AppHabitsRouter {

    // MARK: - Dependencies
    private let context: NavigationContext
    private let tab: AppTab

    // MARK: - Init
    init(context: NavigationContext, tab: AppTab) {
        self.context = context
        self.tab = tab
    }
}

// MARK: - Protocol conformance
extension AppHabitsRouter: HabitsRouting {

    func showTask(taskId: String) {
        context.showDetails(kind: .task, id: taskId, from: tab)
    }
}
