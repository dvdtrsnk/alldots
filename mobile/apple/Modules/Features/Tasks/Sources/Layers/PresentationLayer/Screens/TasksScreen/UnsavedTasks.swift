import CoreKit

/// The drafts of new tasks that were refused, each kept until a card can show it again.
struct UnsavedTasks: Equatable {

    // MARK: - Values
    private var drafts: [TaskDraft] = []

    // MARK: - Methods
    mutating func keep(_ draft: TaskDraft) { drafts.append(draft) }

    /// The card with the oldest draft, which is then no longer kept; nil while `open`, the card that is open, holds
    /// something, or when there is none.
    mutating func next(over open: TasksScreen.EditSession?) -> TasksScreen.EditSession? {
        guard open.map({ $0.target == .new && $0.draft.isEmpty }) ?? true, !drafts.isEmpty else { return nil }
        return TasksScreen.EditSession(target: .new, draft: drafts.removeFirst())
    }
}
