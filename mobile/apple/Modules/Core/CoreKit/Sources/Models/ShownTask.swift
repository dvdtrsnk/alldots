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
}
