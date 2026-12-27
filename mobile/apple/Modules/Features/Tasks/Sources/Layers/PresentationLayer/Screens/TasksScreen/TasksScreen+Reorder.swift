import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Reorder
extension TasksScreen {

    /// The groups with their tasks, which can be held and dragged to another place or group as blocks are in a note
    /// (`reorderable(_:)`).
    var groups: some View {
        ReorderableSections(
            session: reorder,
            sections: reorderSections,
            header: { groupHeader($0) },
            item: { id, kind in
                if let row = row(id) { rowView(row, in: kind) }
            },
            placeholder: { _ in
                Color.clear
                    .frame(height: 1)
                    .listRowInsets(EdgeInsets())
                    .listRowSeparator(.hidden)
                    .accessibilityHidden(true)
            }
        )
    }

    /// The shown groups as the list that can be dragged in: the tasks without the ones created a moment ago, which
    /// stay where they were written, and an invisible row in a group with no task, where a task can be dropped.
    var reorderSections: [ReorderSection<TaskSectionKind, String>] {
        shownGroups.map { group in
            ReorderSection(
                id: group.kind,
                items: group.rows.map(\.id).filter { !pinnedIds.contains($0) },
                showsPlaceholder: group.rows.isEmpty && !searching
            )
        }
    }

    func row(_ id: String) -> TaskRow? {
        viewModel.state.groups.lazy.flatMap(\.rows).first { $0.id == id }
    }

    /// The list in which the tasks of the groups are dragged: not while a card is open or the list is searched, and
    /// never into the late group from another one. Held over the middle of another task a task goes under it, as in
    /// Reminders; put between tasks it takes the level of the task below, which the line shows by its indent.
    func reorderable(_ list: some View) -> some View {
        list.reorderArea(
            reorder,
            isEnabled: session == nil && !searching && !isSearching && controls.canEdit,
            canNest: { id, target in
                guard let task = row(id), let onto = row(target) else { return false }
                return Self.canNest(task, under: onto)
            },
            canDrop: { $0.destination != .late || $0.from == .late },
            onMove: { move in
                let action = TasksAction.moveTask(
                    taskId: move.item,
                    section: move.destination,
                    afterTaskId: move.after,
                    beforeTaskId: move.before,
                    ontoTaskId: move.onto
                )
                viewModel.send(action)
            },
            lineIndent: { id in TaskRowView.indentWidth * CGFloat(row(id)?.depth ?? 0) },
            preview: { dragPreview($0) }
        )
    }

    /// Whether `task` can be dropped onto `target` to become its subtask: not across tenants, and not by or under a
    /// task the person only reads.
    static func canNest(_ task: TaskRow, under target: TaskRow) -> Bool {
        task.nestTargets.contains(target.id) && task.spaceId == target.spaceId && !task.readOnly && !target.readOnly
    }

    /// The task under the finger while it is dragged, as it looks in its group.
    @ViewBuilder
    func dragPreview(_ id: String) -> some View {
        if let group = viewModel.state.groups.first(where: { $0.rows.contains { $0.id == id } }),
           let row = group.rows.first(where: { $0.id == id }) {
            rowView(row, in: group.kind)
        }
    }
}
