import Foundation

/// Why a project cannot be put under another. The shared layer refuses a move it can see is invalid before it asks, and
/// the server's guard refuses the same four ways; the screen words each one itself.
public enum ProjectTreeRefusal: Equatable, Sendable, Hashable {

    /// The project would be its own parent.
    case ownParent
    /// One of the two is a project a module keeps for itself.
    case systemNotNestable
    /// The new parent lies below the project.
    case cycle
    /// The tree would grow deeper than the server allows.
    case depthExceeded
}

/// One project of a section of the all-projects list, nested as the shared layer drew the section. `depth` is 0 for a
/// row at the top of the section, whether or not the project lies under another one: it counts the projects above it
/// that the same section shows. `childCount` is the number of projects directly below it that the section shows when
/// it is open, so 0 means nothing to open; `expanded` is whether they are shown now. A `dimmed` project does not match
/// the quick filter, the search or the filters, and is shown only because a project below it does; it is always open.
/// `hasParent` is whether the project lies under another project at all, shown in this section or not; `closed` is
/// whether the project is over.
public struct ProjectTreeRow: Equatable, Sendable, Identifiable {

    public let row: CollectionRow
    public let depth: Int
    public let childCount: Int
    public let expanded: Bool
    public let dimmed: Bool
    public let hasParent: Bool
    public let closed: Bool

    public var id: String { row.id }

    public init(
        row: CollectionRow,
        depth: Int,
        childCount: Int,
        expanded: Bool,
        dimmed: Bool,
        hasParent: Bool = false,
        closed: Bool = false
    ) {
        self.row = row
        self.depth = depth
        self.childCount = childCount
        self.expanded = expanded
        self.dimmed = dimmed
        self.hasParent = hasParent
        self.closed = closed
    }
}

/// A project another project can be put under, with the names from the top level down to it, itself last.
public struct MoveCandidate: Equatable, Sendable, Identifiable {

    public let id: String
    public let title: String
    public let path: [String]
    /// The shared project it is in; nil for a personal one.
    public let spaceId: String?
    /// It is the root of a shared project.
    public let isShared: Bool

    public init(id: String, title: String, path: [String], spaceId: String? = nil, isShared: Bool = false) {
        self.id = id
        self.title = title
        self.path = path
        self.spaceId = spaceId
        self.isShared = isShared
    }
}

/// The "Move under..." choice for the project `projectId` named `title`: every project it may go under, in tree order
/// and narrowed to those whose path holds `search`. The top level is not a candidate; it is
/// `CollectionAction.Tree.clearParent`, offered while `canClearParent` (the project lies under another one).
public struct MovePicker: Equatable, Sendable {

    public let projectId: String
    public let title: String
    public let canClearParent: Bool
    public let search: String
    public let candidates: [MoveCandidate]

    public init(
        projectId: String,
        title: String = "",
        canClearParent: Bool = false,
        search: String,
        candidates: [MoveCandidate]
    ) {
        self.projectId = projectId
        self.title = title
        self.canClearParent = canClearParent
        self.search = search
        self.candidates = candidates
    }
}

/// What the all-projects page keeps besides the nested rows of its sections (`CollectionSection.tree`): the "Move
/// under..." choice and `refusal`, the last move that was refused for the tree's own reason, until the next move or
/// `CollectionAction.dismissWriteFailure`. It is set for the whole Projects database, whose projects nest.
public struct ProjectTreeView: Equatable, Sendable {

    public let picker: MovePicker?
    public let refusal: ProjectTreeRefusal?

    public init(picker: MovePicker? = nil, refusal: ProjectTreeRefusal? = nil) {
        self.picker = picker
        self.refusal = refusal
    }
}
