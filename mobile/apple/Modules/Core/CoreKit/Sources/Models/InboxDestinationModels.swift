import Foundation

/// The space and its project a card goes into.
public struct InboxSpaceTarget: Equatable, Sendable {

    public let spaceId: String
    public let spaceName: String
    public let project: ProjectRef

    public init(spaceId: String, spaceName: String, project: ProjectRef) {
        self.spaceId = spaceId
        self.spaceName = spaceName
        self.project = project
    }
}

/// Where a card that may go into a space goes: into `target`, or into the personal tenant when it is nil. `omitted`
/// names the values of the card that would stay behind; `omitsUnnamed` is `true` when some of them have no name.
public struct InboxDestination: Equatable, Sendable {

    public let target: InboxSpaceTarget?
    public let omitted: [String]
    public let omitsUnnamed: Bool

    public init(target: InboxSpaceTarget? = nil, omitted: [String] = [], omitsUnnamed: Bool = false) {
        self.target = target
        self.omitted = omitted
        self.omitsUnnamed = omitsUnnamed
    }
}

/// Why the server refused to confirm a card into a space.
public enum InboxSpaceRefusal: CaseIterable, Equatable, Sendable {

    /// The card or the space is unknown, or the person is no member of the space any more.
    case notFound
    /// The person does not own the space.
    case notOwner
    /// The project is closed or in the trash, or the space does not have it.
    case projectUnavailable
    /// An app module the card writes to is switched off in the space.
    case moduleOff
    /// The card may not go into a space any more.
    case notForSpace
    /// The project already has a company, and the card would give it another one.
    case projectHasCompany
    /// The card changed meanwhile.
    case cardChanged
}

/// The choice of the destination of the card `cardId`: the spaces the person owns, the one being picked, nil before one
/// is, and its open projects.
public struct InboxDestinationPicker: Equatable, Sendable {

    public let cardId: String
    public let spaces: [ShareSpace]
    public let spaceId: String?
    public let projects: [ProjectRef]
    public let projectsPhase: ChoicesPhase

    public init(
        cardId: String,
        spaces: [ShareSpace],
        spaceId: String? = nil,
        projects: [ProjectRef] = [],
        projectsPhase: ChoicesPhase = .idle
    ) {
        self.cardId = cardId
        self.spaces = spaces
        self.spaceId = spaceId
        self.projects = projects
        self.projectsPhase = projectsPhase
    }
}
