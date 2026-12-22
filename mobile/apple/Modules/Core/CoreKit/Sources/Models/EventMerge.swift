import Foundation

/// A space event a personal event looks like, which the person may merge it into.
public struct MergeProposal: Equatable, Identifiable, Sendable {

    public let id: String
    public let spaceName: String
    public let spaceEventName: String

    public init(id: String, spaceName: String, spaceEventName: String) {
        self.id = id
        self.spaceName = spaceName
        self.spaceEventName = spaceEventName
    }
}

/// Why the server refused to merge a personal event into a space event; both stay as they were.
public enum EventMergeRefusal: CaseIterable, Equatable, Sendable {

    /// The personal event has content that cannot move with it.
    case linkedContent
    /// The space event is gone or cancelled.
    case spaceEventGone
    /// The personal event cannot be merged as a whole.
    case notPairable
}

/// What the Podrobnosti sheet of a personal event holds for merging it into an event of a space.
public struct EventMergeState: Equatable, Sendable {

    /// The space events the event looks like; empty until they are read.
    public var proposals: [MergeProposal]
    /// The event is being merged into a space event, or was: no proposal can be accepted or dismissed.
    public var merging: Bool
    /// Why the server refused to merge the event.
    public var refusal: EventMergeRefusal?

    public init(proposals: [MergeProposal] = [], merging: Bool = false, refusal: EventMergeRefusal? = nil) {
        self.proposals = proposals
        self.merging = merging
        self.refusal = refusal
    }
}
