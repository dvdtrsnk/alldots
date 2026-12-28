import Foundation

public enum SpaceSettingsPhase: Equatable, Sendable {

    case loading
    case content
    case error
}

/// An active member of the space; `name` is the display name, else the email address.
public struct SpaceMemberRow: Equatable, Sendable, Identifiable {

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

/// An invitation of the space that no one answered yet.
public struct SpaceInvitationRow: Equatable, Sendable, Identifiable {

    public let id: String
    public let email: String
    public let role: SpaceRole

    public init(id: String, email: String, role: SpaceRole) {
        self.id = id
        self.email = email
        self.role = role
    }
}

/// One space: its profile, its active members and, for the owner only, the invitations that wait for an answer. Only
/// the owner changes the profile and manages the space; any other member leaves. `invitationSent` is the one
/// confirmation of an invitation, the same whether or not the address has an account. Every member has their own
/// calendar feed link of the space: `feedLinkActive` says whether they have one, since `feedLinkCreatedAt` (an ISO 8601
/// time); `feedLinkUrl` is the full address of the link they have just made, which the server shows only once. An
/// owner and an editor have a switch of their own, `writeThrough`: whether other members' changes of an event synced
/// with their calendar are written to it.
public struct SpaceSettingsState: Equatable, Sendable {

    public var phase: SpaceSettingsPhase
    public var failure: SpaceFailure?
    public var role: SpaceRole?
    public var name: String
    public var timezone: String
    /// `cs` or `en`.
    public var locale: String
    public var members: [SpaceMemberRow]
    public var invitations: [SpaceInvitationRow]
    public var working: Bool
    public var writeFailure: SpaceFailure?
    public var invitationSent: Bool
    public var feedLinkActive: Bool
    public var feedLinkCreatedAt: String?
    public var feedLinkUrl: String?
    public var writeThrough: Bool

    public init(
        phase: SpaceSettingsPhase = .loading,
        failure: SpaceFailure? = nil,
        role: SpaceRole? = nil,
        name: String = "",
        timezone: String = "",
        locale: String = "",
        members: [SpaceMemberRow] = [],
        invitations: [SpaceInvitationRow] = [],
        working: Bool = false,
        writeFailure: SpaceFailure? = nil,
        invitationSent: Bool = false,
        feedLinkActive: Bool = false,
        feedLinkCreatedAt: String? = nil,
        feedLinkUrl: String? = nil,
        writeThrough: Bool = false
    ) {
        self.phase = phase
        self.failure = failure
        self.role = role
        self.name = name
        self.timezone = timezone
        self.locale = locale
        self.members = members
        self.invitations = invitations
        self.working = working
        self.writeFailure = writeFailure
        self.invitationSent = invitationSent
        self.feedLinkActive = feedLinkActive
        self.feedLinkCreatedAt = feedLinkCreatedAt
        self.feedLinkUrl = feedLinkUrl
        self.writeThrough = writeThrough
    }
}

public enum SpaceSettingsAction: Equatable, Sendable {

    case retry
    /// Saves what differs from the profile shown.
    case saveProfile(name: String, timezone: String, locale: String)
    /// Invites `email` as an editor or a viewer.
    case invite(email: String, role: SpaceRole)
    case revoke(invitationId: String)
    /// Makes a member who is not the owner an editor or a viewer.
    case changeRole(userId: String, role: SpaceRole)
    case remove(userId: String)
    /// Hands the space over to an active member; the former owner becomes an editor.
    case transferOwnership(userId: String)
    /// Deletes the space; nothing is sent unless `name` is exactly the name shown.
    case delete(name: String)
    case leave
    /// Makes the member's calendar feed link when they have none.
    case createFeedLink
    /// Makes a new link in place of the member's active one, which stops working.
    case replaceFeedLink
    /// Ends the member's active link.
    case revokeFeedLink
    /// Sets the member's switch; an owner and an editor have one.
    case setWriteThrough(Bool)
    case dismissFailure
}

public enum SpaceSettingsEffect: Equatable, Sendable {

    /// The space is gone for the person: they left it, it was deleted, or they lost access to it.
    case close
}

public typealias SpaceSettingsScreenModel = ScreenModel<SpaceSettingsState, SpaceSettingsAction, SpaceSettingsEffect>

/// Space settings screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedSpaceSettingsScreenModel =
    ScriptedScreenModel<SpaceSettingsState, SpaceSettingsAction, SpaceSettingsEffect>
