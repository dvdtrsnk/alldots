import CoreKit
import DesignSystem
import SwiftUI

/// The Tasks screen in the manner of Reminders: a switch between today, planned and all as the first row of the list,
/// the tasks grouped by day, a row with a dashed circle that opens the card a new task is written in, and a navigation
/// bar of glass buttons with the filters, the switch of the done tasks and the search. It is the one screen for every
/// start: the model it is made over carries the tab and the filter.
struct TasksScreen: View {

    // MARK: - Dependencies
    @StateObject var viewModel: TasksViewModel

    // MARK: - State
    @State var query = ""
    @State var isSearching = false
    @State var isClosingSearch = false
    @State var isKeyboardVisible = false
    @State var keyboardLift: CGFloat = 0
    @FocusState var searchFocused: Bool
    @Environment(\.undoManager)
    private var undoManager
    @Environment(\.accessibilityReduceMotion)
    var reduceMotion
    @State var session: EditSession?
    /// The tab the person just chose, kept until the shared state says it too, so the switch does not jump back.
    @State private var pendingTab: TasksTab?
    @State var creations = TaskCreations()
    /// Where the open card is in the list and how tall the list is, to scroll the card above the keyboard.
    @State var cardFrame = CGRect.zero
    @State var listHeight: CGFloat = 0
    @StateObject var reorder = ReorderSession<TaskSectionKind, String>()
    @FocusState var focus: EditorField?

    static let cardId = "tasks.card"
    static let listSpace = "tasks.list"

    /// The fields of a card that can hold the keyboard.
    enum EditorField: Hashable {
        case title
        case notes
    }

    /// The card that is open: a new task, or an existing one, with what the person has written in it so far.
    struct EditSession: Equatable {

        enum Target: Equatable {
            case new
            case existing(TaskRow)
        }

        let target: Target
        var draft: TaskDraft
    }

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> TasksViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(Text("tasks.title", bundle: .module))
            .navigationSubtitle(subtitle)
            .environment(\.spaceControls, controls)
            .alert(
                Text("tasks.notice.title", bundle: .module),
                isPresented: noticeShown,
                actions: { Button(role: .cancel) { viewModel.send(.dismissNotice) } label: { okLabel } },
                message: { Text(FailureKind.message(for: viewModel.state.notice)) }
            )
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(TasksIdentifiers.screen)
            .task { await viewModel.observe() }
            .onDisappear {
                commit()
                creations.settle()
                viewModel.finishSaving()
            }
    }
}

// MARK: - Subviews
extension TasksScreen {

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .failure(let failure):
            StatusView(.failure(message: Text(FailureKind.message(for: failure)), retry: { viewModel.send(.retry) }))
        case .content:
            list
        }
    }

    var list: some View {
        ScrollViewReader { proxy in
            reorderable(
                List {
                    tabRow
                    Section { groups }
                    if !pinnedRows.isEmpty {
                        Section { ForEach(pinnedRows, id: \.row.id) { rowView($0.row, in: $0.kind) } }
                    }
                    spaceSections
                    if showsNothingMatches { nothingMatches }
                    if !searching && !isSearching && controls.canEdit { addRows }
                }
                .listStyle(.plain)
                .environment(\.defaultMinListRowHeight, 1)
                .contentMargins(.bottom, keyboardLift, for: .scrollContent)
                .coordinateSpace(.named(Self.listSpace))
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { listHeight = $0 }
            )
            .scrollDismissesKeyboard(.interactively)
            .readOnlyNotice(controls)
            .animation(.default, value: viewModel.state.groups)
            .animation(.default, value: session?.target)
            .refreshesInBackground {
                creations.settle()
                viewModel.send(.refresh)
            }
            .overlay {
                Color.black
                    .opacity(isDimmed ? Theme.Opacity.selectedFill : 0)
                    .ignoresSafeArea()
                    .allowsHitTesting(isDimmed)
                    .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: isDimmed)
            }
            .safeAreaInset(edge: .bottom) { bottomBar }
            .ignoresSafeArea(.keyboard, edges: .bottom)
            .onCollectionKeyboardLift { lift, duration in
                withAnimation(reduceMotion ? nil : .timingCurve(0.17, 0.84, 0.44, 1, duration: duration)) {
                    keyboardLift = lift
                }
            }
            .collectionSearchNavigationHidden(isSearching)
            .onCollectionKeyboardVisibilityChange { visible in
                isKeyboardVisible = visible
                if !visible && isClosingSearch { finishClosingSearch() }
            }
            .onChange(of: query) { _, text in viewModel.send(.search(text)) }
            .onChange(of: viewModel.state.tab) { _, _ in pendingTab = nil }
            .onChange(of: viewModel.state.groups) { _, groups in creations.observe(groups) }
            .onChange(of: viewModel.state.projectId) { _, _ in creations.settle() }
            .onChange(of: viewModel.state.flaggedOnly) { _, _ in creations.settle() }
            .onChange(of: viewModel.state.habitsOnly) { _, _ in creations.settle() }
            .toolbar { toolbar }
            .animation(.default, value: viewModel.state.deleted)
            .onChange(of: cardFrame.maxY) { _, _ in revealCard(proxy) }
            .onChange(of: keyboardLift) { _, _ in revealCard(proxy) }
        }
    }

    var tabRow: some View {
        Section {
            Picker(selection: tab) {
                ForEach(TasksTab.offered(inSpace: viewModel.state.inSpace), id: \.self) { tab in
                    Text(tab.title).tag(tab).accessibilityIdentifier(TasksIdentifiers.tabPrefix + tab.identifier)
                }
            } label: {
                Text("tasks.tabs", bundle: .module)
            }
            .pickerStyle(.segmented)
        }
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }

    @ViewBuilder
    func rowView(_ row: TaskRow, in kind: TaskSectionKind) -> some View {
        if let card = card(for: row) {
            tracked(card)
        } else {
            TaskRowView(
                row: row,
                whenText: WorkFormatting.whenText(for: row, in: kind, today: IsoDay.today()),
                repeatText: WorkFormatting.repeatText(for: row),
                toggle: { checked(.toggleDone(taskId: row.id)) },
                skip: { checked(.skip(taskId: row.id)) },
                beginEdit: { beginEditing(row) }
            )
            .taskRowActions(row) { action in
                commit()
                viewModel.send(action)
            }
        }
    }

    /// The open card, in place of `row` when that is the task being edited.
    func card(for row: TaskRow) -> TaskEditorCard? {
        guard case .existing(let edited)? = session?.target, edited.id == row.id else { return nil }
        return editorCard
    }

    /// The card, with its place in the list kept so that it can be scrolled above the keyboard.
    func tracked(_ card: TaskEditorCard) -> some View {
        card
            .id(Self.cardId)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.listSpace)) } action: { cardFrame = $0 }
    }

    var editorCard: TaskEditorCard {
        TaskEditorCard(
            draft: draft,
            isNew: !isEditingExisting,
            projects: viewModel.state.projectOptions,
            canOpenDetails: isEditingExisting || !(session?.draft.isBlank ?? true),
            focus: $focus,
            submit: submit,
            finish: commit,
            openDetails: openDetails
        )
    }

    func groupHeader(_ kind: TaskSectionKind) -> some View {
        Text(kind.title)
            .font(.title3.bold())
            .foregroundStyle(kind == .late ? Theme.Colors.destructive : Color.primary)
            .padding(.top, Theme.Spacing.small)
            .listRowSeparator(.hidden)
            .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder var nothingMatches: some View {
        if viewModel.state.search.isEmpty {
            Section {
                Text("tasks.nothingMatches", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
                Button { viewModel.send(.clearFilters) } label: { Text("tasks.clearFilters", bundle: .module) }
                    .listRowButton()
                    .accessibilityIdentifier(TasksIdentifiers.clearFilters)
            }
        } else {
            ContentUnavailableView.search(text: viewModel.state.search)
                .listRowBackground(Color.clear)
        }
    }

    /// The end of the list: the card of a new task, or the row with the dashed circle, and the empty area under it.
    @ViewBuilder var addRows: some View {
        if case .new? = session?.target {
            tracked(editorCard).transition(.identity)
        } else {
            Button(action: beginNew) {
                Circle()
                    .strokeBorder(Theme.Colors.secondaryText, style: StrokeStyle(lineWidth: 1.5, dash: [2, 3]))
                    .frame(width: TaskEditorCard.ringSize, height: TaskEditorCard.ringSize)
                    .frame(maxWidth: .infinity, minHeight: TaskEditorCard.addRowHeight, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .transition(.identity)
            .accessibilityLabel(Text("tasks.add", bundle: .module))
            .accessibilityIdentifier(TasksIdentifiers.addRow)
        }
        Color.clear
            .frame(height: Self.emptyAreaHeight)
            .contentShape(Rectangle())
            .listRowSeparator(.hidden)
            .onTapGesture(perform: tapEmptyArea)
            .accessibilityHidden(true)
            .accessibilityIdentifier(TasksIdentifiers.addArea)
    }

    @ToolbarContentBuilder var toolbar: some ToolbarContent {
        if !isSearching {
            if session == nil {
                PlainToolbarItem(placement: .primaryAction) {
                    TasksFilterMenu(state: viewModel.state, send: viewModel.send)
                }
            }
            PlainToolbarItem(placement: .primaryAction) { moreMenu }
            if session == nil {
                PlainToolbarItem(placement: .primaryAction) { searchButton }
            } else {
                ToolbarItem(placement: .confirmationAction) { doneButton }
            }
        }
    }

    var moreMenu: some View {
        Menu {
            Toggle(isOn: showDone) {
                Text("tasks.showDone", bundle: .module)
            }
            .accessibilityIdentifier(TasksIdentifiers.showDone)
        } label: {
            Image(systemName: "ellipsis")
        }
        .accessibilityLabel(Text("tasks.more", bundle: .module))
        .accessibilityIdentifier(TasksIdentifiers.moreMenu)
    }

    var searchButton: some View {
        Button(action: openSearch) { Image(systemName: "magnifyingglass") }
            .accessibilityLabel(Text("tasks.search", bundle: .module))
            .accessibilityIdentifier(TasksIdentifiers.search)
    }

    var doneButton: some View {
        Button { commit() } label: { Image(systemName: "checkmark") }
            .buttonStyle(.glassProminent)
            .accessibilityLabel(Text("tasks.editor.done", bundle: .module))
            .accessibilityIdentifier(TasksIdentifiers.doneButton)
    }

    /// The task deleted last, offered back for a moment.
    @ViewBuilder var undoBar: some View {
        if let deleted = viewModel.state.deleted {
            TasksUndoBar(title: deleted.title) { undoManager?.undo() }
        }
    }

    var okLabel: some View {
        Text("tasks.notice.ok", bundle: .module)
    }
}

// MARK: - State
extension TasksScreen {

    static let emptyAreaHeight: CGFloat = 240

    var tab: Binding<TasksTab> {
        Binding(
            get: { pendingTab ?? viewModel.state.tab },
            set: { new in
                commit()
                creations.settle()
                pendingTab = new
                viewModel.send(.selectTab(new))
            }
        )
    }

    var showDone: Binding<Bool> {
        Binding(
            get: { !viewModel.state.hideDone },
            set: { if $0 == viewModel.state.hideDone { viewModel.send(.toggleHideDone) } }
        )
    }

    var noticeShown: Binding<Bool> {
        Binding(get: { viewModel.state.notice != nil }, set: { if !$0 { viewModel.send(.dismissNotice) } })
    }

    var draft: Binding<TaskDraft> {
        Binding(
            get: { session?.draft ?? TaskDraft(date: nil, projectId: nil) },
            set: { session?.draft = $0 }
        )
    }

    var controls: SpaceControls { SpaceControls(viewModel.state) }

    var searching: Bool { !viewModel.state.search.isEmpty }

    var pinnedIds: Set<String> { searching ? [] : Set(creations.pinned) }

    /// The tasks created since the list was settled, in the order they were written.
    var pinnedRows: [(row: TaskRow, kind: TaskSectionKind)] {
        guard !searching else { return [] }
        let found = viewModel.state.groups.flatMap { group in group.rows.map { (row: $0, kind: group.kind) } }
        return creations.pinned.compactMap { id in found.first { $0.row.id == id } }
    }

    var isEditingExisting: Bool {
        if case .existing? = session?.target { return true }
        return false
    }

    /// The groups to show: while searching, the ones that hold a result.
    var shownGroups: [TaskGroup] {
        searching ? viewModel.state.groups.filter { !$0.rows.isEmpty } : viewModel.state.groups
    }

    var showsNothingMatches: Bool { viewModel.state.matchesNothing }

    /// The filters that narrow the list, under the title: `Project: Home · Important`.
    var subtitle: String {
        let state = viewModel.state
        var parts: [String] = []
        if let projectId = state.projectId {
            let name = state.projectOptions.first { $0.id == projectId }?.title
                ?? String(localized: "tasks.filter.project", bundle: .module)
            let format = String(localized: "tasks.chip.project", bundle: .module)
            parts.append(String(format: format, locale: .current, name))
        }
        if state.flaggedOnly { parts.append(String(localized: "tasks.chip.flagged", bundle: .module)) }
        if state.habitsOnly { parts.append(String(localized: "tasks.chip.habits", bundle: .module)) }
        return parts.joined(separator: " · ")
    }
}
