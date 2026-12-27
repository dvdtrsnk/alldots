import CoreKit
import DesignSystem
import ItemMoves
import SwiftUI

/// The member picker the open card asked for: the tenant whose members are offered, who is picked and the task, `nil`
/// for a new one. What it confirms goes into the card's draft and is sent when the card is left.
struct MemberPick: Identifiable, Equatable {

    let spaceId: String
    let chosen: [String]
    let taskId: String?
    var id: String { "\(spaceId)/\(taskId ?? "")" }
}

// MARK: - Assignees
extension TasksScreen {

    /// The assignees chip of the open card; `nil` where it offers none.
    var assigneesChip: TaskAssigneesButton.Chip? {
        guard let open = session else { return nil }
        return TaskAssigneesButton.chip(
            for: open.draft,
            row: open.target.row.map { row($0.id) ?? $0 },
            projects: viewModel.state.projectOptions
        )
    }

    func pickAssignees(_ chip: TaskAssigneesButton.Chip) {
        guard let open = session else { return }
        memberPick = MemberPick(
            spaceId: chip.spaceId,
            chosen: chip.chosen ?? viewModel.state.me.map { [$0] } ?? [],
            taskId: open.target.row?.id
        )
    }

    func memberPicker(_ pick: MemberPick) -> some View {
        NavigationStack {
            MemberPickerScreen(
                viewModel: MemberPickerViewModel(model: makeMembers(pick.spaceId, pick.chosen)) { userIds in
                    session?.take(userIds, from: pick, projects: viewModel.state.projectOptions)
                }
            )
        }
    }

    /// The question before a move, which waits while the screen shows a sheet of its own. The next offer of several
    /// tasks moved together is a new alert.
    var moveQuestion: some View {
        Color.clear
            .itemMoveQuestion(
                viewModel.state.move,
                isReady: memberPick == nil,
                confirm: { viewModel.send(.confirmMove) },
                dismiss: { viewModel.send(.dismissMove) }
            )
            .id(viewModel.state.move.offer?.itemId)
    }
}

// MARK: - Session
extension TasksScreen.EditSession.Target {

    /// The task being edited, as the card was opened on it; `nil` for a new one.
    var row: TaskRow? {
        guard case .existing(let row) = self else { return nil }
        return row
    }
}

extension TasksScreen.EditSession {

    /// Takes what the picker confirmed, unless the card meanwhile holds another task or a project of another tenant.
    mutating func take(_ userIds: [String], from pick: MemberPick, projects: [TaskFilterOption]) {
        guard target.row?.id == pick.taskId,
              TaskDraft.space(of: draft.projectId, in: projects) == pick.spaceId else { return }
        draft.assignees = userIds
    }
}
