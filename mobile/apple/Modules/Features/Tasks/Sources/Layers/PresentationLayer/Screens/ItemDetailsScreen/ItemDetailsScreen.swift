import CoreKit
import DesignSystem
import ItemMoves
import NoteEditor
import SwiftUI

/// Podrobnosti: the sheet that edits a task or an event. A task has done, day, times, repeat and a flag; an event
/// has a place, an all-day switch, start and end and a company derived from its project, and a meeting shows who it
/// invites, lets the person add and remove invitees where the event allows it, opens an attendee's person and has a
/// bar to answer it. Both have a description, a project, people, attachments and delete. The pickers push inside the
/// sheet. Text typed into a field stays in the feature ViewModel until the field is left or the sheet is closed; the
/// shared ViewModel gets it then. The description is a note in the light note editor, kept as Markdown, which hands
/// each change to the shared ViewModel and shows a description changed elsewhere once the item is read again. A
/// sheet that also shows another page of the item puts its switch (`principal`) in the middle of the bar, in place of
/// the title. A change of an occurrence of a repeating event that
/// the shared ViewModel holds back is asked about in the middle of the screen, as the system Calendar asks: this event
/// only, or the future ones too; the field keeps the typed text while it asks and after Cancel.
struct ItemDetailsScreen<Principal: View>: View {

    // MARK: - Dependencies
    @StateObject var viewModel: ItemDetailsViewModel
    /// What the bar shows in place of the title; nil shows the title.
    let principal: Principal?
    /// Makes the model of the description's note editor.
    let makeNote: @MainActor (NoteEditorSource) -> any NoteEditorScreenModel
    /// Makes the model of the invitee picker of an event; the argument is its `ItemAttendance.invitesByMail`.
    let makeInvitees: @MainActor (Bool) -> any InviteePickerScreenModel
    /// Makes the model of the member picker of a task of a space; the argument is the user ids assigned now.
    let makeMembers: @MainActor ([String]) -> any MemberPickerScreenModel

    // MARK: - State
    @Environment(\.dismiss)
    private var dismiss
    @State var path: [ItemDetailsPage] = []
    @State private var confirmingDelete = false
    /// Set by the skip button until the occurrence moves or a notice is dismissed, so a refused skip is explained.
    @State var skipping = false
    @State private var showingHistory = false
    @State var showingInvitees = false
    @State var showingMembers = false
    @State var showingShare = false
    /// The invitees the picker confirmed, asked for once it closed.
    @State var confirmedInvite: InviteeChange?
    /// The change of the invitees waiting for the choice between this event and all events.
    @State var pendingChange: InviteeChange?
    /// Set while the description is edited or its blocks are selected; the check then ends that instead of closing.
    @StateObject private var descriptionFocus = NoteEditorFocus()
    @FocusState var focus: ItemDetailsViewModel.Field?

    enum TimeField: Hashable {
        case start
        case end
    }

    // MARK: - Init
    init(
        viewModel: @autoclosure @escaping () -> ItemDetailsViewModel,
        makeNote: @escaping @MainActor (NoteEditorSource) -> any NoteEditorScreenModel,
        makeInvitees: @escaping @MainActor (Bool) -> any InviteePickerScreenModel,
        makeMembers: @escaping @MainActor ([String]) -> any MemberPickerScreenModel,
        principal: Principal
    ) {
        _viewModel = StateObject(wrappedValue: viewModel())
        self.makeNote = makeNote
        self.makeInvitees = makeInvitees
        self.makeMembers = makeMembers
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
                        Button { close() } label: { Image(systemName: "xmark") }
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
                            Button { close() } label: { Image(systemName: "checkmark") }
                                .accessibilityLabel(Text("details.done", bundle: .module))
                        }
                    }
                }
                .navigationDestination(for: ItemDetailsPage.self) { page in pageView(page) }
                .noteFormatBar(descriptionFocus)
        }
        // On the stack and not on a page of it, so that it survives the page the choice was made on leaving.
        .itemMoveQuestion(
            viewModel.state.move,
            isReady: !isShowingSheet && path.isEmpty,
            confirm: { viewModel.send(.confirmMove) },
            dismiss: { viewModel.send(.dismissMove) }
        )
        .holdsScreen(holds)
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
                Button { answerScope(.thisEvent) } label: {
                    Text("details.scope.thisEvent", bundle: .module)
                }
                Button { answerScope(.futureEvents) } label: {
                    Text("details.scope.futureEvents", bundle: .module)
                }
                Button(role: .cancel) { answerScope(nil) } label: {
                    Text("details.scope.cancel", bundle: .module)
                }
            },
            message: { Text("details.scope.message", bundle: .module) }
        )
        .onChange(of: viewModel.state.date) { skipping = false }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TasksIdentifiers.detailsScreen)
        .environment(\.spaceControls, controls)
        .observing(leavingWhen: viewModel.deleted) { await viewModel.observe() }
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
            bindingSection
            mergeSections
            titleSection
            scheduleSection
            inMyDaySection
            if isEvent && controls.offersOwnValues { ownValuesSection }
            if let attendance = state.attendance { invitedSection(attendance) }
            relationsSection
            if controls.showsAssignees && !isEvent { assigneesSection }
            if !state.hostEvents.isEmpty && controls.offersRecurrence { hostSection }
            if !state.files.isEmpty { filesSection }
            if state.offersShare { shareSection }
            if controls.canEdit && !isCalendarLocked { deleteSection }
            if !isEvent && !state.history.isEmpty { historySection }
            if controls.showsAttribution, let attribution = state.attribution { attributionSection(attribution) }
        }
        .groupedListStyle()
        .clearsFloatingControls()
        .readOnlyNotice(controls)
        .safeAreaInset(edge: .bottom) { attendanceBar }
        .sheet(isPresented: $showingHistory) { ItemHistorySheet(entries: state.history) }
        .sheet(isPresented: $showingMembers) { memberPicker }
        .sheet(isPresented: $showingShare) { ShareToSpaceSheet(state: state, send: viewModel.send) }
        .sheet(isPresented: $showingInvitees, onDismiss: inviteePickerClosed) {
            inviteePicker(invitesByMail: state.attendance?.invitesByMail ?? false)
        }
        .inviteeChangeScope($pendingChange, send: viewModel.send)
        .mergeRefusalAlert(state.merge.refusal, send: viewModel.send)
    }

    var titleSection: some View {
        Section {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.small) {
                if !isEvent { doneButton }
                titleField
            }
            if !isEvent && state.missed { missedNote }
            if isEvent { placeField }
            NoteEditorFactory.editor(
                variant: .light,
                focus: descriptionFocus,
                makeModel: { makeNote(.text(state.description)) },
                router: NoSubpagesRouter(),
                onTextChanged: { viewModel.send(.setDescription($0, shown: $1)) },
                text: state.description,
                isEditable: controls.canEdit
            )
        }
        .onChange(of: focus) { old, _ in
            if let old { viewModel.leave(old) }
        }
    }

    /// The title of an event whose calendar decides is plain text.
    @ViewBuilder var titleField: some View {
        if isCalendarLocked {
            Text(verbatim: state.title)
                .font(.title3.weight(.semibold))
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier(TasksIdentifiers.detailsTitle)
        } else {
            TextField(text: text(.title), axis: .vertical) {
                Text("details.titlePlaceholder", bundle: .module)
            }
            .font(.title3.weight(.semibold))
            .disabled(!controls.canEdit)
            .strikethrough(state.done || state.skipped)
            .foregroundStyle(isClosed ? Theme.Colors.secondaryText : Color.primary)
            .focused($focus, equals: .title)
            .singleLineTitle(text(.title)) { focus = nil }
            .accessibilityIdentifier(TasksIdentifiers.detailsTitle)
        }
    }

    @ViewBuilder var placeField: some View {
        if isCalendarLocked {
            if !state.place.isEmpty { Text(verbatim: state.place) }
        } else {
            TextField(text: text(.place)) {
                Text("details.place", bundle: .module)
            }
            .disabled(!controls.canEdit)
            .focused($focus, equals: .place)
        }
    }

    var doneButton: some View {
        TaskMarkButton(onToggle: { viewModel.send(.toggleDone) }, onSkip: { viewModel.send(.skip) }, mark: {
            Image(systemName: markSymbol)
                .font(.title2)
                .foregroundStyle(markColor)
        })
        .disabled(!controls.canEdit)
        .accessibilityLabel(Text(isClosed ? "details.markOpen" : "details.markDone", bundle: .module))
        .accessibilityAddTraits(isClosed ? .isSelected : [])
        .accessibilityAction(named: Text("tasks.row.skip", bundle: .module)) { viewModel.send(.skip) }
        .accessibilityIdentifier(TasksIdentifiers.detailsDone)
    }

    /// An occurrence not done on its day says so in orange, as the calendar outlines it; it can still be ticked.
    var missedNote: some View {
        Label {
            Text("details.missed", bundle: .module)
        } icon: {
            Image(systemName: "exclamationmark.circle")
        }
        .font(.footnote)
        .foregroundStyle(Color.orange)
        .accessibilityIdentifier(TasksIdentifiers.detailsMissed)
    }

    /// Done, or one the person decided not to do.
    var isClosed: Bool { state.done || state.skipped }

    /// A check for a done task, a cross for a skipped one, a dashed ring for a missed one.
    var markSymbol: String {
        if state.skipped { return "xmark.circle.fill" }
        if state.done { return "checkmark.circle.fill" }
        return state.missed ? "circle.dashed" : "circle"
    }

    var markColor: Color {
        if isClosed { return Theme.Colors.accent }
        return state.missed ? Color.orange : Theme.Colors.secondaryText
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
}

// MARK: - Without a switch
extension ItemDetailsScreen where Principal == EmptyView {

    /// The sheet with its title in the bar.
    init(
        viewModel: @autoclosure @escaping () -> ItemDetailsViewModel,
        makeNote: @escaping @MainActor (NoteEditorSource) -> any NoteEditorScreenModel,
        makeInvitees: @escaping @MainActor (Bool) -> any InviteePickerScreenModel,
        makeMembers: @escaping @MainActor ([String]) -> any MemberPickerScreenModel
    ) {
        _viewModel = StateObject(wrappedValue: viewModel())
        self.makeNote = makeNote
        self.makeInvitees = makeInvitees
        self.makeMembers = makeMembers
        principal = nil
    }
}

// MARK: - State
extension ItemDetailsScreen {

    var state: ItemDetailsState { viewModel.state }
    var controls: SpaceControls { SpaceControls(state) }
    var isEvent: Bool { state.kind == .event }
    /// The calendar of the event decides what it holds, so its fields are shown and not offered.
    var isCalendarLocked: Bool { isEvent && (state.calendarLock != nil || state.bindingReadOnly) }

    /// A sheet or a question of this screen is over it.
    var isShowingSheet: Bool {
        showingHistory || showingMembers || showingShare || showingInvitees || confirmingDelete || pendingChange != nil
    }

    /// Whether the sheet may not be replaced yet: something typed is unsent, or something is open over it.
    var holds: Bool {
        !viewModel.drafts.isEmpty || state.askingScope || !path.isEmpty || isShowingSheet || state.showsNotice
            || state.merge.refusal != nil || state.move.offer != nil
    }

    /// A field's text: what the person typed until it is written, then what the shared state holds.
    func text(_ field: ItemDetailsViewModel.Field) -> Binding<String> {
        Binding(get: { viewModel.text(field) }, set: { viewModel.type($0, into: field) })
    }
}

// MARK: - Private
private extension ItemDetailsScreen {

    /// The server refuses a skip on a series' last date, which this screen cannot always tell from the rule alone.
    var noticeMessage: String {
        if viewModel.state.bindingRefused {
            return String(localized: "details.binding.refused", bundle: .module)
        }
        if skipping, viewModel.state.notice?.kind == .rejected {
            return String(localized: "details.skipOccurrence.refused", bundle: .module)
        }
        return FailureKind.message(for: viewModel.state.notice?.kind)
    }

    var noticeShown: Binding<Bool> {
        Binding(
            get: { viewModel.state.showsNotice },
            set: { if !$0 { viewModel.send(.dismissNotice) } }
        )
    }

    /// Closes the sheet with the text still being typed sent first, as leaving its field would. A change of a
    /// repeating event asks first whom it is for and the sheet closes once that is answered.
    func close() {
        focus = nil
        if viewModel.finish() { dismiss() }
    }

    func answerScope(_ scope: CalendarChangeScope?) {
        if viewModel.answerScope(scope) { dismiss() }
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
        makeInvitees: ItemDetailsState.previewInvitees,
        makeMembers: ItemDetailsState.previewMembers
    )
}

#Preview("Event") {
    ItemDetailsScreen(
        viewModel: ItemDetailsViewModel(model: ScriptedItemDetailsScreenModel(state: .previewEvent)),
        makeNote: ItemDetailsState.previewNote,
        makeInvitees: ItemDetailsState.previewInvitees,
        makeMembers: ItemDetailsState.previewMembers
    )
}
