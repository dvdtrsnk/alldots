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
            placeholder: { _ in allDone }
        )
    }

    /// The shown groups as the list that can be dragged in: the tasks without the ones created a moment ago, which
    /// stay where they were written, and the "all done" row in a group with no task.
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
            isEnabled: session == nil && !searching,
            canNest: { canNest($0, under: $1) },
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

    /// Whether the task `id` may be dropped under the task `parent`: neither repeats, and `parent` is not shown
    /// below it.
    func canNest(_ id: String, under parent: String) -> Bool {
        guard let group = viewModel.state.groups.first(where: { $0.rows.contains { $0.id == parent } }),
              let target = group.rows.firstIndex(where: { $0.id == parent }),
              let dragged = row(id),
              dragged.repeats == .never,
              group.rows[target].repeats == .never else { return false }
        guard let start = group.rows.firstIndex(where: { $0.id == id }) else { return true }
        let below = group.rows[(start + 1)...].prefix { $0.depth > dragged.depth }
        return !below.contains { $0.id == parent }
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
