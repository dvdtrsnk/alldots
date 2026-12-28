import Foundation

/// A space the person can move a personal event into.
public struct ShareSpace: Equatable, Hashable, Identifiable, Sendable {

    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// Why the server refused to move a personal event into a space; the event stays as it was.
public enum EventShareRefusal: CaseIterable, Equatable, Sendable {

    /// The event or the space is unknown, or the person is no member of the space.
    case notFound
    /// The person only reads the space.
    case spaceReadOnly
    /// The event is not on a calendar of an internet account.
    case notAccountCalendar
    /// The calendar of the event takes no changes.
    case readOnlyCalendar
    /// The event belongs to an invitation.
    case invitation
    /// The event has content that cannot move with it.
    case linkedContent
    /// The project is not one of the space's.
    case projectNotInSpace
}

/// What the Podrobnosti sheet of a personal event holds for moving it into a space.
public struct EventSharingState: Equatable, Sendable {

    /// The event is on a writable calendar of an internet account, so it can move into a space.
    public var canShare: Bool
    /// The spaces the person is an owner or an editor of, to move the event into; empty until they are read.
    public var spaces: [ShareSpace]
    /// The space whose projects `projects` lists; `nil` before one was asked for.
    public var projectsSpaceId: String?
    public var projects: [ProjectRef]
    public var projectsPhase: ChoicesPhase
    /// The event is being moved into a space.
    public var saving: Bool
    /// Why the server refused to move the event; the event is as it was.
    public var refusal: EventShareRefusal?

    public init(
        canShare: Bool = false,
        spaces: [ShareSpace] = [],
        projectsSpaceId: String? = nil,
        projects: [ProjectRef] = [],
        projectsPhase: ChoicesPhase = .idle,
        saving: Bool = false,
        refusal: EventShareRefusal? = nil
    ) {
        self.canShare = canShare
        self.spaces = spaces
        self.projectsSpaceId = projectsSpaceId
        self.projects = projects
        self.projectsPhase = projectsPhase
        self.saving = saving
        self.refusal = refusal
    }
}
