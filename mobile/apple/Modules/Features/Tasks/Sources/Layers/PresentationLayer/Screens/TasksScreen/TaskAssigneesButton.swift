import CoreKit
import DesignSystem
import SwiftUI

/// The people of a task in its card: a glass circle that becomes a chip saying whom the task is for. A tap opens the
/// member picker of the project.
struct TaskAssigneesButton: View {

    // MARK: - Dependencies
    let title: String?
    let open: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: open) {
            TaskPropertyLabel(symbol: "person.crop.circle.badge.checkmark", title: title, tint: nil)
        }
        .propertyButton(isChip: title != nil)
        .accessibilityLabel(Text("member.assignees.title", bundle: .module))
        .accessibilityValue(Text(title ?? ""))
        .accessibilityIdentifier(TasksIdentifiers.editorAssignees)
    }
}

// MARK: - State
extension TaskAssigneesButton {

    /// The chip the card offers: `nil` where a task has nobody to be given to, else what it says. A new task has it in
    /// a shared project; a task being edited only while the chosen project stays in the task's own tenant and the
    /// person may change it.
    static func chip(for draft: TaskDraft, row: TaskRow?, projects: [TaskFilterOption]) -> Chip? {
        let space = TaskDraft.space(of: draft.projectId, in: projects)
        guard let space else { return nil }
        if let row, row.readOnly || row.spaceId != space { return nil }
        return Chip(
            spaceId: space,
            title: title(for: draft, row: row),
            chosen: draft.assignees ?? row?.assignees.map(\.userId)
        )
    }

    /// What the chip says; `nil` leaves the round button alone.
    private static func title(for draft: TaskDraft, row: TaskRow?) -> String? {
        guard let row else { return newTaskTitle(draft.assignees) }
        let ids = draft.assignees ?? row.assignees.map(\.userId)
        if ids.isEmpty { return nil }
        if ids.count == 1, let member = row.assignees.first(where: { $0.userId == ids[0] }) {
            return MemberFormatting.label(member)
        }
        return count(ids.count)
    }

    /// What a new task says about who it is for: left alone it goes to the person themselves.
    static func newTaskTitle(_ ids: [String]?) -> String {
        guard let ids else { return String(localized: "tasks.editor.assignees.me", bundle: .module) }
        return ids.isEmpty ? String(localized: "member.assignees.none", bundle: .module) : count(ids.count)
    }

    private static func count(_ count: Int) -> String {
        String(localized: "tasks.editor.assignees.count \(count)", bundle: .module)
    }

    /// The offered chip: the tenant whose members are picked, what it says and who is picked now, `nil` for the
    /// untouched chip of a new task.
    struct Chip: Equatable {
        let spaceId: String
        let title: String?
        let chosen: [String]?
    }
}
