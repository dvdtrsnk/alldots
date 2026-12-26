import Foundation

/// One item of a list: its title, status, date and the few values that say what it is.
public struct CollectionRow: Equatable, Sendable, Identifiable {

    public let id: String
    public let title: String
    public let group: FieldOption?
    public let date: String?
    public let subtitle: [FieldContent]
    public let fileType: String?
    /// The person's own stars (1 to 5) of a book, a film or the like; nil without any.
    public let rating: Int?
    /// The name of the subproject the item comes from, in a list of a project's subprojects' items when the item is
    /// tied to a project below it and not to the project itself; nil otherwise.
    public let subproject: String?
    /// The `#RRGGBB` colour of `subproject`, when it has one.
    public let subprojectColor: String?
    /// The `#RRGGBB` colour the item was given, as a project is; nil for an item without one.
    public let color: String?
    /// The shared project it is in; nil for a personal one.
    public let spaceId: String?
    /// It is the root of a shared project.
    public let isShared: Bool
    /// The person can only read it.
    public let readOnly: Bool
    /// The person may put it under another parent.
    public let takesNewParent: Bool
    public let takesNewSection: Bool

    public init(
        id: String,
        title: String,
        group: FieldOption?,
        date: String?,
        subtitle: [FieldContent],
        fileType: String?,
        rating: Int? = nil,
        subproject: String? = nil,
        subprojectColor: String? = nil,
        color: String? = nil,
        spaceId: String? = nil,
        isShared: Bool = false,
        readOnly: Bool = false,
        takesNewParent: Bool = true,
        takesNewSection: Bool = true
    ) {
        self.id = id
        self.title = title
        self.group = group
        self.date = date
        self.subtitle = subtitle
        self.fileType = fileType
        self.rating = rating
        self.subproject = subproject
        self.subprojectColor = subprojectColor
        self.color = color
        self.spaceId = spaceId
        self.isShared = isShared
        self.readOnly = readOnly
        self.takesNewParent = takesNewParent
        self.takesNewSection = takesNewSection
    }
}
