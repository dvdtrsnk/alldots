import CoreKit
import NoteEditor
import SwiftUI

/// The screens of the Tasks feature. A screen calls `makeModel` once, when SwiftUI creates its `@StateObject`, and
/// owns that model for as long as SwiftUI keeps the screen.
@MainActor
public enum TasksScreenFactory {

    /// Asked before a sheet closes on the person's word: it runs `close` at once or once the person agreed, or never.
    public typealias ClosingCheck = @MainActor (_ close: @escaping @MainActor () -> Void) -> Void

    // MARK: - Screens
    /// The Tasks screen. Every start of it (today, the tasks of a project) is the same screen over a model that was
    /// made for that start. `makeMembers` makes the model of the member picker of a shared project's tenant.
    public static func tasks(
        makeModel: @escaping @MainActor () -> any TasksScreenModel,
        makeMembers: @escaping @MainActor (_ spaceId: String, _ chosen: [String]) -> any MemberPickerScreenModel,
        router: any TasksRouting
    ) -> some View {
        TasksScreen(viewModel: TasksViewModel(model: makeModel(), router: router), makeMembers: makeMembers)
    }

    /// The Podrobnosti sheet of a task or an event: the content of the sheet, which the app presents. `makeNote`
    /// makes the model of the description's note editor and `pickers` the models of an event's invitee picker and of
    /// the member picker of a task of a space. Without a `router` an attendee does not open their person.
    public static func details(
        kind: ItemKind,
        itemId: String,
        makeModel: @escaping @MainActor () -> any ItemDetailsScreenModel,
        makeNote: @escaping @MainActor (NoteEditorSource) -> any NoteEditorScreenModel,
        pickers: ItemDetailsPickers,
        router: (any ItemDetailsRouting)?
    ) -> some View {
        ItemDetailsScreen(
            viewModel: ItemDetailsViewModel(model: makeModel(), router: router, kind: kind, sheetId: itemId),
            makeNote: makeNote,
            makeInvitees: pickers.invitees,
            makeMembers: pickers.members
        )
    }

    // MARK: - Words
    /// The words about whom a new task of a shared project is for, for a form of another feature (the app gives them).
    public static var assigneesLabel: String { String(localized: "member.assignees.title", bundle: .module) }

    public static func newTaskAssignees(_ userIds: [String]?) -> String {
        TaskAssigneesButton.newTaskTitle(userIds)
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
    /// between the two, stands in the middle of the bar in place of the title. `askingBeforeClosing` is asked before the
    /// sheet's buttons save or close anything, and before an attendee's person closes it.
    public static func details<Principal: View>(
        kind: ItemKind,
        itemId: String,
        makeModel: @escaping @MainActor () -> any ItemDetailsScreenModel,
        makeNote: @escaping @MainActor (NoteEditorSource) -> any NoteEditorScreenModel,
        pickers: ItemDetailsPickers,
        router: any ItemDetailsRouting,
        principal: Principal,
        askingBeforeClosing: @escaping ClosingCheck
    ) -> some View {
        ItemDetailsScreen(
            viewModel: ItemDetailsViewModel(model: makeModel(), router: router, kind: kind, sheetId: itemId),
            makeNote: makeNote,
            makeInvitees: pickers.invitees,
            makeMembers: pickers.members,
            principal: principal,
            askingBeforeClosing: askingBeforeClosing
        )
    }
}
