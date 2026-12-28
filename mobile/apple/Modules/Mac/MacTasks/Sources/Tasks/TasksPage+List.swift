import CoreKit
import DesignSystem
import MacKit
import SwiftUI

// MARK: - List
extension TasksPage {

    private static let space = "tasks.list"
    private static let contentSpace = "tasks.content"

    var list: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 0) {
                    if !searching { newTask }
                    groupList
                    if state.matchesNothing { nothingMatches }
                    if !state.unavailableProjects.isEmpty { unavailable }
                    // The empty rest of the page ends what is open; a double click there starts a new task.
                    Color.clear
                        .frame(height: 160)
                        .contentShape(.rect)
                        .onTapGesture { clickBeside() }
                        .simultaneousGesture(TapGesture(count: 2).onEnded { beginNew() })
                        .accessibilityHidden(true)
                }
                .modifier(TasksColumn(isNarrow: isNarrow))
                .measuresScrollBarGutter($gutter)
                .coordinateSpace(.named(Self.contentSpace))
            }
            .onScrollPhaseChange { _, phase in moves.changed(to: phase) }
            .scrollPosition($scroll)
            .onDisappear {
                edgeScroll?.cancel()
                moves.changed(to: .idle)
            }
            .macEdgeOnceScrolled()
            .onScrollGeometryChange(for: TaskViewport.self) { TaskViewport($0) } action: { _, new in
                if new.offset != viewport.offset { moves.moved() }
                viewport = new
            }
            .opacity(state.switching ? Theme.Opacity.dimmed : 1)
            .animation(motion, value: state.switching)
            .background { Color.clear.contentShape(.rect).onTapGesture { clickBeside() } }
            .onChange(of: cursor) { old, new in
                if let id = new.current, id != old.current { proxy.scrollTo(TaskListLine.row(id)) }
                // A row that left the list hands the cursor on by itself; the peek stays on what the person is editing.
                if old.current.map(rowIds.contains) ?? true { showInPeek(new) }
            }
            .onChange(of: state.groups) { _, groups in showArrivals(in: groups) }
            // A task that was refused does not come.
            .onChange(of: state.notice) { _, notice in if notice != nil { arrivals = TaskArrivals() } }
            .modifier(TasksKeys(page: self))
        }
    }

    /// The shared projects whose tasks are missing from the list, as its last line.
    private var unavailable: some View {
        Label {
            Text(verbatim: String(
                format: String(localized: "tasks.unavailableProjects", bundle: .module),
                locale: .current,
                state.unavailableProjects.formatted(.list(type: .and))
            ))
        } icon: {
            Image(systemName: "exclamationmark.triangle")
        }
        .font(MacTypography.caption)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 10)
        .padding(.top, 14)
        .accessibilityIdentifier(MacTasksIdentifiers.unavailableProjects)
    }

    private var groupList: some View {
        LazyVStack(alignment: .leading, spacing: 0) {
            // One flat list: a task that moves to another group keeps its view, which a lazy stack with a section per
            // group would go on showing as it was.
            ForEach(TaskListEntry.entries(of: groups)) { entry in
                switch entry {
                case .header(let group): header(group)
                case .row(let row, let kind):
                    rowView(row, in: kind).modifier(TaskRowRestsInScroll(scroll: moves, isDragOver: drag.isOver))
                }
            }
        }
        .coordinateSpace(.named(Self.space))
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(Self.contentSpace)).minY } action: { top in
            drag.listTop = top
        }
        .overlay(alignment: .topLeading) { dropMark }
        .animation(motion, value: groups.map { $0.rows.map(\.id) })
        .onDrop(of: [.sempTarget], delegate: dropDelegate)
    }

    // MARK: - Groups
    private func header(_ group: TaskGroup) -> some View {
        TaskGroupHeader(group: group, add: addDay(of: group.kind).map { day in { beginNew(on: day) } })
            .padding(.top, 14)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.space)) } action: { frame in
                drag.frames[.header(group.kind)] = frame
            }
    }

    /// The day a task added from the header of a group starts on, `.some(nil)` for none; nil for a group of several
    /// days, which has no such button.
    private func addDay(of kind: TaskSectionKind) -> String?? {
        guard !searching, !state.readOnly else { return nil }
        switch kind {
        case .today: return TaskDateChoice.today.day(on: .now)
        case .tomorrow: return TaskDateChoice.tomorrow.day(on: .now)
        case .noDate: return .some(nil)
        case .late, .week, .later: return nil
        }
    }

    // MARK: - Rows
    @ViewBuilder
    private func rowView(_ row: TaskRow, in kind: TaskSectionKind) -> some View {
        if session?.editedId == row.id {
            card.padding(.vertical, 4)
        } else {
            TaskRowView(
                row: row,
                section: kind,
                isSelected: cursor.isSelected(row.id),
                isNarrow: isNarrow,
                isFresh: fresh.contains(row.id),
                act: { act($0, on: row) }
            )
            .opacity(drag.ids.contains(row.id) && drag.place != nil ? 0.4 : 1)
            .background { dropFill(row) }
            .onTapGesture { click(row) }
            .simultaneousGesture(TapGesture(count: 2).onEnded { open(row.id) })
            .onDrag { beginDrag(row) } preview: { TaskDragPreview(row: row, count: dragged(from: row).count) }
            .contextMenu { TaskRowMenu(rows: rows(targets(of: row)), perform: { perform($0, on: targets(of: row)) }) }
            .macPopover(item: popover(at: row), width: popover?.kind == .project ? 340 : 250) { shown in
                popoverContent(shown)
            }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.space)) } action: { frame in
                drag.frames[.row(row.id)] = frame
            }
            .accessibilityAction { open(row.id) }
        }
    }

    private func click(_ row: TaskRow) {
        commit()
        cursor.click(row.id, in: rowIds, modifiers: NSApp.currentEvent?.modifierFlags ?? [])
    }

    private func clickBeside() {
        if session == nil { cursor.clear() } else { commit() }
    }

    /// The tasks a menu or a drag of `row` is about: the selection when the row is in it, else the row alone.
    func targets(of row: TaskRow) -> [String] {
        cursor.isSelected(row.id) ? selection : [row.id]
    }

    // MARK: - Nothing
    @ViewBuilder private var nothingMatches: some View {
        if searching {
            MacStatusView(.empty(
                title: Text(verbatim: TasksWords.nothingFound(state.search)),
                symbol: "magnifyingglass",
                // The tab narrows the search, which is easy to overlook.
                action: shownTab == .all
                    ? nil : .init(Text("tasks.search.everywhere", bundle: .module)) { select(.all) }
            ))
            .frame(height: 220)
        } else {
            MacStatusView(.empty(
                title: Text("tasks.nothingMatches", bundle: .module),
                symbol: "line.3.horizontal.decrease",
                action: .init(Text("tasks.clearFilters", bundle: .module)) { narrow(.clearFilters) }
            ))
            .frame(height: 220)
        }
    }

    // MARK: - New task
    /// The row that opens the card of a new task, or the card.
    private var newTask: some View {
        Group {
            if session?.target == .new {
                // Its edge stands as far from the tabs as the words of the closed row.
                card.padding(.top, 4)
            } else if !state.readOnly {
                NewTaskRow { beginNew() }
            }
        }
        .padding(.top, 2)
    }

    private var card: some View {
        TaskCard(
            draft: Binding(
                get: { session?.draft ?? TaskDraft(date: nil, projectId: nil) },
                set: { session?.draft = $0 }
            ),
            isNew: session?.target == .new,
            allowsNoDate: session?.editedRow.map { $0.repeats == .never } ?? true,
            projects: state.projectOptions,
            row: session?.editedRow,
            me: state.me,
            models: models,
            focus: $cardFocus,
            submit: submit,
            finish: commit,
            openDetails: openDetailsOfCard
        )
    }
}

/// A line of the list: the title of a group or a task of it.
private enum TaskListEntry: Identifiable {

    case header(TaskGroup)
    case row(TaskRow, TaskSectionKind)

    var id: TaskListLine {
        switch self {
        case .header(let group): .header(group.kind)
        case .row(let row, _): .row(row.id)
        }
    }

    static func entries(of groups: [TaskGroup]) -> [TaskListEntry] {
        groups.flatMap { group in [.header(group)] + group.rows.map { .row($0, group.kind) } }
    }
}

// MARK: - Popovers
private extension TasksPage {

    func popover(at row: TaskRow) -> Binding<IdentifiedPopover?> {
        Binding(
            get: { popover.flatMap { $0.anchor == row.id ? IdentifiedPopover(value: $0) : nil } },
            set: { if $0 == nil, popover?.anchor == row.id { popover = nil } }
        )
    }

    @ViewBuilder
    func popoverContent(_ shown: IdentifiedPopover) -> some View {
        let rows = rows(shown.value.ids)
        switch shown.value.kind {
        case .date:
            ScheduleEditor(
                schedule: TaskBulk.commonSchedule(of: rows),
                hasMixedDays: Set(rows.map(\.date)).count > 1,
                allowsNoDate: rows.allSatisfy { $0.repeats == .never },
                change: { new in send(TaskBulk.reschedule(rows, from: TaskBulk.commonSchedule(of: rows), to: new)) },
                close: { popover = nil }
            )
        case .project:
            LocalProjectPicker(
                none: ProjectChoice(nil, title: String(localized: "tasks.editor.project.none", bundle: .module)),
                projects: state.projectOptions.map { ProjectChoice($0) },
                isPicked: { id in rows.allSatisfy { $0.projectId == id } },
                pick: { id in
                    send(rows.map { .moveToProject(taskId: $0.id, projectId: id) })
                    popover = nil
                }
            )
        }
    }
}

struct IdentifiedPopover: Identifiable {

    let value: TaskPopover
    var id: String { value.anchor + (value.kind == .date ? ".date" : ".project") }
}

// MARK: - Subviews
/// The title of a group with the number of its tasks and, where the group is one day, a button under the pointer that
/// adds a task to it; its menu and VoiceOver offer the same.
private struct TaskGroupHeader: View {

    let group: TaskGroup
    let add: (() -> Void)?
    @State private var isHovering = false

    var body: some View {
        HStack(spacing: 6) {
            Text(verbatim: group.kind.title)
                .font(MacTypography.sectionTitle)
                .foregroundStyle(group.kind == .late ? Theme.Colors.destructive : .primary)
                .accessibilityAddTraits(.isHeader)
                .accessibilityActions {
                    if let add { Button(action: add) { Text("tasks.add", bundle: .module) } }
                }
            if !group.rows.isEmpty {
                Text(verbatim: group.rows.count { !$0.done && !$0.skipped }.formatted())
                    .font(MacTypography.body.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            if let add {
                Button(action: add) { Image(systemName: "plus") }
                    .macButton(.icon)
                    .opacity(isHovering ? 1 : 0)
                    .macHelp(Text("tasks.add", bundle: .module))
                    .accessibilityIdentifier(MacTasksIdentifiers.groupAddPrefix + group.kind.identifier)
            }
            Spacer(minLength: 0)
        }
        .padding(.leading, 10)
        .frame(height: 32)
        .contentShape(.rect)
        .onHover { isHovering = $0 }
        .contextMenu {
            if let add { Button(action: add) { Text("tasks.add", bundle: .module) } }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacTasksIdentifiers.groupPrefix + group.kind.identifier)
    }
}

/// The row on top of the list that turns into the card of a new task.
private struct NewTaskRow: View {

    let begin: () -> Void

    var body: some View {
        Button(action: begin) {
            HStack(spacing: 6) {
                Circle()
                    .strokeBorder(Color.secondary.opacity(0.75), style: StrokeStyle(lineWidth: 1.25, dash: [2, 2.5]))
                    .frame(width: 17, height: 17)
                    .padding(4)
                Text("tasks.add", bundle: .module).font(MacTypography.body).foregroundStyle(.secondary)
                Spacer(minLength: 0)
            }
            .padding(.leading, 6)
            .frame(height: TaskRowView.height)
            .macRow()
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(MacTasksIdentifiers.addRow)
    }
}

// MARK: - Session
extension TaskEditSession {

    var editedRow: TaskRow? {
        if case .existing(let row) = target { row } else { nil }
    }
}
