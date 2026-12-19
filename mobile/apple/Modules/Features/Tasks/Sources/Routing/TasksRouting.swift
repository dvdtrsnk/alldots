import Foundation

/// What the Tasks screen asks of the app's navigation. The app decides where the Podrobnosti sheet is presented.
@MainActor
public protocol TasksRouting: AnyObject {

    /// Shows the Podrobnosti sheet of the task `taskId`; a task of a shared space `spaceId` opens in that space.
    func showDetails(taskId: String, spaceId: String?)
}

/// A router for previews: it goes nowhere.
@MainActor
final class PreviewTasksRouter: TasksRouting {

    func showDetails(taskId: String, spaceId: String?) {}
}
