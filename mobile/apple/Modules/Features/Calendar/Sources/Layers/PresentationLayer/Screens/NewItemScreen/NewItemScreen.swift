import CoreKit
import DesignSystem
import SwiftUI

/// The new item sheet: an event or a task with its title, day and time, and for an event its place and calendar.
/// What is typed stays here and is handed over when the person adds the item; the sheet sits in the app's navigation
/// stack and closes itself when it is cancelled or the item exists.
struct NewItemScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: NewItemViewModel
    private let people: NewItemPeople
    @Environment(\.dismiss)
    private var dismiss
    @State private var form: NewItemForm
    /// The form as it opened, which tells whether closing it would lose anything.
    private let opened: NewItemForm
    @State private var isConfirmingDiscard = false

    // MARK: - Init
    /// `day` (`YYYY-MM-DD`) is the day the form starts on, the one the model was made for; `startMinutes` the time it
    /// starts at, the next full hour when it is not given.
    init(
        day: String, startMinutes: Int? = nil, people: NewItemPeople,
        viewModel: @autoclosure @escaping () -> NewItemViewModel
    ) {
        self.people = people
        _viewModel = StateObject(wrappedValue: viewModel())
        let opened = NewItemForm(day: day, startMinutes: startMinutes)
        self.opened = opened
        _form = State(initialValue: opened)
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(Text("newItem.title", tableName: "Sheets", bundle: .module))
            .inlineNavigationTitle()
            .toolbar { toolbar }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(CalendarSheetIdentifiers.newItemScreen)
            // Closing a form that holds something asks first, as the system Calendar's sheet does; a swipe down does
            // not close it at all then.
            .interactiveDismissDisabled(hasChanges)
            .onChange(of: form) { viewModel.edited() }
            .onChange(of: viewModel.createdItemId) { _, created in
                if created != nil { dismiss() }
            }
            .task { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension NewItemScreen {

    var state: NewItemState {
        viewModel.state
    }

    var saving: Bool {
        state.phase == .saving
    }

    /// Whether the person has typed or chosen anything since the form opened.
    var hasChanges: Bool {
        form != opened
    }

    /// The form opens at once: what is typed needs no list of calendars, whose row comes in once they are read.
    var content: some View {
        NewItemFormView(
            form: $form, groups: state.groups, projects: state.projects, me: state.me, people: people, failure: failure
        )
            .disabled(saving)
    }

    /// The message of a failed save, `nil` while nothing failed. A refused form explains what to fix.
    var failure: String? {
        guard case .failed(let kind) = state.phase else { return nil }
        guard kind == .rejected else { return FailureKind.sheetMessage(for: kind) }
        return String(localized: "newItem.rejected", table: "Sheets", bundle: .module)
    }

    @ToolbarContentBuilder var toolbar: some ToolbarContent {
        PlainToolbarItem(placement: .cancellationAction) {
            Button { if hasChanges { isConfirmingDiscard = true } else { dismiss() } } label: {
                Label {
                    Text("newItem.cancel", tableName: "Sheets", bundle: .module)
                } icon: {
                    Image(systemName: "xmark")
                }
            }
            .accessibilityIdentifier(CalendarSheetIdentifiers.newItemCancel)
            // It comes out of the button that asked, as the system Calendar's does: the question above one red
            // button; a tap beside it keeps editing.
            .confirmationDialog(
                Text(form.kind == .event ? "newItem.discard.askEvent" : "newItem.discard.askTask",
                     tableName: "Sheets", bundle: .module),
                isPresented: $isConfirmingDiscard,
                titleVisibility: .visible
            ) {
                Button(role: .destructive) { dismiss() } label: {
                    Text("newItem.discard", tableName: "Sheets", bundle: .module)
                }
                .accessibilityIdentifier(CalendarSheetIdentifiers.newItemDiscard)
            }
        }
        ToolbarItem(placement: .principal) {
            Picker(selection: $form.kind) {
                Text("newItem.kind.event", tableName: "Sheets", bundle: .module).tag(NewItemKind.event)
                Text("newItem.kind.task", tableName: "Sheets", bundle: .module).tag(NewItemKind.task)
            } label: {
                Text("newItem.kind", tableName: "Sheets", bundle: .module)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            // As wide as the system Calendar draws its Event and Reminder switch between the two buttons.
            .frame(width: 230)
            .disabled(saving)
            .accessibilityIdentifier(CalendarSheetIdentifiers.newItemKind)
        }
        ToolbarItem(placement: .confirmationAction) {
            Button { viewModel.create(form) } label: {
                Label {
                    Text("newItem.add", tableName: "Sheets", bundle: .module)
                } icon: {
                    Image(systemName: "checkmark")
                }
            }
            .disabled(!form.canSubmit || saving)
            .accessibilityIdentifier(CalendarSheetIdentifiers.newItemAdd)
        }
    }
}

// MARK: - Preview
#Preview("Event") {
    NavigationStack {
        NewItemScreen(
            day: "2026-10-16",
            people: .preview,
            viewModel: NewItemViewModel(model: ScriptedNewItemScreenModel(state: .preview))
        )
    }
}

#Preview("Refused") {
    NavigationStack {
        NewItemScreen(
            day: "2026-10-16",
            people: .preview,
            viewModel: NewItemViewModel(
                model: ScriptedNewItemScreenModel(
                    state: NewItemState(
                        phase: .failed(.rejected), groups: NewItemState.preview.groups, defaultDay: "2026-10-16"
                    )
                )
            )
        )
    }
}

#Preview("Loading") {
    NavigationStack {
        NewItemScreen(
            day: "2026-10-16",
            people: .preview,
            viewModel: NewItemViewModel(
                model: ScriptedNewItemScreenModel(state: NewItemState(phase: .loading, defaultDay: "2026-10-16"))
            )
        )
    }
}
