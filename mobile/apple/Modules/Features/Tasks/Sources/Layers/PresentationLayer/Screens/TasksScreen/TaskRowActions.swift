import CoreKit
import DesignSystem
import SwiftUI

/// What a task row offers besides its check mark, placed as Reminders places it. Swiped from the trailing edge: Delete
/// at the edge, which a full swipe performs, then Flag and Details. Swiped from the leading edge: Indent or Outdent. On
/// macOS a secondary click opens the same actions as a menu. A task with subtasks, or a repeating one, asks before it
/// is deleted, in a dialog that comes out of its row; any other task is deleted at once and offered back.
struct TaskRowActions: ViewModifier {

    // MARK: - Dependencies
    let row: TaskRow
    let send: (TasksAction) -> Void

    // MARK: - State
    @State private var confirmingDelete = false
    @Environment(\.spaceControls)
    private var controls

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .swipeActions(edge: .trailing, allowsFullSwipe: controls.canEdit && row.canDelete) {
                deleteButton
                flagButton
                detailsButton
            }
            .swipeActions(edge: .leading, allowsFullSwipe: false) { nestingButtons }
            .secondaryClickMenu {
                nestingButtons
                flagButton
                detailsButton
                if controls.canEdit { Divider() }
                deleteButton
            }
            .accessibilityActions {
                flagButton
                detailsButton
                nestingButtons
                deleteButton
            }
            .confirmationDialog(
                Text(deleteTitle),
                isPresented: $confirmingDelete,
                titleVisibility: .visible
            ) {
                Button(role: .destructive) { send(.delete(taskId: row.id)) } label: {
                    Text("details.delete.task", bundle: .module)
                }
            } message: {
                Text(row.hasSubtasks ? "tasks.delete.withSubtasks" : "tasks.delete.repeating", bundle: .module)
            }
    }
}

// MARK: - Subviews
private extension TaskRowActions {

    /// Deletes at once, which the system shows by taking the row away, or asks first and leaves the row in place.
    @ViewBuilder var deleteButton: some View {
        if !controls.canEdit || !row.canDelete {
            EmptyView()
        } else if asksBeforeDelete {
            Button { confirmingDelete = true } label: { deleteLabel }
                .tint(Theme.Colors.destructive)
                .accessibilityIdentifier(TasksIdentifiers.deletePrefix + row.id)
        } else {
            Button(role: .destructive) { send(.delete(taskId: row.id)) } label: { deleteLabel }
                .tint(Theme.Colors.destructive)
                .accessibilityIdentifier(TasksIdentifiers.deletePrefix + row.id)
        }
    }

    var deleteLabel: some View {
        Label { Text("tasks.row.delete", bundle: .module) } icon: { Image(systemName: "trash") }
    }

    @ViewBuilder var flagButton: some View {
        if controls.canEdit {
            Button { send(.flag(taskId: row.id, flagged: !row.flagged)) } label: {
                Label {
                    Text(row.flagged ? "tasks.row.unflag" : "tasks.row.flag", bundle: .module)
                } icon: {
                    Image(systemName: row.flagged ? "flag.slash" : "flag")
                }
            }
            .tint(.orange)
            .accessibilityIdentifier(TasksIdentifiers.flagPrefix + row.id)
        }
    }

    var detailsButton: some View {
        Button { send(.openDetails(taskId: row.id)) } label: {
            Label { Text("tasks.row.openDetails", bundle: .module) } icon: { Image(systemName: "info.circle") }
        }
        .tint(.gray)
        .accessibilityIdentifier(TasksIdentifiers.openDetailsPrefix + row.id)
    }

    @ViewBuilder var nestingButtons: some View {
        if row.canIndent && controls.canEdit {
            Button { send(.indent(taskId: row.id)) } label: {
                Label {
                    Text("tasks.row.indent", bundle: .module)
                } icon: {
                    Image(systemName: "arrow.right.to.line")
                }
            }
            .tint(Theme.Colors.accent)
            .accessibilityIdentifier(TasksIdentifiers.indentPrefix + row.id)
        }
        if row.canOutdent && controls.canEdit {
            Button { send(.outdent(taskId: row.id)) } label: {
                Label {
                    Text("tasks.row.outdent", bundle: .module)
                } icon: {
                    Image(systemName: "arrow.left.to.line")
                }
            }
            .tint(.gray)
            .accessibilityIdentifier(TasksIdentifiers.outdentPrefix + row.id)
        }
    }
}

// MARK: - Helpers
private extension TaskRowActions {

    /// Deleting the task takes more than the row: its subtasks, or every occurrence of its series.
    var asksBeforeDelete: Bool { row.hasSubtasks || row.repeats != .never }

    var deleteTitle: String {
        String(format: String(localized: "tasks.delete.title", bundle: .module), locale: .current, row.title)
    }
}

// MARK: - View
extension View {

    /// The swipe actions, the menu and the delete question of the task `row`.
    func taskRowActions(_ row: TaskRow, send: @escaping (TasksAction) -> Void) -> some View {
        modifier(TaskRowActions(row: row, send: send))
    }
}
