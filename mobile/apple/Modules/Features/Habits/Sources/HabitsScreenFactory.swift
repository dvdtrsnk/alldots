import CoreKit
import SwiftUI

/// The screens of the Habits feature. A screen calls its `make...` closure once, when SwiftUI creates its state
/// object, and owns the model for as long as SwiftUI keeps the screen.
@MainActor
public enum HabitsScreenFactory {

    // MARK: - Screens
    /// The habits with their streaks and the days they were scheduled on.
    public static func habits(
        makeModel: @escaping @MainActor () -> any HabitsScreenModel,
        router: any HabitsRouting
    ) -> some View {
        HabitsScreen(viewModel: HabitsViewModel(model: makeModel(), router: router))
    }
}
