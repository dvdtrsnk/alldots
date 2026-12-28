/// Why an item cannot be moved to a project of another tenant.
public enum ItemMoveRefusal: CaseIterable, Equatable, Sendable {
    case notFound
    case readOnly
    case ownerRequired
    case projectShared
    case transferRunning
    case eventsNotSaved
    case calendarSignIn
}

/// What a move means for the people who see the item: others start to see it, stop to, or are other ones.
public enum ItemMoveAudience: CaseIterable, Equatable, Sendable {
    case othersSee
    case othersLose
    case othersChange
}

/// A move that changes who sees the item and waits for the person to confirm it. `projectId` nil is no project.
public struct ItemMoveOffer: Equatable, Sendable {

    public let itemId: String
    public let title: String
    public let projectId: String?
    public let projectTitle: String?
    public let audience: ItemMoveAudience
    public let contents: ProjectSharingContents?

    public init(
        itemId: String,
        title: String,
        projectId: String?,
        projectTitle: String?,
        audience: ItemMoveAudience,
        contents: ProjectSharingContents?
    ) {
        self.itemId = itemId
        self.title = title
        self.projectId = projectId
        self.projectTitle = projectTitle
        self.audience = audience
        self.contents = contents
    }
}

/// What a screen shows of a move: the offer to confirm, that a request is out, that the files of a confirmed move
/// are being copied, and why a move did not happen, with the `events` that keep the item where it is.
public struct ItemMoveView: Equatable, Sendable {

    public let offer: ItemMoveOffer?
    public let working: Bool
    public let preparing: Bool
    public let refusal: ItemMoveRefusal?
    public let failure: FailureKind?
    public let events: [BlockingEvent]

    public init(
        offer: ItemMoveOffer? = nil,
        working: Bool = false,
        preparing: Bool = false,
        refusal: ItemMoveRefusal? = nil,
        failure: FailureKind? = nil,
        events: [BlockingEvent] = []
    ) {
        self.offer = offer
        self.working = working
        self.preparing = preparing
        self.refusal = refusal
        self.failure = failure
        self.events = events
    }
}
