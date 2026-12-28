import CoreKit
import Foundation

/// What a task's card holds while it is open: what the person typed and picked. Leaving the card sends the whole draft
/// as a new task, or what differs from the task the card was opened on.
struct TaskDraft: Equatable {

    // MARK: - Values
    var title = ""
    var notes = ""
    var date: String?
    var timeFrom: String?
    var timeTo: String?
    var projectId: String?
    var flagged = false
    /// The people picked for a task of a shared project; `nil` keeps those it has, and for a new task gives it to
    /// the person who makes it.
    var assignees: [String]?

    // MARK: - Init
    /// The card of a new task, holding the day and the project the list presets.
    init(date: String?, projectId: String?) {
        self.date = date
        self.projectId = projectId
    }

    /// The card of an existing task, holding what it has.
    init(row: TaskRow) {
        title = row.title
        notes = row.notes
        date = row.date
        timeFrom = row.timeFrom
        timeTo = row.timeTo
        projectId = row.projectId
        flagged = row.flagged
    }

    /// The card of a new task that was refused, holding what was sent.
    init(refused task: RefusedTask) {
        title = task.title
        notes = task.notes
        date = task.date
        timeFrom = task.timeFrom
        projectId = task.projectId
        flagged = task.flagged
        assignees = task.assignees
    }

    // MARK: - Values
    /// Nothing is written in the card; what the list presets does not count.
    var isEmpty: Bool { isBlank && trimmedNotes.isEmpty }

    /// No title: a new task is not created, and an existing one keeps the title it has.
    var isBlank: Bool { trimmedTitle.isEmpty }

    /// A day for the task; without one it has no time either.
    mutating func setDate(_ day: String?) {
        date = day
        if day == nil {
            timeFrom = nil
            timeTo = nil
        }
    }

    /// Puts the task to another project. People picked for it belong to the tenant `from`, and go with a move to
    /// another one, which assigns the task itself.
    mutating func setProject(_ id: String?, from: String?, to: String?) {
        if from != to { assignees = nil }
        projectId = id
    }

    // MARK: - Assignees
    /// The people the picker opens with: the picked ones, else those of `row`, and of a new task the person.
    func chosenAssignees(of row: TaskRow?, me: String?) -> [String] {
        if let assignees { return assignees }
        if let row { return row.assignees.map(\.userId) }
        return me.map { [$0] } ?? []
    }

    /// What the card says about them; `nil` for nobody.
    func assigneesTitle(of row: TaskRow?) -> String? {
        if assignees == nil, row == nil { return String(localized: "tasks.editor.assignees.me", bundle: .module) }
        let ids = assignees ?? row?.assignees.map(\.userId) ?? []
        guard let first = ids.first else { return nil }
        if ids.count == 1, let known = row?.assignees.first(where: { $0.userId == first }) {
            return MemberWords.label(known)
        }
        return String(localized: "tasks.editor.assignees.count \(ids.count)", bundle: .module)
    }

    /// The start time of the task; its end stays and is dropped by the shared layer when it no longer follows.
    mutating func setTime(_ time: String?) {
        timeFrom = time
        if time == nil { timeTo = nil }
    }

    // MARK: - Actions
    /// The action that creates this draft as a task; `nil` for a blank title.
    func addAction(openDetails: Bool = false) -> TasksAction? {
        guard !isBlank else { return nil }
        return .add(
            title: trimmedTitle,
            notes: trimmedNotes,
            date: date,
            timeFrom: timeFrom,
            projectId: projectId,
            flagged: flagged,
            openDetails: openDetails,
            assignees: assignees
        )
    }

    /// The actions that make `row` what this draft says; none when nothing differs.
    func actions(changing row: TaskRow) -> [TasksAction] {
        var actions: [TasksAction] = []
        if !isBlank, trimmedTitle != row.title { actions.append(.rename(taskId: row.id, title: trimmedTitle)) }
        if trimmedNotes != row.notes { actions.append(.setNotes(taskId: row.id, notes: trimmedNotes)) }
        if flagged != row.flagged { actions.append(.flag(taskId: row.id, flagged: flagged)) }
        if date != row.date || timeFrom != row.timeFrom || timeTo != row.timeTo {
            actions.append(.reschedule(taskId: row.id, date: date, timeFrom: timeFrom, timeTo: timeTo))
        }
        if let assignees, Set(assignees) != Set(row.assignees.map(\.userId)) {
            actions.append(.setAssignees(taskId: row.id, userIds: assignees))
        }
        // Last: the people above are of the tenant the task leaves.
        if projectId != row.projectId { actions.append(.moveToProject(taskId: row.id, projectId: projectId)) }
        return actions
    }

    /// The change of `row` that leaving the card sends, with what the card showed of the task; `nil` when nothing
    /// differs.
    func change(of row: TaskRow) -> TasksAction? {
        let actions = actions(changing: row)
        return actions.isEmpty ? nil : .batch(actions, shown: ShownTask(row))
    }
}

// MARK: - Private
private extension TaskDraft {

    var trimmedTitle: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }

    var trimmedNotes: String { notes.trimmingCharacters(in: .whitespacesAndNewlines) }
}
