import Foundation

/// What a person may do in a shared space: the owner manages it, an editor changes its content, a viewer only reads.
public enum SpaceRole: Equatable, Hashable, Sendable {

    case owner
    case editor
    case viewer
}

/// Why the server refused a request about a space, for the screen to say instead of a generic failure.
public enum SpaceRefusal: CaseIterable, Equatable, Sendable {

    /// The space is unknown or the person is no member of it; also an invitation that was answered, expired or
    /// addressed to someone else.
    case notFound
    /// The action is the owner's.
    case ownerRequired
    /// The owner has to hand the space over before leaving it.
    case ownerCannotLeave
    /// The member is the owner, whose role and membership cannot be changed.
    case memberIsOwner
    case rateLimited
    /// A value the server does not accept, as a name that is empty or too long, or an unknown time zone.
    case validationFailed
    /// The project of the space is being moved.
    case transferRunning
}

/// A request about a space that did not go through: `refusal` is the reason the server gave, otherwise `kind` is the
/// expected failure, or nil for an unexpected one.
public struct SpaceFailure: Equatable, Sendable {

    public let kind: FailureKind?
    public let refusal: SpaceRefusal?

    public init(kind: FailureKind?, refusal: SpaceRefusal? = nil) {
        self.kind = kind
        self.refusal = refusal
    }
}
