import CoreKit

/// How the Habits feature asks the app to show something. The app owns every stack and sheet.
@MainActor
public protocol HabitsRouting: AnyObject {

    /// The Podrobnosti sheet of the task `taskId`, the open occurrence of a habit.
    func showTask(taskId: String)
}

/// A router for previews: it opens nothing.
@MainActor
final class PreviewHabitsRouter: HabitsRouting {

    // MARK: - Protocol conformance
    func showTask(taskId: String) {}
}
