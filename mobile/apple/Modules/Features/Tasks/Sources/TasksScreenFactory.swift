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
    /// makes the model of the description's note editor and `pickers` the models of an event's invitee picker and of
    /// the member picker of a task of a space. Without a `router` an attendee does not open their person.
    public static func details(
        makeModel: @escaping @MainActor () -> any ItemDetailsScreenModel,
        makeNote: @escaping @MainActor (NoteEditorSource) -> any NoteEditorScreenModel,
        pickers: ItemDetailsPickers,
        router: (any ItemDetailsRouting)?
    ) -> some View {
        ItemDetailsScreen(
            viewModel: ItemDetailsViewModel(model: makeModel(), router: router),
            makeNote: makeNote,
            makeInvitees: pickers.invitees,
            makeMembers: pickers.members
        )
    }

    /// The member picker as a sheet's content, for a screen of another feature that shows members (the app presents
    /// it): `makeModel` makes the picker's model once, and `confirmed` gets the user ids of the members the person
    /// ended with when they press Done, after which the picker closes itself.
    public static func memberPicker(
        makeModel: @escaping @MainActor () -> any MemberPickerScreenModel,
        confirmed: @escaping @MainActor ([String]) -> Void
    ) -> some View {
        NavigationStack {
            MemberPickerScreen(viewModel: MemberPickerViewModel(model: makeModel(), onConfirmed: confirmed))
        }
    }

    /// The Podrobnosti sheet of an event that the app shows beside another page of the event: `principal`, the switch
    /// between the two, stands in the middle of the bar in place of the title.
    public static func details<Principal: View>(
        makeModel: @escaping @MainActor () -> any ItemDetailsScreenModel,
        makeNote: @escaping @MainActor (NoteEditorSource) -> any NoteEditorScreenModel,
        pickers: ItemDetailsPickers,
        router: any ItemDetailsRouting,
        principal: Principal
    ) -> some View {
        ItemDetailsScreen(
            viewModel: ItemDetailsViewModel(model: makeModel(), router: router),
            makeNote: makeNote,
            makeInvitees: pickers.invitees,
            makeMembers: pickers.members,
            principal: principal
        )
    }
}
