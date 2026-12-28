import CoreKit
import MacKit
import SwiftUI

// MARK: - Card
extension TasksPage {

    /// Opens the card of a new task on the day the list presets, or on `day`, `.some(nil)` for none.
    func beginNew(on day: String?? = nil) {
        // A member who only reads the shared project creates nothing in it.
        guard !state.readOnly else { return }
        commit()
        // The card is not part of what a search found.
        if isSearching { closeSearch() }
        session = TaskEditSession(
            target: .new,
            draft: TaskDraft(date: day ?? state.newTaskDate, projectId: state.projectId)
        )
        cardFocus = .title
        scroll.scrollTo(edge: .top)
    }

    func beginEditing(_ row: TaskRow) {
        // A card writes; a task the person only reads opens in its details.
        guard row.mayChange else { return open(row.id) }
        commit()
        session = TaskEditSession(target: .existing(row), draft: TaskDraft(row: row))
        cardFocus = .title
    }

    /// Ends the open card: a new task with a title is created, an existing one is changed by what differs.
    func commit() {
        guard let open = session else { return }
        session = nil
        cardFocus = nil
        switch open.target {
        case .new:
            if let add = open.draft.addAction() { create(add, from: open.draft) }
        case .existing(let row):
            var draft = open.draft
            // The people picked belong to the tenant the task was in; a task moved since is given by the move.
            if let now = rows.first(where: { $0.id == row.id }), now.spaceId != row.spaceId { draft.assignees = nil }
            if let change = draft.change(of: row) { write(change) }
        }
    }

    /// Return in the title: a new task is created and the card stays, empty, for the next one on the same day and in
    /// the same project; an existing one is changed.
    func submit() {
        guard let open = session, open.target == .new, let add = open.draft.addAction() else { return commit() }
        create(add, from: open.draft)
        session = TaskEditSession(
            target: .new,
            draft: TaskDraft(date: open.draft.date, projectId: open.draft.projectId)
        )
        cardFocus = .title
    }

    /// The details of the task in the card, which a new task gets by being created first.
    func openDetailsOfCard() {
        guard let open = session else { return }
        switch open.target {
        case .new:
            guard let add = open.draft.addAction(openDetails: true) else { return }
            session = nil
            cardFocus = nil
            create(add, from: open.draft)
        case .existing(let row):
            commit()
            self.open(row.id)
        }
    }

    /// Shows the oldest refused task in a card again, once no other card is written in.
    func reopenUnsaved() {
        guard let card = unsaved.next(over: session) else { return }
        if isSearching { closeSearch() }
        session = card
        cardFocus = .title
        scroll.scrollTo(edge: .top)
    }

    private func create(_ add: TasksAction, from draft: TaskDraft) {
        arrivals.expect(title: draft.title.trimmingCharacters(in: .whitespacesAndNewlines), in: state.groups)
        write(add)
    }

    /// Lights the rows of the tasks just created for a moment, so the eye finds them in their group.
    func showArrivals(in groups: [TaskGroup]) {
        let arrived = arrivals.arrived(in: groups)
        guard !arrived.isEmpty else { return }
        withAnimation(motion) { fresh.formUnion(arrived) }
        Task {
            try? await Task.sleep(for: .seconds(1.6))
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.5)) { fresh.subtract(arrived) }
        }
    }
}

// MARK: - Actions
extension TasksPage {

    /// Sends a change. It also closes the notice of an earlier one that failed, which would otherwise read as the
    /// answer to this one.
    func write(_ action: TasksAction) {
        if state.notice != nil { store.send(.dismissNotice) }
        store.send(action)
    }

    /// Changes what the list shows. The open card is ended first: its row can be among those that go.
    func narrow(_ action: TasksAction) {
        commit()
        store.send(action)
    }

    /// The writes of one gesture.
    func send(_ actions: [TasksAction]) {
        guard !actions.isEmpty else { return }
        write(actions.count == 1 ? actions[0] : .batch(actions))
    }

    /// Opens the details once the writes asked for before are answered, which the shared model waits for.
    func open(_ id: String) {
        commit()
        store.send(.openDetails(taskId: id))
    }

    /// While the details of a task are open at the side, they follow the selection, once it rests on a task.
    func showInPeek(_ cursor: MacListCursor<String>) {
        following?.cancel()
        guard cursor.selected.count == 1, let id = cursor.current, let row = rows.first(where: { $0.id == id }) else {
            return
        }
        let destination = MacDestination.item(kind: .task, id: id, spaceId: row.spaceId)
        guard case .item(.task, _, _)? = navigator.peeked, navigator.peeked != destination else { return }
        following = Task {
            guard (try? await Task.sleep(for: .milliseconds(120))) != nil else { return }
            // The details were closed or something else was opened there meanwhile.
            guard case .item(.task, _, _)? = navigator.peeked else { return }
            navigator.open(destination, .peek)
        }
    }

    func act(_ action: TaskRowView.Action, on row: TaskRow) {
        commit()
        switch action {
        case .toggle: write(.toggleDone(taskId: row.id))
        case .skip: write(.skip(taskId: row.id))
        case .toggleFlag: write(.flag(taskId: row.id, flagged: !row.flagged))
        case .pickDate: popover = TaskPopover(kind: .date, anchor: row.id, ids: writableTargets(of: row))
        case .pickProject: popover = TaskPopover(kind: .project, anchor: row.id, ids: writableTargets(of: row))
        }
    }

    private func writableTargets(of row: TaskRow) -> [String] {
        rows(targets(of: row)).filter(\.mayChange).map(\.id)
    }

    func perform(_ command: TaskCommand, on ids: [String]) {
        // The keys come here past the menu, which offers a command only for the tasks it can change.
        let rows = command.targets(in: rows(ids))
        guard let first = rows.first else { return }
        let ids = rows.map(\.id)
        let anchor = cursor.current.flatMap { ids.contains($0) ? $0 : nil } ?? first.id
        switch command {
        case .open: open(first.id)
        case .openInTab: navigator.open(.item(kind: .task, id: first.id, spaceId: first.spaceId), .backgroundTab)
        case .edit: beginEditing(first)
        case .toggleDone: send(TaskBulk.toggleDone(rows))
        case .skip: send(TaskBulk.skip(rows))
        case .toggleFlag: send(TaskBulk.toggleFlag(rows))
        case .move(let day): send(TaskBulk.move(rows, to: day))
        case .pickDate: popover = TaskPopover(kind: .date, anchor: anchor, ids: ids)
        case .pickProject: popover = TaskPopover(kind: .project, anchor: anchor, ids: ids)
        // One after the other: where each may go depends on where the one before went.
        case .indent: TaskBulk.topmost(ids, in: groups).forEach { write(.indent(taskId: $0)) }
        case .outdent: TaskBulk.topmost(ids, in: groups).reversed().forEach { write(.outdent(taskId: $0)) }
        case .askSemp:
            navigator.showSemp(about: rows.map(sempTarget))
        case .delete: delete(rows)
        }
    }

    private func delete(_ rows: [TaskRow]) {
        if TaskDeletion.asks(for: rows) { deleting = rows } else { deleteNow(rows.map(\.id)) }
    }

    func deleteNow(_ ids: [String]) {
        deleting = []
        if case .item(.task, let id, _)? = navigator.peeked, ids.contains(id) { navigator.closePeek() }
        write(ids.count == 1 ? .delete(taskId: ids[0]) : .deleteAll(taskIds: ids))
    }

    /// `command` on the selected tasks. A menu takes its keys before the text the person writes in, in the peek or in a
    /// search, gets them; there they are not about the list, and ⌘⌫ deletes to the start of the line.
    func performOnSelection(_ command: TaskCommand) {
        guard let text = WritingFocus.current else { return perform(command, on: selection) }
        if command == .delete { text.deleteToBeginningOfLine(nil) }
    }
}

// MARK: - Menu bar
extension TasksPage {

    var commands: [MacCommand] {
        let isIdle = session == nil && !selection.isEmpty
        let selected = rows(selection)
        func own(
            _ id: String,
            _ title: String.LocalizationValue,
            _ shortcut: MacShortcut?,
            _ command: TaskCommand
        ) -> MacCommand {
            MacCommand(
                id,
                title: String(localized: title, bundle: .module),
                shortcut: shortcut,
                isEnabled: isIdle && !command.targets(in: selected).isEmpty
            ) {
                performOnSelection(command)
            }
        }
        // The keys of the app's own "New task", which here writes the task into the list.
        let new = MacCommand(
            "tasks.new", title: String(localized: "tasks.add", bundle: .module), shortcut: MacShortcut("n")
        ) {
            beginNew()
        }
        return (state.readOnly ? [] : [new]) + [
            own("tasks.open", "tasks.menu.open", nil, .open),
            own("tasks.edit", "tasks.menu.edit", MacShortcut("e"), .edit),
            own(
                "tasks.complete", "tasks.menu.complete",
                MacShortcut(MacShortcut.return, [.command, .shift]), .toggleDone
            ),
            own("tasks.skip", "tasks.row.skip", nil, .skip),
            own("tasks.flag", "tasks.row.flag", MacShortcut("l", [.command, .shift]), .toggleFlag),
            own("tasks.date", "tasks.menu.date", MacShortcut("d"), .pickDate),
            own("tasks.project", "tasks.menu.project", MacShortcut("p", [.command, .option]), .pickProject),
            own("tasks.delete", "tasks.row.delete", MacShortcut(MacShortcut.delete), .delete)
        ] + viewCommands
    }

    private var viewCommands: [MacCommand] {
        TasksTab.offered.enumerated().map { index, tab in
            MacCommand(
                "tasks.tab.\(tab.identifier)",
                title: tab.title,
                menu: .view,
                shortcut: MacShortcut("\(index + 1)", [.command, .option]),
                isOn: tab == shownTab
            ) { select(tab) }
        } + [
            MacCommand(
                "tasks.showDone",
                title: String(localized: "tasks.showDone", bundle: .module),
                menu: .view,
                shortcut: MacShortcut("h", [.command, .shift]),
                isOn: !state.hideDone
            ) { narrow(.toggleHideDone) },
            MacCommand(
                "tasks.refresh",
                title: String(localized: "tasks.refresh", bundle: .module),
                menu: .view,
                shortcut: MacShortcut("r")
            ) { store.send(.refresh) },
            MacCommand(
                "tasks.search",
                title: String(localized: "tasks.search.command", bundle: .module),
                menu: .edit,
                shortcut: MacShortcut("f")
            ) { openSearch() }
        ]
    }
}

// MARK: - Keys
/// The single keys of the list: those of every list, Tab and ⇧Tab for the level, ⌥Space for "won't do" and Escape,
/// which also ends the search.
struct TasksKeys: ViewModifier {

    // MARK: - Dependencies
    let page: TasksPage

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .macListKeys(
                page.$cursor,
                ids: page.rowIds,
                isEnabled: isIdle,
                onOpen: { page.open($0) },
                onToggle: { page.perform(.toggleDone, on: $0) },
                onDelete: { page.perform(.delete, on: $0) }
            )
            .onMacKeyDown(isEnabled: isIdle) { press in
                switch press.key {
                case .tab where press.isPlain && !page.selection.isEmpty:
                    page.performOnSelection(press.isShift ? .outdent : .indent)
                case .space where press.isOption: page.performOnSelection(.skip)
                case .escape where page.selection.isEmpty && page.isSearching: page.closeSearch()
                case .upArrow, .downArrow, .leftArrow, .rightArrow, .return, .escape, .space, .tab, .delete,
                     .home, .end, .pageUp, .pageDown, .character: return false
                }
                return true
            }
            // The keyboard can leave an open card for a button of it, and a popover without a field never takes it;
            // Escape still ends them, and no other key reaches the list under them.
            .onMacKeyDown(isEnabled: !isIdle) { press in
                guard press.key == .escape else { return false }
                if page.popover != nil {
                    page.popover = nil
                } else if page.isFiltering {
                    page.isFiltering = false
                } else {
                    page.commit()
                }
                return true
            }
    }

    private var isIdle: Bool { page.session == nil && page.popover == nil && !page.isFiltering }
}
