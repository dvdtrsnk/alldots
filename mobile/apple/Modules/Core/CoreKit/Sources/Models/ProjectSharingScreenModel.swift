import Foundation

/// `none` is a project that is not shared, `preview` shows what sharing it would do before anything is sent.
public enum ProjectSharingPhase: Equatable, Sendable {

    case loading
    case error
    case none
    case preview
    case preparing
    case shared
    case ending
}

/// An active member of the shared project; `name` is the display name, else the email address.
public struct ProjectPersonRow: Equatable, Sendable, Identifiable {

    public let userId: String
    public let name: String
    public let role: SpaceRole

    public var id: String { userId }

    public init(userId: String, name: String, role: SpaceRole) {
        self.userId = userId
        self.name = name
        self.role = role
    }
}

/// An invitation of the shared project that no one answered yet.
public struct ProjectPendingInvitationRow: Equatable, Sendable, Identifiable {

    public let id: String
    public let email: String
    public let role: SpaceRole

    public init(id: String, email: String, role: SpaceRole) {
        self.id = id
        self.email = email
        self.role = role
    }
}

/// The sharing of one project: what the server says of it, the person's own try to share it and what they may do.
///
/// `projectName` is the name of the shared project, which is the parent of the asked one when `isPartOfShared`. `role`
/// is the person's role in it. `failedTransfer` says which move failed: a failed share leaves the project as it was
/// (`none`), a failed return leaves it shared. `obstacle` is why it failed when the server says, and `obstacleEvents`
/// are the events in the way: while events are (`hasEventsInTheWay`), neither a new share nor a new end is sent.
/// `progress` is how far a move got. `invitees` are the people of the
/// person's own try to share it, `invalidAddress` the address that was not one. In the preview `contents` says what
/// sharing would do, or `blocked` why it cannot be shared now, with the `blockedEvents` that block it. `calendarWriteThrough` is the person's switch for other
/// members' changes of events synced with their calendar, nil when there is nothing to switch. Shared, the screen lists
/// `people` and, for the owner, the `invitations` that wait; `invitationSent` is the one confirmation of an invitation.
/// Every member has their own calendar feed link: `feedLinkActive` says whether they have one, since
/// `feedLinkCreatedAt`; `feedLinkUrl` is the address of the link just made, which the server shows once. `working` is
/// true while a request of an action runs; `writeFailure` is the last one that failed.
public struct ProjectSharingState: Equatable, Sendable {

    public var phase: ProjectSharingPhase
    public var failure: ProjectSharingFailure?
    public var projectName: String
    public var isPartOfShared: Bool
    public var role: SpaceRole
    public var spaceId: String?
    public var failedTransfer: ProjectTransferDirection?
    public var obstacle: ProjectTransferObstacle?
    /// Why `obstacle` stops a new try; nil when it is not about events.
    public var obstacleBlock: ProjectSharingBlock?
    public var obstacleEvents: [BlockingEvent]
    /// A new try would end the same way for as long as events stand in the way.
    public var hasEventsInTheWay: Bool
    public var progress: ProjectTransferProgress?
    public var invitees: [ProjectInvitee]
    public var invalidAddress: String?
    public var blocked: ProjectSharingBlock?
    public var contents: ProjectSharingContents?
    public var blockedEvents: [BlockingEvent]
    public var calendarWriteThrough: Bool?
    public var people: [ProjectPersonRow]
    public var invitations: [ProjectPendingInvitationRow]
    public var invitationSent: Bool
    public var feedLinkActive: Bool
    public var feedLinkCreatedAt: String?
    public var feedLinkUrl: String?
    public var working: Bool
    public var writeFailure: ProjectSharingFailure?

    public init(
        phase: ProjectSharingPhase = .loading,
        failure: ProjectSharingFailure? = nil,
        projectName: String = "",
        isPartOfShared: Bool = false,
        role: SpaceRole = .owner,
        spaceId: String? = nil,
        failedTransfer: ProjectTransferDirection? = nil,
        obstacle: ProjectTransferObstacle? = nil,
        obstacleBlock: ProjectSharingBlock? = nil,
        obstacleEvents: [BlockingEvent] = [],
        progress: ProjectTransferProgress? = nil,
        invitees: [ProjectInvitee] = [],
        invalidAddress: String? = nil,
        blocked: ProjectSharingBlock? = nil,
        contents: ProjectSharingContents? = nil,
        blockedEvents: [BlockingEvent] = [],
        calendarWriteThrough: Bool? = nil,
        people: [ProjectPersonRow] = [],
        invitations: [ProjectPendingInvitationRow] = [],
        invitationSent: Bool = false,
        feedLinkActive: Bool = false,
        feedLinkCreatedAt: String? = nil,
        feedLinkUrl: String? = nil,
        working: Bool = false,
        writeFailure: ProjectSharingFailure? = nil,
        hasEventsInTheWay: Bool = false
    ) {
        self.phase = phase
        self.failure = failure
        self.projectName = projectName
        self.isPartOfShared = isPartOfShared
        self.role = role
        self.spaceId = spaceId
        self.failedTransfer = failedTransfer
        self.obstacle = obstacle
        self.obstacleBlock = obstacleBlock
        self.obstacleEvents = obstacleEvents
        self.progress = progress
        self.invitees = invitees
        self.invalidAddress = invalidAddress
        self.blocked = blocked
        self.contents = contents
        self.blockedEvents = blockedEvents
        self.calendarWriteThrough = calendarWriteThrough
        self.people = people
        self.invitations = invitations
        self.invitationSent = invitationSent
        self.feedLinkActive = feedLinkActive
        self.feedLinkCreatedAt = feedLinkCreatedAt
        self.feedLinkUrl = feedLinkUrl
        self.working = working
        self.writeFailure = writeFailure
        self.hasEventsInTheWay = hasEventsInTheWay
    }

}

public enum ProjectSharingAction: Equatable, Sendable {

    case retry
    /// Takes the people to invite to the preview; nothing is changed by it.
    case `continue`(invitees: [ProjectInvitee])
    /// Leaves the preview.
    case back
    /// Shares the project and invites the people of the preview.
    case confirm
    /// Invites `email` as an editor or a viewer.
    case invite(email: String, role: SpaceRole)
    case revoke(invitationId: String)
    /// Makes a person who is not the owner an editor or a viewer.
    case changeRole(userId: String, role: SpaceRole)
    case remove(userId: String)
    /// Hands the project over to another person; the former owner becomes an editor.
    case handOver(userId: String)
    /// Sets the person's own switch for their connected calendar.
    case setCalendarWriteThrough(Bool)
    /// Makes the person's calendar feed link when they have none.
    case createFeedLink
    /// Makes a new link in place of the person's active one, which stops working.
    case replaceFeedLink
    /// Ends the person's active link.
    case revokeFeedLink
    /// Owner only: ends the sharing; with `trash` the project then goes to the trash.
    case end(trash: Bool)
    /// Every member but the owner: leaves the shared project.
    case leave
    case dismissFailure
}

public enum ProjectSharingEffect: Equatable, Sendable {

    /// The sharing ended and the project is the person's own again.
    case sharingEnded
    /// The person has the project no more: they left it, it went to the trash or they lost access to it.
    case projectGone
}

public typealias ProjectSharingScreenModel = ScreenModel<ProjectSharingState, ProjectSharingAction, ProjectSharingEffect>

/// Project sharing screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedProjectSharingScreenModel =
    ScriptedScreenModel<ProjectSharingState, ProjectSharingAction, ProjectSharingEffect>
