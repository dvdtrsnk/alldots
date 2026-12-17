import CoreKit
import SwiftUI

// MARK: - Preview
#Preview("Content") {
    NavigationStack {
        TasksScreen(
            viewModel: TasksViewModel(
                model: ScriptedTasksScreenModel(state: .preview),
                router: PreviewTasksRouter()
            )
        )
    }
}

#Preview("Failure") {
    NavigationStack {
        TasksScreen(
            viewModel: TasksViewModel(
                model: ScriptedTasksScreenModel(state: TasksState(phase: .failure(.unavailable))),
                router: PreviewTasksRouter()
            )
        )
    }
}
