import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Reorder
extension TasksScreen {

    /// The groups with their tasks, which can be dragged to another place or group as in Reminders; not while a card
    /// is open or the list is searched, and never into the late group from another one.
    var groups: some View {
        ReorderableSections(
            sections: reorderSections,
            isEnabled: session == nil && !searching,
            canDrop: { $0.destination != .late || $0.from == .late },
            onMove: { move in
                let action = TasksAction.moveTask(
                    taskId: move.item,
                    section: move.destination,
                    afterTaskId: move.after,
                    beforeTaskId: move.before
                )
                viewModel.send(action)
            },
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
}
