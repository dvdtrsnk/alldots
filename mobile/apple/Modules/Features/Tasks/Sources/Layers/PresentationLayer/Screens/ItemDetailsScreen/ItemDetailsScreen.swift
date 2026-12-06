import CoreKit
import DesignSystem
import NoteEditor
import SwiftUI

/// Podrobnosti: the sheet that edits a task or an event. A task has done, day, times, repeat and a flag; an event
/// has a place, an all-day switch, start and end and a company derived from its project, and a meeting shows who it
/// invites, lets the person add and remove invitees where the event allows it, opens an attendee's person and has a
/// bar to answer it. Both have a description, a project, people, attachments and delete. The
/// pickers push inside the sheet. Text typed into a field stays in this view until the field is left; the shared
/// ViewModel gets it then. The description is a note in the light note editor, kept as Markdown, which hands each
/// change to the shared ViewModel. A sheet that also shows another page of the item puts its switch (`principal`) in
/// the middle of the bar, in place of the title. A change of an occurrence of a repeating event that the shared
/// ViewModel holds back is asked about in the middle of the screen, as the system Calendar asks: this event only, or
/// the future ones too.
struct ItemDetailsScreen<Principal: View>: View {

    // MARK: - Dependencies
    @StateObject var viewModel: ItemDetailsViewModel
    /// What the bar shows in place of the title; nil shows the title.
    let principal: Principal?
    /// Makes the model of the description's note editor.
    let makeNote: @MainActor (NoteEditorSource) -> any NoteEditorScreenModel
    /// Makes the model of the invitee picker of an event; the argument is its `ItemAttendance.invitesByMail`.
    let makeInvitees: @MainActor (Bool) -> any InviteePickerScreenModel

    // MARK: - State
    @Environment(\.dismiss)
    private var dismiss
    @State var path: [ItemDetailsPage] = []
    @State private var titleDraft: String?
    @State private var placeDraft: String?
    @State private var confirmingDelete = false
    /// Set by the skip button until the occurrence moves or a notice is dismissed, so a refused skip is explained.
    @State var skipping = false
    @State private var showingHistory = false
    @State var showingInvitees = false
    /// The invitees the picker confirmed, asked for once it closed.
    @State var confirmedInvite: InviteeChange?
    /// The change of the invitees waiting for the choice between this event and all events.
    @State var pendingChange: InviteeChange?
    /// Set while the description is edited or its blocks are selected; the check then ends that instead of closing.
    @StateObject private var descriptionFocus = NoteEditorFocus()
    @FocusState private var focus: Field?

    enum TimeField: Hashable {
        case start
        case end
    }

    fileprivate enum Field: Hashable {
        case title
        case place
    }

    // MARK: - Init
    init(
        viewModel: @autoclosure @escaping () -> ItemDetailsViewModel,
        makeNote: @escaping @MainActor (NoteEditorSource) -> any NoteEditorScreenModel,
        makeInvitees: @escaping @MainActor (Bool) -> any InviteePickerScreenModel,
        principal: Principal
    ) {
        _viewModel = StateObject(wrappedValue: viewModel())
        self.makeNote = makeNote
        self.makeInvitees = makeInvitees
        self.principal = principal
    }

    // MARK: - Body
    var body: some View {
        NavigationStack(path: $path) {
            content
                .navigationTitle(Text("details.title", bundle: .module))
                .inlineNavigationTitle()
                .toolbar {
                    PlainToolbarItem(placement: .cancellationAction) {
                        Button { dismiss() } label: { Image(systemName: "xmark") }
                            .accessibilityLabel(Text("details.close", bundle: .module))
                            .accessibilityIdentifier(TasksIdentifiers.detailsClose)
                    }
                    if let principal {
                        ToolbarItem(placement: .principal) { principal }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        if descriptionFocus.isActive {
                            NoteFocusDoneButton(focus: descriptionFocus)
                        } else {
                            Button { dismiss() } label: { Image(systemName: "checkmark") }
                                .accessibilityLabel(Text("details.done", bundle: .module))
                        }
                    }
                }
                .navigationDestination(for: ItemDetailsPage.self) { page in pageView(page) }
                .noteFormatBar(descriptionFocus)
        }
        .onChange(of: viewModel.deleted) { _, deleted in
            if deleted { dismiss() }
        }
        .alert(
            Text("tasks.notice.title", bundle: .module),
            isPresented: noticeShown,
            actions: {
                Button(role: .cancel) {
                    skipping = false
                    viewModel.send(.dismissNotice)
                } label: {
                    Text("tasks.notice.ok", bundle: .module)
                }
            },
            message: { Text(noticeMessage) }
        )
        .alert(
            Text("details.scope.title", bundle: .module),
            isPresented: Binding(get: { viewModel.state.askingScope }, set: { _ in }),
            actions: {
                // Each answer goes to the shared ViewModel, which then stops asking.
                Button { viewModel.send(.applyScope(.thisEvent)) } label: {
                    Text("details.scope.thisEvent", bundle: .module)
                }
                Button { viewModel.send(.applyScope(.futureEvents)) } label: {
                    Text("details.scope.futureEvents", bundle: .module)
                }
                Button(role: .cancel) { viewModel.send(.cancelScope) } label: {
                    Text("details.scope.cancel", bundle: .module)
                }
            },
            message: { Text("details.scope.message", bundle: .module) }
        )
        .onChange(of: viewModel.state.date) { skipping = false }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TasksIdentifiers.detailsScreen)
        .task { await viewModel.observe() }
    }
}

// MARK: - Content
private extension ItemDetailsScreen {

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .failure(let failure):
            StatusView(.failure(message: Text(FailureKind.message(for: failure)), retry: { viewModel.send(.retry) }))
        case .content:
            form
        }
    }

    var form: some View {
        List {
            titleSection
            scheduleSection
            if let attendance = state.attendance { invitedSection(attendance) }
            relationsSection
            if !state.hostEvents.isEmpty { hostSection }
            if !state.files.isEmpty { filesSection }
            deleteSection
            if !isEvent && !state.history.isEmpty { historySection }
        }
        .groupedListStyle()
        .clearsFloatingControls()
        .safeAreaInset(edge: .bottom) { attendanceBar }
        .sheet(isPresented: $showingHistory) { ItemHistorySheet(entries: state.history) }
        .sheet(isPresented: $showingInvitees, onDismiss: inviteePickerClosed) {
            inviteePicker(invitesByMail: state.attendance?.invitesByMail ?? false)
        }
        .inviteeChangeScope($pendingChange, send: viewModel.send)
    }

    var titleSection: some View {
        Section {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.small) {
                if !isEvent { doneButton }
                TextField(text: text(\.title, draft: $titleDraft), axis: .vertical) {
                    Text("details.titlePlaceholder", bundle: .module)
                }
                .font(.title3.weight(.semibold))
                .strikethrough(state.done || state.skipped)
                .foregroundStyle(isClosed ? Theme.Colors.secondaryText : Color.primary)
                .focused($focus, equals: .title)
                .singleLineTitle(text(\.title, draft: $titleDraft)) { focus = nil }
                .accessibilityIdentifier(TasksIdentifiers.detailsTitle)
            }
            if isEvent {
                TextField(text: text(\.place, draft: $placeDraft)) {
                    Text("details.place", bundle: .module)
                }
                .focused($focus, equals: .place)
            }
            NoteEditorFactory.editor(
                variant: .light,
                focus: descriptionFocus,
                makeModel: { makeNote(.text(state.description)) },
                router: NoSubpagesRouter(),
                onTextChanged: { viewModel.send(.setDescription($0)) }
            )
        }
        .onChange(of: focus) { old, _ in commit(old) }
    }

    var doneButton: some View {
        TaskMarkButton(onToggle: { viewModel.send(.toggleDone) }, onSkip: { viewModel.send(.skip) }, mark: {
            Image(systemName: markSymbol)
                .font(.title2)
                .foregroundStyle(isClosed ? Theme.Colors.accent : Theme.Colors.secondaryText)
        })
        .accessibilityLabel(Text(isClosed ? "details.markOpen" : "details.markDone", bundle: .module))
        .accessibilityAddTraits(isClosed ? .isSelected : [])
        .accessibilityAction(named: Text("tasks.row.skip", bundle: .module)) { viewModel.send(.skip) }
        .accessibilityIdentifier(TasksIdentifiers.detailsDone)
    }

    /// Done, or one the person decided not to do.
    var isClosed: Bool { state.done || state.skipped }

    /// A check for a done task, a cross for a skipped one.
    var markSymbol: String {
        if state.skipped { return "xmark.circle.fill" }
        return state.done ? "checkmark.circle.fill" : "circle"
    }

    /// A quiet way to the history of the task: the calendar is where its days are seen.
    var historySection: some View {
        Section {
            Button { showingHistory = true } label: {
                Label { Text("details.history", bundle: .module) } icon: { Image(systemName: "clock.arrow.circlepath") }
                    .font(.footnote)
                    .foregroundStyle(Theme.Colors.secondaryText)
            }
            .accessibilityIdentifier(TasksIdentifiers.historyButton)
        }
    }

    /// The question comes out of the button that asked and goes back into it, as the system Calendar's does: the
    /// dialog is attached to the button itself. A repeating event asks whether the later occurrences go too.
    var deleteSection: some View {
        Section {
            Button(role: .destructive) { confirmingDelete = true } label: {
                Text(isEvent ? "details.delete.event" : "details.delete.task", bundle: .module)
                    .frame(maxWidth: .infinity)
            }
            .accessibilityIdentifier(TasksIdentifiers.detailsDelete)
            .confirmationDialog(
                Text(deleteTitle, bundle: .module),
                isPresented: $confirmingDelete,
                titleVisibility: .visible
            ) {
                if state.repeating {
                    Button(role: .destructive) { viewModel.send(.delete) } label: {
                        Text("details.delete.thisEvent", bundle: .module)
                    }
                    Button(role: .destructive) { viewModel.send(.deleteFollowing) } label: {
                        Text("details.delete.futureEvents", bundle: .module)
                    }
                } else {
                    Button(role: .destructive) { viewModel.send(.delete) } label: {
                        Text(isEvent ? "details.delete.event" : "details.delete.task", bundle: .module)
                    }
                }
            } message: {
                Text(deleteImpact)
            }
        }
    }

    var hostSection: some View {
        Section {
            ForEach(state.hostEvents) { event in
                Label {
                    Text(inEventText(event.title))
                } icon: {
                    Image(systemName: "calendar")
                }
            }
        } footer: {
            Text("details.inEvent.hint", bundle: .module)
        }
    }

    var filesSection: some View {
        Section {
            ForEach(state.files) { file in
                HStack(spacing: Theme.Spacing.small) {
                    Image(systemName: "doc").foregroundStyle(Theme.Colors.secondaryText)
                    Text(file.title)
                    Spacer()
                    Button { viewModel.send(.removeFile(file.id)) } label: {
                        Image(systemName: "minus.circle").foregroundStyle(Theme.Colors.destructive)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(removeFileLabel(file.title))
                }
            }
        } header: {
            Text("details.files", bundle: .module)
        }
    }
}

// MARK: - Without a switch
extension ItemDetailsScreen where Principal == EmptyView {

    /// The sheet with its title in the bar.
    init(
        viewModel: @autoclosure @escaping () -> ItemDetailsViewModel,
        makeNote: @escaping @MainActor (NoteEditorSource) -> any NoteEditorScreenModel,
        makeInvitees: @escaping @MainActor (Bool) -> any InviteePickerScreenModel
    ) {
        _viewModel = StateObject(wrappedValue: viewModel())
        self.makeNote = makeNote
        self.makeInvitees = makeInvitees
        principal = nil
    }
}

// MARK: - State
extension ItemDetailsScreen {

    var state: ItemDetailsState { viewModel.state }
    var isEvent: Bool { state.kind == .event }
}

// MARK: - Private
private extension ItemDetailsScreen {

    /// The server refuses a skip on a series' last date, which this screen cannot always tell from the rule alone.
    var noticeMessage: String {
        if skipping, viewModel.state.notice == .rejected {
            return String(localized: "details.skipOccurrence.refused", bundle: .module)
        }
        return FailureKind.message(for: viewModel.state.notice)
    }

    var noticeShown: Binding<Bool> {
        Binding(get: { viewModel.state.notice != nil }, set: { if !$0 { viewModel.send(.dismissNotice) } })
    }

    func inEventText(_ title: String) -> String {
        String(format: String(localized: "details.inEvent", bundle: .module), locale: .current, title)
    }

    func removeFileLabel(_ name: String) -> String {
        String(format: String(localized: "details.removeFile", bundle: .module), locale: .current, name)
    }

    /// A field's text: what the person typed until the field is left, then what the shared state holds.
    func text(_ value: KeyPath<ItemDetailsState, String>, draft: Binding<String?>) -> Binding<String> {
        Binding(
            get: { draft.wrappedValue ?? viewModel.state[keyPath: value] },
            set: { draft.wrappedValue = $0 }
        )
    }

    /// Sends the text of the field that was just left, when it changed.
    func commit(_ field: Field?) {
        switch field {
        case .title: finish(&titleDraft, current: state.title, ItemDetailsAction.setTitle)
        case .place: finish(&placeDraft, current: state.place, ItemDetailsAction.setPlace)
        case nil: break
        }
    }

    func finish(_ draft: inout String?, current: String, _ action: (String) -> ItemDetailsAction) {
        defer { draft = nil }
        guard let typed = draft, typed != current else { return }
        viewModel.send(action(typed))
    }

    @ViewBuilder
    func pageView(_ page: ItemDetailsPage) -> some View {
        switch page {
        case .project: ProjectPickerPage(state: state, send: viewModel.send, pick: { path.removeLast() })
        case .people: PeoplePickerPage(state: state, send: viewModel.send)
        case .repeats: RepeatPickerPage(state: state, send: viewModel.send, pick: { path.removeLast() })
        case .customRepeat:
            RepeatRuleEditorPage(state: state, send: viewModel.send, done: { path.removeLast(min(2, path.count)) })
        case .invited:
            InvitedPage(attendance: state.attendance, opensPeople: viewModel.opensPeople, send: viewModel.send)
        }
    }
}

// MARK: - Preview
#Preview("Task") {
    ItemDetailsScreen(
        viewModel: ItemDetailsViewModel(model: ScriptedItemDetailsScreenModel(state: .previewTask)),
        makeNote: ItemDetailsState.previewNote,
        makeInvitees: ItemDetailsState.previewInvitees
    )
}

#Preview("Event") {
    ItemDetailsScreen(
        viewModel: ItemDetailsViewModel(model: ScriptedItemDetailsScreenModel(state: .previewEvent)),
        makeNote: ItemDetailsState.previewNote,
        makeInvitees: ItemDetailsState.previewInvitees
    )
}
