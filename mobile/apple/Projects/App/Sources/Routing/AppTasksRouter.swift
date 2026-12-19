import TasksFeature

/// Routes of the Tasks feature: the Tasks screen sits on the stack of one tab, and the Podrobnosti sheet it opens is
/// presented over that stack. A router made for a shared space opens the sheet of a task of that space.
@MainActor
final class AppTasksRouter {

    // MARK: - Dependencies
    private let context: NavigationContext
    private let tab: AppTab
    private let space: String?

    // MARK: - Init
    init(context: NavigationContext, tab: AppTab, space: String? = nil) {
        self.context = context
        self.tab = tab
        self.space = space
    }
}

// MARK: - Protocol conformance
extension AppTasksRouter: TasksRouting {

    func showDetails(taskId: String, spaceId: String?) {
        context.showDetails(kind: .task, id: taskId, from: tab, space: spaceId ?? space)
    }
}
