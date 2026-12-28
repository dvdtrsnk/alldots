import HabitsFeature
import SwiftUI

/// Routes of the Habits feature: the Podrobnosti of the task of a habit is made here and presented by the sheet of the
/// habit over itself.
@MainActor
final class AppHabitsRouter {

    // MARK: - Dependencies
    private let makeTaskDetails: @MainActor (String, String?) -> AnyView

    // MARK: - Init
    init(makeTaskDetails: @escaping @MainActor (String, String?) -> AnyView) {
        self.makeTaskDetails = makeTaskDetails
    }
}

// MARK: - Protocol conformance
extension AppHabitsRouter: HabitsRouting {

    func taskDetails(taskId: String, spaceId: String?) -> AnyView {
        makeTaskDetails(taskId, spaceId)
    }
}
