import CoreKit
import SwiftUI

// MARK: - Actions
extension TasksScreen {

    private var preset: TaskDraft {
        TaskDraft(date: viewModel.state.newTaskDate, projectId: viewModel.state.projectId)
    }

    func beginNew() {
        commit()
        session = EditSession(target: .new, draft: preset)
        focus = .title
    }

    /// A member who can only read has no card to edit: their tap on a task opens its Podrobnosti.
    func beginEditing(_ row: TaskRow) {
        guard !SpaceControls(row, in: viewModel.state).tapOpensDetails else { return viewModel.send(.openDetails(taskId: row.id)) }
        commit()
        session = EditSession(target: .existing(row), draft: TaskDraft(row: row))
        focus = .title
    }

    /// Ends the open card: a new task with a title is created, an existing one is changed by what differs.
    func commit() {
        guard let open = session else { return }
        session = nil
        focus = nil
        cardFrame = .zero
        switch open.target {
        case .new:
            if let add = open.draft.addAction() { create(add, from: open.draft) }
        case .existing(let row):
            var draft = open.draft
            // The people picked belong to the tenant the task was in; a task moved since is given by the move.
            if let now = self.row(row.id), now.spaceId != row.spaceId { draft.assignees = nil }
            if let change = draft.change(of: row) { viewModel.send(change) }
        }
    }

    /// Return in the title: a new task is created and the card opens again, empty; an existing one is changed.
    func submit() {
        guard let open = session else { return }
        guard case .new = open.target else { return commit() }
        guard let add = open.draft.addAction() else { return commit() }
        create(add, from: open.draft)
        session = EditSession(target: .new, draft: preset)
        focus = .title
    }

    /// Shows the oldest refused task in a card again, once no other card is written in and the list offers the card.
    func reopenUnsaved() {
        guard controls.canEdit, !searching, !isSearching, let card = viewModel.unsaved.next(over: session) else {
            return
        }
        session = card
        focus = .title
    }

    /// Sends a new task and keeps it where it was written until the list is settled.
    private func create(_ add: TasksAction, from draft: TaskDraft) {
        creations.expect(title: draft.title.trimmingCharacters(in: .whitespacesAndNewlines), in: viewModel.state.groups)
        viewModel.send(add)
    }

    /// The Podrobnosti of the task in the card, which a new task gets by being created first.
    func openDetails() {
        guard let open = session else { return }
        switch open.target {
        case .new:
            guard let add = open.draft.addAction(openDetails: true) else { return }
            session = nil
            focus = nil
            cardFrame = .zero
            create(add, from: open.draft)
        case .existing(let row):
            let asks = open.draft.leavesTenant(of: row, in: viewModel.state.projectOptions)
            commit()
            if asks {
                viewModel.openDetailsAfterMove(taskId: row.id)
            } else {
                viewModel.send(.openDetails(taskId: row.id))
            }
        }
    }

    /// A tick, which first ends the card that is open.
    func checked(_ action: TasksAction) {
        commit()
        viewModel.send(action)
    }

    func tapEmptyArea() {
        guard controls.canEdit else { return }
        if session == nil { beginNew() } else { commit() }
    }
}
