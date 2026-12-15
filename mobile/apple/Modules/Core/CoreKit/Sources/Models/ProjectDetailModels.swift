import Foundation

/// A project as the detail of a project lists it: the one above it, or one below it.
public struct ProjectLine: Equatable, Sendable, Identifiable {

    public let id: String
    public let title: String
    public let color: String?
    /// The project is done or archived.
    public let closed: Bool

    public init(id: String, title: String, color: String?, closed: Bool) {
        self.id = id
        self.title = title
        self.color = color
        self.closed = closed
    }
}

/// A project below the one the detail shows. `depth` is 1 for a direct subproject, 2 for one of its own, and so on.
public struct SubprojectLine: Equatable, Sendable, Identifiable {

    public let project: ProjectLine
    public let depth: Int

    public var id: String { project.id }

    public init(project: ProjectLine, depth: Int) {
        self.project = project
        self.depth = depth
    }
}

/// The status a project was just given that ends it.
public enum ProjectCloseStatus: String, Equatable, Sendable {

    case done
    case archived
}

/// The offer to close the subprojects too: the project was set to `status` while `count` of the projects below it are
/// still active.
public struct CloseOffer: Equatable, Sendable {

    public let status: ProjectCloseStatus
    public let count: Int

    public init(status: ProjectCloseStatus, count: Int) {
        self.status = status
        self.count = count
    }
}

/// What a project's detail shows beside its fields: its `parent` (nil for a top-level project), every project below it
/// as `subprojects` (parents before their children), and whether its related collections count the subprojects' items
/// as well (`includeSubprojects`; false is "Only this project"). `closeOffer` is the offer to close the subprojects
/// too, and `closing` is true while they are being closed.
public struct ProjectView: Equatable, Sendable {

    public let parent: ProjectLine?
    public let subprojects: [SubprojectLine]
    public let includeSubprojects: Bool
    public let closeOffer: CloseOffer?
    public let closing: Bool

    public init(
        parent: ProjectLine?,
        subprojects: [SubprojectLine],
        includeSubprojects: Bool,
        closeOffer: CloseOffer?,
        closing: Bool
    ) {
        self.parent = parent
        self.subprojects = subprojects
        self.includeSubprojects = includeSubprojects
        self.closeOffer = closeOffer
        self.closing = closing
    }
}
