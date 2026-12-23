import Foundation

/// The item a decision created or changed, which the toast offers to show. `spaceId` is set for an item in a space, and
/// `spaceName` with it while the person still owns that space.
public struct InboxResult: Equatable, Sendable {

    public let label: String
    public let databaseKey: String?
    public let itemId: String?
    public let spaceId: String?
    public let spaceName: String?

    public init(
        label: String,
        databaseKey: String?,
        itemId: String?,
        spaceId: String? = nil,
        spaceName: String? = nil
    ) {
        self.label = label
        self.databaseKey = databaseKey
        self.itemId = itemId
        self.spaceId = spaceId
        self.spaceName = spaceName
    }
}

/// The picker of the field `key` of the card `cardId`, open over the card.
public struct InboxPicker: Equatable, Sendable {

    public let cardId: String
    public let key: String
    public let multi: Bool
    public let phase: InboxPickerPhase
    public let options: [InboxChoice]

    public init(cardId: String, key: String, multi: Bool, phase: InboxPickerPhase, options: [InboxChoice]) {
        self.cardId = cardId
        self.key = key
        self.multi = multi
        self.phase = phase
        self.options = options
    }
}

/// What the Inbox shows once it is loaded: the cards, the top one first.
public struct InboxContent: Equatable, Sendable {

    public var cards: [InboxCard]
    public var handled: Int
    public var dropped: Int
    public var canUndo: Bool
    public var refreshing: Bool
    public var busy: Bool
    public var result: InboxResult?
    public var problem: InboxProblem?
    public var problemFailure: FailureKind?
    public var picker: InboxPicker?
    /// The attachment of a card's source the person opened, while it is made ready, shown or failed.
    public var attachment: AttachmentPreview?
    /// The choice of a card's destination that is open.
    public var destinations: InboxDestinationPicker?
    /// The names of the items that the last Undo of a confirmation into a space left in the space.
    public var kept: [String]
    /// Next to the problem `.undo`: the item of a space whose change by a member refused the Undo.
    public var changedItem: String?

    public init(
        cards: [InboxCard] = [],
        handled: Int = 0,
        dropped: Int = 0,
        canUndo: Bool = false,
        refreshing: Bool = false,
        busy: Bool = false,
        result: InboxResult? = nil,
        problem: InboxProblem? = nil,
        problemFailure: FailureKind? = nil,
        picker: InboxPicker? = nil,
        attachment: AttachmentPreview? = nil,
        destinations: InboxDestinationPicker? = nil,
        kept: [String] = [],
        changedItem: String? = nil
    ) {
        self.cards = cards
        self.handled = handled
        self.dropped = dropped
        self.canUndo = canUndo
        self.refreshing = refreshing
        self.busy = busy
        self.result = result
        self.problem = problem
        self.problemFailure = problemFailure
        self.picker = picker
        self.attachment = attachment
        self.destinations = destinations
        self.kept = kept
        self.changedItem = changedItem
    }
}

public enum InboxState: Equatable, Sendable {

    case loading
    case content(InboxContent)
    case failure(FailureKind?)
}

public enum InboxAction: Equatable, Sendable {

    case retry
    case refresh
    case setText(cardId: String, key: String, text: String)
    case setFlag(cardId: String, key: String, value: Bool)
    case setDate(cardId: String, key: String, date: String)
    case setTime(cardId: String, key: String, time: String)
    /// Picks one choice; a nil `choiceId` is the "none" choice.
    case pick(cardId: String, key: String, choiceId: String?)
    case toggle(cardId: String, key: String, choiceId: String)
    case openPicker(cardId: String, key: String)
    case closePicker
    /// Opens the choice of where a card goes: the personal tenant, or a project of a space the person owns.
    case openDestinations(cardId: String)
    /// Picks a space of the open choice, whose projects are then read; nil sends the card to the personal tenant.
    case pickSpace(String?)
    /// Sends the card into this project of the picked space.
    case pickProject(String)
    case closeDestinations
    case setSecret(cardId: String, text: String)
    case approve
    case reject
    /// Decides the card `cardId` wherever it is in the stack, as `approve` or as `reject`.
    case decide(cardId: String, approve: Bool)
    /// The person looks at the card `cardId`: the items its fields offer are read as those of the top cards are.
    case show(cardId: String)
    case undo
    case reset(cardId: String)
    case recompute(cardId: String)
    /// Asks what the approval of `cardId`, the last decision, created; the answer comes as `InboxContent.result` once
    /// the server has it.
    case findResult(cardId: String)
    case openResult
    case dismissResult
    case dismissProblem
    case dismissKept
    /// Makes the attachment `attachmentId` of the card's source ready to preview, in `InboxContent.attachment`.
    case openAttachment(cardId: String, attachmentId: String)
    /// Ends the preview of an attachment, or its failure, and stops one being opened.
    case closeAttachment
}

/// One-time requests of the Inbox to the app.
public enum InboxEffect: Equatable, Sendable {

    /// Show the item a decision created, in the space `spaceId` or in the personal tenant when that is nil.
    case openItem(databaseKey: String?, itemId: String, spaceId: String?)
}

public typealias InboxScreenModel = ScreenModel<InboxState, InboxAction, InboxEffect>

/// Inbox screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedInboxScreenModel = ScriptedScreenModel<InboxState, InboxAction, InboxEffect>
