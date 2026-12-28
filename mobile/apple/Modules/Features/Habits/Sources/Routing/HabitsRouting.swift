import CoreKit
import SwiftUI

/// How the Habits feature asks the app to show something. The app owns every stack and sheet.
@MainActor
public protocol HabitsRouting: AnyObject {

    /// The Podrobnosti sheet of the task `taskId` of the tenant `spaceId`, the open occurrence of a habit. The detail
    /// of the habit presents it over itself, so that the habit stays under it and closing the task returns to the
    /// habit.
    func taskDetails(taskId: String, spaceId: String?) -> AnyView
}

/// A router for previews: it opens nothing.
@MainActor
final class PreviewHabitsRouter: HabitsRouting {

    // MARK: - Protocol conformance
    func taskDetails(taskId: String, spaceId: String?) -> AnyView { AnyView(EmptyView()) }
}
