import Foundation

public enum SpacesPhase: Equatable, Sendable {

    case loading
    case content
    case error
}

/// A space the person is an active member of, with their role in it.
public struct SpaceRow: Equatable, Sendable, Identifiable {

    public let id: String
    public let name: String
    public let role: SpaceRole

    public init(id: String, name: String, role: SpaceRole) {
        self.id = id
        self.name = name
        self.role = role
    }
}

/// An invitation to a space that the person accepts or declines.
public struct SpaceInvitationOfferRow: Equatable, Sendable, Identifiable {

    public let id: String
    public let spaceName: String
    public let inviterName: String
    public let role: SpaceRole

    public init(id: String, spaceName: String, inviterName: String, role: SpaceRole) {
        self.id = id
        self.spaceName = spaceName
        self.inviterName = inviterName
        self.role = role
    }
}

/// The spaces of the person and the invitations waiting for an answer. `working` is true while a write runs;
/// `writeFailure` is the last one that failed.
public struct SpacesState: Equatable, Sendable {

    public var phase: SpacesPhase
    public var failure: FailureKind?
    public var spaces: [SpaceRow]
    public var invitations: [SpaceInvitationOfferRow]
    public var working: Bool
    public var writeFailure: SpaceFailure?

    public init(
        phase: SpacesPhase = .loading,
        failure: FailureKind? = nil,
        spaces: [SpaceRow] = [],
        invitations: [SpaceInvitationOfferRow] = [],
        working: Bool = false,
        writeFailure: SpaceFailure? = nil
    ) {
        self.phase = phase
        self.failure = failure
        self.spaces = spaces
        self.invitations = invitations
        self.working = working
        self.writeFailure = writeFailure
    }
}

public enum SpacesAction: Equatable, Sendable {

    case retry
    case accept(invitationId: String)
    case decline(invitationId: String)
    case create(name: String)
    case dismissFailure
}

/// The spaces screen has no effects: every write is a state change.
public typealias SpacesScreenModel = ScreenModel<SpacesState, SpacesAction, Never>

/// Spaces screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedSpacesScreenModel = ScriptedScreenModel<SpacesState, SpacesAction, Never>
