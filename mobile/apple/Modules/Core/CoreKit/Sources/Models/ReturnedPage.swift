/// A page an ended sharing left at a person or company of the person's own; `title` is the project's name.
public struct ReturnedPage: Equatable, Sendable, Identifiable {

    public let id: String
    public let title: String
    public let createdAt: String

    public init(id: String, title: String, createdAt: String) {
        self.id = id
        self.title = title
        self.createdAt = createdAt
    }
}
