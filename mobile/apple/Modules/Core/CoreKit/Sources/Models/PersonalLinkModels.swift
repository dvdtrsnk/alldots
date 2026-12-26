import Foundation

/// An item the person alone has tied to a shared project.
public struct PersonalLinkItem: Equatable, Sendable, Identifiable {

    public let id: String
    public let title: String

    public init(id: String, title: String) {
        self.id = id
        self.title = title
    }
}

/// The items of one database of the person's own that are tied to a shared project.
public struct PersonalLinkGroup: Equatable, Sendable, Identifiable {

    public let databaseId: String
    public let databaseKey: String?
    public let databaseName: String?
    public let count: Int
    public let items: [PersonalLinkItem]

    public var id: String { databaseId }

    public init(
        databaseId: String,
        databaseKey: String?,
        databaseName: String?,
        count: Int,
        items: [PersonalLinkItem]
    ) {
        self.databaseId = databaseId
        self.databaseKey = databaseKey
        self.databaseName = databaseName
        self.count = count
        self.items = items
    }
}
