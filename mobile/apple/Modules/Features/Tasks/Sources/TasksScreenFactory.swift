import CoreKit
import NoteEditor
import SwiftUI

/// The screens of the Tasks feature. A screen calls `makeModel` once, when SwiftUI creates its `@StateObject`, and
/// owns that model for as long as SwiftUI keeps the screen.
@MainActor
public enum TasksScreenFactory {

    // MARK: - Screens
    /// The Tasks screen. Every start of it (today, the tasks of a project) is the same screen over a model that was
    /// made for that start.
    public static func tasks(
        makeModel: @escaping @MainActor () -> any TasksScreenModel,
        router: any TasksRouting
    ) -> some View {
        TasksScreen(viewModel: TasksViewModel(model: makeModel(), router: router))
    }

    /// The Podrobnosti sheet of a task or an event: the content of the sheet, which the app presents. `makeNote`
    /// makes the model of the description's note editor.
    public static func details(
        makeModel: @escaping @MainActor () -> any ItemDetailsScreenModel,
        makeNote: @escaping @MainActor (NoteEditorSource) -> any NoteEditorScreenModel
    ) -> some View {
        ItemDetailsScreen(viewModel: ItemDetailsViewModel(model: makeModel()), makeNote: makeNote)
    }

    /// The Podrobnosti sheet of an event that the app shows beside another page of the event: `principal`, the switch
    /// between the two, stands in the middle of the bar in place of the title.
    public static func details<Principal: View>(
        makeModel: @escaping @MainActor () -> any ItemDetailsScreenModel,
        makeNote: @escaping @MainActor (NoteEditorSource) -> any NoteEditorScreenModel,
        principal: Principal
    ) -> some View {
        ItemDetailsScreen(
            viewModel: ItemDetailsViewModel(model: makeModel()),
            makeNote: makeNote,
            principal: principal
        )
    }
}
