import CoreKit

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
    /// Whom the task is for, by user id, as picked in the card; `nil` leaves what the task has, and on a new task the
    /// choice to the server, which gives it to its maker.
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

    /// The start time of the task; its end stays and is dropped by the shared layer when it no longer follows.
    mutating func setTime(_ time: String?) {
        timeFrom = time
        if time == nil { timeTo = nil }
    }

    /// Puts the task in another project. A project of another tenant, and none, forgets the people picked: they are
    /// members of the tenant left, and a move gives the task to the person who moves it.
    mutating func setProject(_ id: String?, in projects: [TaskFilterOption]) {
        if Self.space(of: id, in: projects) != Self.space(of: projectId, in: projects) { assignees = nil }
        projectId = id
    }

    /// The shared project's tenant the project `id` is in; `nil` for a personal project and for none.
    static func space(of id: String?, in projects: [TaskFilterOption]) -> String? {
        projects.first { $0.id == id }?.spaceId
    }

    /// Whether the draft takes `row` to another tenant, which the shared layer asks about first.
    func leavesTenant(of row: TaskRow, in projects: [TaskFilterOption]) -> Bool {
        let chosen = projects.first { $0.id == projectId }
        return projectId != row.projectId && (projectId == nil || chosen != nil) && chosen?.spaceId != row.spaceId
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
        if projectId != row.projectId { actions.append(.moveToProject(taskId: row.id, projectId: projectId)) }
        return actions
    }

    /// The change of `row` that leaving the card sends, with what the card showed of the task; `nil` when nothing
    /// differs. People picked for a task that `live` shows in another tenant by now are dropped: the move gave it.
    func change(of row: TaskRow, live: TaskRow? = nil) -> TasksAction? {
        var draft = self
        if let live, live.spaceId != row.spaceId { draft.assignees = nil }
        let actions = draft.actions(changing: row)
        return actions.isEmpty ? nil : .batch(actions, shown: ShownTask(row))
    }
}

// MARK: - Private
private extension TaskDraft {

    var trimmedTitle: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }

    var trimmedNotes: String { notes.trimmingCharacters(in: .whitespacesAndNewlines) }
}
