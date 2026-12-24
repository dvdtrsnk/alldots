/// The tasks of today one shared space holds in the member's day, listed below the personal ones.
public struct SpaceTaskGroup: Equatable, Sendable, Identifiable {

    public let spaceId: String
    public let spaceName: String
    /// The member can only read the space: its rows do not change.
    public let readOnly: Bool
    public let rows: [TaskRow]
    public var id: String { spaceId }

    public init(spaceId: String, spaceName: String, readOnly: Bool = false, rows: [TaskRow]) {
        self.spaceId = spaceId
        self.spaceName = spaceName
        self.readOnly = readOnly
        self.rows = rows
    }
}
