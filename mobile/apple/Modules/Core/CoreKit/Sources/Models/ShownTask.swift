/// What a task's card shows of the task it is opened on, in the fields a person changes there.
public struct ShownTask: Equatable, Sendable {

    public let title: String
    public let notes: String
    public let date: String?
    public let timeFrom: String?
    public let timeTo: String?
    public let projectId: String?
    public let flagged: Bool

    public init(_ row: TaskRow) {
        title = row.title
        notes = row.notes
        date = row.date
        timeFrom = row.timeFrom
        timeTo = row.timeTo
        projectId = row.projectId
        flagged = row.flagged
    }

    /// What a card opened on `row` showed, when the lists of `state` show the task otherwise by now.
    public init?(_ row: TaskRow, changedIn state: TasksState) {
        let rows = state.groups.flatMap(\.rows) + state.spaceGroups.flatMap(\.rows)
        self.init(row)
        guard let now = rows.first(where: { $0.id == row.id }), Self(now) != self else { return nil }
    }
}
