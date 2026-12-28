import CoreKit
import ItemMoves
import MacKit
import SwiftUI

/// The task lists: today, planned and all, grouped by day, with a field that adds a task on top. A task is ticked,
/// dated, filed and flagged in its row, dragged to another place, day or parent, and opens its details at the side.
/// Several tasks can be selected and changed at once.
struct TasksPage: View {

    // MARK: - Dependencies
    let models: any ScreenModelFactory
    @StateObject var store: TasksStore
    @StateObject var drag = TaskDragSession()
    @Environment(\.macNavigator)
    var navigator
    @Environment(\.undoManager)
    var undoManager
    @Environment(\.accessibilityReduceMotion)
    var reduceMotion
    @Environment(\.macPageIsActive)
    private var isActive

    // MARK: - State
    @State var cursor = MacListCursor<String>()
    /// The card that is open: a new task, or a task of the list.
    @State var session: TaskEditSession?
    @State var cardFocus: TaskCard.Field?
    /// The tab the person just chose, kept until the shared state says it too, so the switch does not jump back.
    @State var pendingTab: TasksTab?
    @State var popover: TaskPopover?
    /// The tasks whose delete waits for an answer.
    @State var deleting: [TaskRow] = []
    @State var arrivals = TaskArrivals()
    /// The new tasks that were refused, which come back into a card.
    @State var unsaved = UnsavedTasks()
    @State var fresh: Set<String> = []
    @State var isFiltering = false
    @State var isSearching = false
    @FocusState var searchHasFocus: Bool
    @State var query = ""
    @State var width: CGFloat = 0
    @State var gutter: CGFloat = 0
    @State var scroll = ScrollPosition()
    @State var viewport = TaskViewport()
    @State var moves = TaskListScroll()
    @State var edgeScroll: Task<Void, Never>?
    /// The details that will follow the selection once it rests.
    @State var following: Task<Void, Never>?

    // MARK: - Init
    init(start: TasksStart, models: any ScreenModelFactory) {
        self.models = models
        _store = StateObject(wrappedValue: ScreenStore(models.makeTasks(start: start)))
    }

    // MARK: - Body
    var body: some View {
        content
            .overlay(alignment: .bottom) { notices }
            .macPage(
                title: String(localized: "tasks.title", bundle: .module),
                breadcrumb: breadcrumb,
                status: { if isSearching { searchField } },
                actions: { headerActions },
                menu: { headerMenu }
            )
            .macCommands(commands)
            .confirmationDialog(
                Text(verbatim: TaskDeletion.title(of: deleting)),
                isPresented: Binding(get: { !deleting.isEmpty }, set: { if !$0 { deleting = [] } }),
                titleVisibility: .visible,
                presenting: deleting
            ) { rows in
                Button(role: .destructive) { deleteNow(rows.map(\.id)) } label: {
                    Text(verbatim: TaskDeletion.button(for: rows))
                }
            } message: { rows in
                Text(verbatim: TaskDeletion.message(of: rows))
            }
            // On a view of its own: of two dialogs on one view only one would show.
            .background {
                Color.clear.itemMoveQuestion(
                    state.move,
                    isReady: popover == nil && !isFiltering && deleting.isEmpty,
                    confirm: { store.send(.confirmMove) },
                    dismiss: { store.send(.dismissMove) }
                )
            }
            .observing(store) { effect in
                switch effect {
                case .openDetails(let id, let spaceId):
                    navigator.open(.item(kind: .task, id: id, spaceId: spaceId), .peek)
                case .addRefused(let task):
                    unsaved.keep(TaskDraft(refused: task))
                    if isActive { reopenUnsaved() }
                case .added: break
                }
            }
            .onChange(of: session == nil) { _, closed in if closed, isActive { reopenUnsaved() } }
            // A page behind another one stays alive for a while; what its card holds is saved as the person leaves it.
            .onChange(of: isActive) { _, active in if active { reopenUnsaved() } else { commit() } }
            .macSavesOnLeaving {
                commit()
                store.keep(while: \.isWriting, isRefused: \.isRefused)
            }
            .onDisappear {
                following?.cancel()
                edgeScroll?.cancel()
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacTasksIdentifiers.page)
    }
}

// MARK: - Leaving
extension TasksState {

    /// Whether a change or a move to another project still waits for the server.
    var isWriting: Bool { saving || move.isBeingMade }
    /// Whether the last change or move was not made.
    var isRefused: Bool { notice != nil || move.isRefused }
}

// MARK: - Content
private extension TasksPage {

    @ViewBuilder var content: some View {
        if case .loading = state.phase {
            MacStatusView(.loading)
        } else {
            Group {
                if case .failure(let failure) = state.phase {
                    MacStatusView(.failure(failure) { store.send(.retry) })
                } else {
                    list
                }
            }
            // A list that did not load leaves the way to the other ones.
            .macPageBar { toolbar }
            .holdsScrollBarGutter()
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .onChange(of: state.tab) { _, _ in pendingTab = nil }
        }
    }

    /// The task deleted last, offered back for a moment, or the change that was not saved.
    var notices: some View {
        VStack(spacing: MacMetrics.Spacing.small) {
            if let notice = state.notice {
                NoticeBar(
                    symbol: "exclamationmark.triangle.fill",
                    text: TasksWords.notSaved(notice),
                    action: Text("tasks.notice.ok", bundle: .module),
                    textIdentifier: MacTasksIdentifiers.notice,
                    actionIdentifier: MacTasksIdentifiers.noticeDismiss
                ) { store.send(.dismissNotice) }
            }
            if let deleted = state.deleted {
                NoticeBar(
                    text: TaskDeletion.done(deleted),
                    action: Text("tasks.undo", bundle: .module),
                    textIdentifier: MacTasksIdentifiers.deletedBanner,
                    actionIdentifier: MacTasksIdentifiers.undoButton
                ) { undoManager?.undo() }
            }
        }
        .padding(16)
        .animation(motion, value: state.deleted)
        .animation(motion, value: state.notice)
    }
}

// MARK: - State
extension TasksPage {

    var state: TasksState { store.state }

    var motion: Animation? { reduceMotion ? nil : MacMetrics.animation }

    var isNarrow: Bool { width > 0 && width < 600 }

    var searching: Bool { !state.search.isEmpty }

    /// The groups to show: while searching, the ones that hold a result.
    var groups: [TaskGroup] {
        searching ? state.groups.filter { !$0.rows.isEmpty } : state.groups
    }

    var rows: [TaskRow] { groups.flatMap(\.rows) }

    var rowIds: [String] { rows.map(\.id) }

    func rows(_ ids: [String]) -> [TaskRow] { rows.filter { ids.contains($0.id) } }

    var selection: [String] { cursor.selection(in: rowIds) }

    /// The project the list is narrowed to stands in front of the page's title.
    private var breadcrumb: [MacCrumb] {
        guard let id = state.projectId, let project = state.projectOptions.first(where: { $0.id == id }) else {
            return []
        }
        return [MacCrumb(
            project.title,
            icon: MacPageIcon(symbol: "folder", hex: project.color),
            destination: .project(id: id, spaceId: project.spaceId)
        )]
    }
}

/// The card that is open, with what the person has written in it so far.
struct TaskEditSession: Equatable {

    enum Target: Equatable {

        case new
        case existing(TaskRow)
    }

    let target: Target
    var draft: TaskDraft

    var editedId: String? {
        if case .existing(let row) = target { row.id } else { nil }
    }
}

/// A popover over a row of the list and the tasks it changes.
struct TaskPopover: Equatable {

    enum Kind: Equatable {

        case date, project
    }

    let kind: Kind
    /// The row it stands at.
    let anchor: String
    let ids: [String]
}
