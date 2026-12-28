import Foundation

public enum ProjectInvitationsPhase: Equatable, Sendable {

    case loading
    case content
    case error
}

/// An invitation to a project that the person accepts or declines.
public struct ProjectInvitationRow: Equatable, Sendable, Identifiable {

    public let id: String
    public let projectId: String
    public let projectName: String
    public let inviterName: String
    public let role: SpaceRole

    public init(id: String, projectId: String, projectName: String, inviterName: String, role: SpaceRole) {
        self.id = id
        self.projectId = projectId
        self.projectName = projectName
        self.inviterName = inviterName
        self.role = role
    }
}

/// The invitations to projects that wait for the person's answer. `answeringId` names the one being answered;
/// `writeFailure` is the last answer that failed, an invitation that is no longer there included.
public struct ProjectInvitationsState: Equatable, Sendable {

    public var phase: ProjectInvitationsPhase
    public var failure: FailureKind?
    public var invitations: [ProjectInvitationRow]
    public var answeringId: String?
    public var writeFailure: ProjectSharingFailure?

    public init(
        phase: ProjectInvitationsPhase = .loading,
        failure: FailureKind? = nil,
        invitations: [ProjectInvitationRow] = [],
        answeringId: String? = nil,
        writeFailure: ProjectSharingFailure? = nil
    ) {
        self.phase = phase
        self.failure = failure
        self.invitations = invitations
        self.answeringId = answeringId
        self.writeFailure = writeFailure
    }
}

public enum ProjectInvitationsAction: Equatable, Sendable {

    case retry
    case accept(invitationId: String)
    case decline(invitationId: String)
    case dismissFailure
}

public enum ProjectInvitationsEffect: Equatable, Sendable {

    /// The person accepted: the project of the invitation is theirs to open.
    case openProject(projectId: String, spaceId: String, name: String)
}

public typealias ProjectInvitationsScreenModel =
    ScreenModel<ProjectInvitationsState, ProjectInvitationsAction, ProjectInvitationsEffect>

/// Project invitations screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedProjectInvitationsScreenModel =
    ScriptedScreenModel<ProjectInvitationsState, ProjectInvitationsAction, ProjectInvitationsEffect>
