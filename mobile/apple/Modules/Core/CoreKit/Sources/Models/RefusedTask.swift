/// What a new task held that was not stored.
public struct RefusedTask: Equatable, Sendable {

    // MARK: - Values
    public var title: String
    public var notes: String
    public var date: String?
    public var timeFrom: String?
    public var projectId: String?
    public var flagged: Bool
    public var assignees: [String]?

    // MARK: - Init
    public init(
        title: String,
        notes: String = "",
        date: String? = nil,
        timeFrom: String? = nil,
        projectId: String? = nil,
        flagged: Bool = false,
        assignees: [String]? = nil
    ) {
        self.title = title
        self.notes = notes
        self.date = date
        self.timeFrom = timeFrom
        self.projectId = projectId
        self.flagged = flagged
        self.assignees = assignees
    }
}
