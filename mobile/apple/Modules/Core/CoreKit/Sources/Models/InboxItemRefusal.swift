import Foundation

/// Why the server refused to change or delete a captured Inbox item over its card.
public enum InboxItemRefusal: CaseIterable, Equatable, Sendable {

    /// The card is confirmed into a space, so it has to be reopened before the item is changed.
    case cardInSpace
    /// The confirmation of the card into a space is still being finished, so the item cannot be deleted yet.
    case cardEnteringSpace
}

/// Why the last change of an item already captured was not written: `refusal` when its card is in a space, else `kind`,
/// which is nil for an unexpected failure.
public struct InboxItemChangeFailure: Equatable, Sendable {

    public let kind: FailureKind?
    public let refusal: InboxItemRefusal?

    public init(kind: FailureKind?, refusal: InboxItemRefusal? = nil) {
        self.kind = kind
        self.refusal = refusal
    }
}
